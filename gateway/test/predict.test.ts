// Up or down on real chains: a round with bets on both sides, what it pays, and the record that its contract on Stellar answers with.
// Needs a local Stellar network; see NETWORKS.local in the SDK. It takes about a minute, half of it for two rounds.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { Ed25519Signer } from "@thruputchain/client";
import { clientOptions, deploy, friendbot, fund, gas, NETWORKS, openWallet, run, toEngine, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/predict/index.js";
import { Predict, predict } from "../../apps/predict/src/predict.ts";
import { ROUND_MS } from "../../apps/predict/src/seat.ts";
import { engineCode } from "../src/artifacts.ts";
import { startSession } from "../src/session.ts";
import { uploadCode } from "../src/stellar.ts";
import { whole } from "../src/whole.ts";
import { shows } from "./shows.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const PURSE = 50n * TOKEN;
let session: Awaited<ReturnType<typeof startSession>>;

before(async () => {
  session = await startSession({ dir, stellar: net, port: 9686, blockMs: 10, report: () => {}, onError: console.error });
});
after(async () => {
  await session?.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function until<T>(what: string, read: () => Promise<T | undefined | false>, seconds = 120) {
  for (const end = Date.now() + seconds * 1000; ; await sleep(100)) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

test("a round pays the side that was right, and a contract on Stellar can read how it ended", async (t) => {
  const { client, wallet } = session;
  const xlm = session.tokens.find(({ symbol }) => symbol === "XLM")!.engine;
  const feed = session.feeds[0]!.engine;
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const made = await Home.deploy({ hub: session.hub.options.contractId, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash: await uploadCode(net, owner, "flyby_predict") });
  // A client that a deploy returns bids the least there is, and a busy Stellar drops its calls.
  const home = new Home({ ...clientOptions(net, owner), contractId: (await made.signAndSend()).result.options.contractId });
  const { initialize, market, stake, claim } = Predict.v0_1;
  const app = await deploy(wallet, engineCode("predict"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { config: { port: session.port, home: toEngine(home.options.contractId), tasks: session.tasks, token: xlm, feed } }));
  const at = { client, address: app };
  await (await home.open({ operator: session.operator, engine_app: Buffer.from(app) })).signAndSend();
  assert.equal((await home.market()).result.unwrap() ?? undefined, undefined);

  const [alice, bob] = [0, 1].map(() => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)))) as [typeof wallet, typeof wallet];
  const held = async (of: Uint8Array) => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: xlm, args: { addr: of as typeof app } }))).value;
  for (const { account } of [alice, bob]) {
    await fund(wallet, account.address, 20n * TOKEN);
    await until("XLM", async () => (await held(account.address)) >= PURSE || (await session.giveXlm(account.address, PURSE).catch(() => {}), false));
  }
  for (const one of [alice, bob]) await run(one, ERC20.v0_1.adjustAllowance.invocation(xlm, gas(), { spender: app, difference: 1n << 100n }));

  let price = 5_000_000_000_000n, isOver = false;
  const feeding = (async () => {
    for (; !isOver; await sleep(200)) await run(wallet, FlybyFeed.v0_1.push.invocation(feed, gas(), { price: ++price, seen: 0n, until: 2n ** 64n - 1n }));
  })();
  t.after(() => {
    isOver = true;
    return feeding;
  });

  await until("the market", async () => (await whole(() => market.view({ ...at, args: undefined }))).value);
  // Enough of a round for both.
  await until("a new round", async () => Date.now() % ROUND_MS < ROUND_MS / 4);
  const round = BigInt(Math.floor(Date.now() / ROUND_MS));
  const spent: Record<string, bigint> = {};
  const has = [await held(alice.account.address), await held(bob.account.address)];
  spent["first stake"] = (await run(alice, stake.invocation(app, gas(), { round, up: true, amount: 5n * TOKEN }), stake)).receipt.gasUsed;
  spent.stake = (await run(bob, stake.invocation(app, gas(), { round, up: false, amount: 8n * TOKEN }), stake)).receipt.gasUsed;

  // The timer ends it.
  const closed = await until("the end", async () => (await client.getEvents({ filters: [predict.v0_1.ClosedEvent.filter({ addresses: [app] })], start: { order: "ascending", anchor: { kind: "atBeginning" } } })).events[0]);
  spent.end = (await client.waitForTransactionReceipt(closed.transactionHash)).gasUsed;
  const kept = await until("the record on Stellar", async () => (await home.market()).result.unwrap());
  assert.deepEqual([kept.played, kept.ups, kept.downs, kept.held, kept.owed], [1n, 1n, 0n, 13n * TOKEN, 13n * TOKEN]);
  const one = (await home.round({ number: round })).result.unwrap()!;
  assert.deepEqual([one.number, one.up, one.down, one.outcome], [round, 5n * TOKEN, 8n * TOKEN, 0]);
  assert.ok(one.end > one.start);
  assert.equal((await home.round({ number: round - 1n })).result.unwrap() ?? undefined, undefined);

  spent.claim = (await run(alice, claim.invocation(app, gas(), { round }), claim)).receipt.gasUsed;
  await run(bob, claim.invocation(app, gas(), { round }), claim);
  await shows(() => Promise.all([held(alice.account.address), held(bob.account.address)]), [has[0]! + 5n * TOKEN, has[1]! - 5n * TOKEN]);
  t.diagnostic(`gas: ${Object.entries(spent).map(([call, used]) => `${call} ${used}`).join(", ")}`);
});
