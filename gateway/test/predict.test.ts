// Up or down on real chains: bets that the timer ends and pays, one of them after a restart, and the record on Stellar.
// Needs a local Stellar network; see NETWORKS.local in the SDK. It takes about a minute.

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
import { engineCode } from "../src/artifacts.ts";
import { startSession } from "../src/session.ts";
import { uploadCode } from "../src/stellar.ts";
import { whole } from "../src/whole.ts";
import { shows } from "./shows.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const PURSE = 50n * TOKEN;
let session: Awaited<ReturnType<typeof startSession>>;
const start = () => startSession({ dir, stellar: net, port: 9686, blockMs: 10, report: () => {}, onError: console.error });

before(async () => {
  session = await start();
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

test("a bet is ended by the timer and paid by itself, also after a restart, and Stellar keeps how it went", async (t) => {
  const xlm = session.tokens.find(({ symbol }) => symbol === "XLM")!.engine;
  const feed = session.feeds[0]!.engine;
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const made = await Home.deploy({ hub: session.hub.options.contractId, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash: await uploadCode(net, owner, "flyby_predict") });
  // A client that a deploy returns bids the least there is, and a busy Stellar drops its calls.
  const home = new Home({ ...clientOptions(net, owner), contractId: (await made.signAndSend()).result.options.contractId });
  const { initialize, look, bet, fund: fill, settle, bank, owed } = Predict.v0_1;
  const app = await deploy(session.wallet, engineCode("predict"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { config: { port: session.port, home: toEngine(home.options.contractId), tasks: session.tasks, token: xlm, feed } }));
  await (await home.open({ operator: session.operator, engine_app: Buffer.from(app) })).signAndSend();
  assert.equal((await home.market()).result.unwrap() ?? undefined, undefined);

  const signers = [0, 1].map(() => Ed25519Signer.fromSeed(randomBytes(32)));
  let [alice, bob] = signers.map((one) => openWallet(session.client, one)) as [typeof session.wallet, typeof session.wallet];
  const held = async (of: Uint8Array) => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client: session.client, address: xlm, args: { addr: of as typeof app } }))).value;
  for (const { account } of [alice, bob]) {
    await fund(session.wallet, account.address, 20n * TOKEN);
    await until("XLM", async () => (await held(account.address)) >= PURSE || (await session.giveXlm(account.address, PURSE).catch(() => {}), false));
  }
  for (const one of [alice, bob]) await run(one, ERC20.v0_1.adjustAllowance.invocation(xlm, gas(), { spender: app, difference: 1n << 100n }));

  // It rises with every push, so a bet on up wins.
  let price = 5_000_000_000_000n, feeding: Promise<void> | undefined, isOver = false;
  const push = () => {
    isOver = false;
    feeding = (async () => {
      for (; !isOver; await sleep(100)) await run(session.wallet, FlybyFeed.v0_1.push.invocation(feed, gas(), { price: ++price, seen: 0n, until: 2n ** 64n - 1n }));
    })();
  };
  const hush = () => {
    isOver = true;
    return feeding;
  };
  push();
  t.after(hush);

  const at = () => ({ client: session.client, address: app });
  const seen = async (after = 0n) => (await whole(() => look.view({ ...at(), args: { player: alice.account.address, after } }))).value;
  await until("the market", async () => (await seen()).is_open);
  const spent: Record<string, bigint> = {};
  // The bank puts a tenth of itself on one bet.
  spent.fund = (await run(bob, fill.invocation(app, gas(), { amount: 40n * TOKEN }), fill)).receipt.gasUsed;
  const has = await held(alice.account.address);
  spent["first bet"] = (await run(alice, bet.invocation(app, gas(), { up: true, amount: 4n * TOKEN }), bet)).receipt.gasUsed;
  spent.bet = (await run(alice, bet.invocation(app, gas(), { up: false, amount: 3n * TOKEN }), bet)).receipt.gasUsed;
  const { bets } = await seen();
  assert.deepEqual(bets.map(({ up, stake, since, ends }) => [up, stake, ends - since]), [[true, 4n * TOKEN, 10_000n], [false, 3n * TOKEN, 10_000n]]);
  assert.ok(bets.every(({ start }) => start > 5_000_000_000_000n && start <= price));

  const { SettleEvent } = predict.v0_1;
  const ends = async () => (await session.client.getEvents({ filters: [SettleEvent.filter({ addresses: [app] })], start: { order: "ascending", anchor: { kind: "atBeginning" } } })).events;
  const [won, lost] = await until("both ends", async () => { const all = await ends(); return all.length === 2 && all; });
  spent.end = (await session.client.waitForTransactionReceipt(won!.transactionHash)).gasUsed;
  assert.deepEqual([won, lost].map((one) => SettleEvent.decode(one!.event)!.fields.paid), [8n * TOKEN, 0n]);
  await shows(() => held(alice.account.address), has + 1n * TOKEN);
  const kept = await until("both bets on Stellar", async () => { const now = (await home.market()).result.unwrap(); return now?.bets === 2n && now; });
  assert.deepEqual([kept.won, kept.lost, kept.held, kept.owed], [1n, 1n, 39n * TOKEN, 0n]);
  assert.deepEqual(kept.latest.map(({ id, up, stake, paid }) => [id, up, stake, paid]), [[bets[1]!.id, false, 3n * TOKEN, 0n], [bets[0]!.id, true, 4n * TOKEN, 8n * TOKEN]]);

  // The session is away while this one ends. Its history has the price if it was back in time, and else the stake comes back.
  await run(alice, bet.invocation(app, gas(), { up: true, amount: 2n * TOKEN }), bet);
  const [open] = (await seen()).bets;
  await hush();
  await session.stop();
  await sleep(Math.max(0, Number(open!.ends) - Date.now()));
  session = await start();
  [alice, bob] = signers.map((one) => openWallet(session.client, one)) as [typeof alice, typeof bob];
  push();
  const last = await until("the end after the restart", async () => (await ends())[2]);
  const { bet: same, paid } = SettleEvent.decode(last.event)!.fields;
  assert.deepEqual([same.id, same.start, same.ends], [open!.id, open!.start, open!.ends]);
  assert.ok(paid === 4n * TOKEN || paid === 2n * TOKEN, `It paid ${paid}`);
  await shows(() => held(alice.account.address), has - 1n * TOKEN + paid);
  const [free, set] = await Promise.all([bank, owed].map(async (view) => (await whole(() => view.view({ ...at(), args: undefined }))).value));
  assert.deepEqual([free, set, await held(app)], [41n * TOKEN - paid, 0n, 41n * TOKEN - paid]);
  await assert.rejects(run(bob, settle.invocation(app, gas(), { id: open!.id }), settle), /NoBet/);
  t.diagnostic(`gas: ${Object.entries(spent).map(([call, used]) => `${call} ${used}`).join(", ")}`);
});
