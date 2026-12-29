// A market on real chains: its record comes from Stellar, goes back there while people trade, and comes home.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { Ed25519Signer } from "@thruputchain/client";
import { clientOptions, deploy, friendbot, fund, gas, NETWORKS, openHub, openWallet, run, toEngine, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/exchange/index.js";
import { makeHome, startSaver, stellarOf } from "../../apps/exchange/maker/saver.ts";
import { answers } from "../../apps/exchange/src/book.ts";
import { Exchange } from "../../apps/exchange/src/exchange.ts";
import { LEAST, LOT } from "../../apps/exchange/src/market.ts";
import { engineCode } from "../src/artifacts.ts";
import { startSession } from "../src/session.ts";
import { whole } from "../src/whole.ts";
import { shows } from "./shows.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
let session: Awaited<ReturnType<typeof startSession>>;

before(async () => {
  session = await startSession({ dir, stellar: net, port: 9684, blockMs: 10, report: () => {}, onError: console.error });
});
after(async () => {
  await session?.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function until<T>(what: string, read: () => Promise<T | undefined | false>, seconds = 90) {
  for (const end = Date.now() + seconds * 1000; ; await sleep(200)) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

test("a market saves itself on Stellar while people trade, and goes on when its record comes home", async (t) => {
  const { client, operator } = session;
  const hub = session.hub.options.contractId;
  const token = (name: string) => session.tokens.find(({ symbol }) => symbol === name)!.engine;
  const [base, quote] = [token("XLM"), token("TESTUSD")];
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const status = { network: net, hub, operator, tokens: session.tokens };
  const flyby = { client, status, hasRoom: async () => {}, record: async (app: string, key: Uint8Array) => (await openHub(net, hub).record({ app, key })).result } as unknown as Parameters<typeof startSaver>[0];

  const home = await makeHome(flyby, owner);
  const { initialize, kept, place, cancel, depth } = Exchange.v0_1;
  const link = { port: session.port, home: toEngine(home) };
  const app = await deploy(session.wallet, engineCode("exchange"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { base, quote, lot: BigInt(LOT), least: BigInt(LEAST), feed: session.feeds[0]!.engine, link }));
  const at = { client, address: app };
  const stop = startSaver(flyby, {
    wallet: session.wallet, app, home, hadIt: false, came: () => {}, report: (e) => console.log(JSON.stringify(e)),
    stellar: { ...stellarOf(flyby, owner, home, app), isClosing: async () => false },
  });
  t.after(stop);

  const traders = [0, 1].map(() => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32))));
  const held = async (of: number, what = base) => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: what, args: { addr: traders[of]!.account.address } }))).value;
  for (const [i, wallet] of traders.entries()) {
    await fund(session.wallet, wallet.account.address, 20n * TOKEN);
    await until("dollars", async () => (await held(i, quote)) >= 100n * TOKEN || (await session.giveDollars(wallet.account.address).catch(() => {}), false));
    for (const what of [base, quote]) await run(wallet, ERC20.v0_1.adjustAllowance.invocation(what, gas(), { spender: app, difference: 1n << 100n }));
  }
  await until("XLM", async () => (await held(0)) >= 50n * TOKEN || (await session.giveXlm(traders[0]!.account.address, 1000n * TOKEN).catch(() => {}), false));

  const order = (buy: boolean, price: bigint, lots: bigint, rest: boolean) => ({ orders: [{ buy, price, lots, rest, until: 0n }], replace: false });
  const send = async (of: number, args: ReturnType<typeof order>) => answers((await run(traders[of]!, place.invocation(app, gas(), args), place)).receipt)[0]!;
  await until("the record", async () => (await whole(() => kept.view({ ...at, args: undefined }))).value.record);
  await send(0, order(false, 11_430n, 5_000n, true));
  assert.equal((await send(1, order(true, 11_430n, 1_000n, false))).traded, 1_000n);
  const mine = await send(1, order(true, 11_000n, 200n, true));

  const reader = new Home({ ...clientOptions(net, owner), contractId: home });
  const read = async () => (await reader.market()).result.unwrap() ?? undefined;
  const market = await until("the market on Stellar", read, 150);
  assert.equal(market.trades, 1n);
  // 0.1143 dollars for an XLM, with 7 decimals.
  assert.deepEqual([market.last, market.high, market.low, market.ask, market.bid], [1_143_000n, 1_143_000n, 1_143_000n, 1_143_000n, 1_100_000n]);
  assert.equal(market.volume, 10n * TOKEN);
  assert.deepEqual([market.base_held, market.base_owed], [40n * TOKEN, 40n * TOKEN]);
  assert.deepEqual([market.quote_held, market.quote_owed], [22n * TOKEN / 100n, 22n * TOKEN / 100n]);
  assert.ok(market.at - market.from >= 60n);

  // It comes home with what traded since, and nobody's offer is stuck.
  await send(1, order(true, 11_430n, 500n, false));
  // Or it would lend it again.
  stop();
  await (await reader.close()).signAndSend();
  const last = await until("the record at home", async () => {
    const now = await read();
    return !(await flyby.record(home, new TextEncoder().encode("market"))) && now?.trades === 2n && now;
  });
  assert.equal(last.volume, 5n * TOKEN);
  await run(traders[1]!, cancel.invocation(app, gas(), { order: mine.id }), cancel);
  assert.equal((await send(1, order(true, 11_430n, 100n, false))).traded, 100n);
  await shows(async () => (await whole(() => depth.view({ ...at, args: undefined }))).value, { bids: [], asks: [{ price: 11_430n, lots: 3_400n }] });
});
