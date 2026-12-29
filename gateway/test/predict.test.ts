// Up or down on real chains: bets that the timer ends and pays, one of them after a restart, one that has no timer, and the
// record on Stellar. Needs a local Stellar network; see NETWORKS.local in the SDK. It takes about two minutes.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { clientOptions, deploy, type Flyby, friendbot, fund, gas, NETWORKS, openWallet, run, toEngine, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/predict/index.js";
import { startHouse } from "../../apps/predict/house/house.ts";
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

const { initialize, look, bet, fund: fill, settle, bank, owed } = Predict.v0_1, { SettleEvent } = predict.v0_1;
type Address = typeof session.tasks;
const xlm = () => session.tokens.find(({ symbol }) => symbol === "XLM")!.engine;
const held = async (of: Address) => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client: session.client, address: xlm(), args: { addr: of } }))).value;

/** What a market's bank has free, what is set aside for open bets, and what the market holds. */
const amounts = (app: Address) => Promise.all([...[bank, owed].map(async (view) => (await whole(() => view.view({ client: session.client, address: app, args: undefined }))).value), held(app)]);

/** A market on the session, whose timers `tasks` keeps. */
async function open(tasks: Address) {
  const owner = Keypair.random();
  await friendbot(net, owner.publicKey());
  const made = await Home.deploy({ hub: session.hub.options.contractId, owner: owner.publicKey(), guard: null }, { ...clientOptions(net, owner), wasmHash: await uploadCode(net, owner, "flyby_predict") });
  // A client that a deploy returns bids the least there is, and a busy Stellar drops its calls.
  const home = new Home({ ...clientOptions(net, owner), contractId: (await made.signAndSend()).result.options.contractId });
  const app = await deploy(session.wallet, engineCode("predict"), 20n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { config: { port: session.port, home: toEngine(home.options.contractId), tasks, token: xlm(), feed: session.feeds[0]!.engine } }));
  await (await home.open({ operator: session.operator, engine_app: Buffer.from(app) })).signAndSend();
  assert.equal((await home.market()).result ?? undefined, undefined);
  await until("the market", async () => (await whole(() => look.view({ client: session.client, address: app, args: { player: app, after: 0n } }))).value.is_open);
  return { app, home };
}

/** Two players with 50 XLM each, which the market may take. */
async function players(app: Address) {
  const signers = [0, 1].map(() => Ed25519Signer.fromSeed(randomBytes(32)));
  const both = signers.map((one) => openWallet(session.client, one)) as [typeof session.wallet, typeof session.wallet];
  for (const { account } of both) {
    await fund(session.wallet, account.address, 20n * TOKEN);
    await until("XLM", async () => (await held(account.address)) >= PURSE || (await session.giveXlm(account.address, PURSE).catch(() => {}), false));
  }
  for (const one of both) await run(one, ERC20.v0_1.adjustAllowance.invocation(xlm(), gas(), { spender: app, difference: 1n << 100n }));
  return { signers, both };
}

/** What a won bet of 2 XLM pays. */
const WIN = (39n * TOKEN) / 10n;
// It rises with every push, so a bet on up wins.
let price = 5_000_000_000_000n, feeding: Promise<void> | undefined, isOver = false;
const push = () => {
  isOver = false;
  feeding = (async () => {
    for (; !isOver; await sleep(100)) await run(session.wallet, FlybyFeed.v0_1.push.invocation(session.feeds[0]!.engine, gas(), { price: ++price, seen: 0n, until: 2n ** 64n - 1n }));
  })();
};
const hush = () => {
  isOver = true;
  return feeding;
};
const ends = async (app: Address) => (await session.client.getEvents({ filters: [SettleEvent.filter({ addresses: [app] })], start: { order: "ascending", anchor: { kind: "atBeginning" } } })).events;

test("a bet is ended by the timer and paid by itself, also after a restart, and Stellar keeps how it went", async (t) => {
  const { app, home } = await open(session.tasks), { signers, both } = await players(app);
  let [alice, bob] = both;
  push();
  t.after(hush);

  const at = () => ({ client: session.client, address: app });
  const seen = async (after = 0n) => (await whole(() => look.view({ ...at(), args: { player: alice.account.address, after } }))).value;
  const spent: Record<string, bigint> = {};
  // The bank puts a tenth of itself on one player.
  spent.fund = (await run(bob, fill.invocation(app, gas(), { amount: 40n * TOKEN }), fill)).receipt.gasUsed;
  const has = await held(alice.account.address);
  spent["first bet"] = (await run(alice, bet.invocation(app, gas(), { up: true, amount: 2n * TOKEN }), bet)).receipt.gasUsed;
  spent.bet = (await run(alice, bet.invocation(app, gas(), { up: false, amount: 1n * TOKEN }), bet)).receipt.gasUsed;
  const bets = await until("both bets", async () => { const { bets } = await seen(); return bets.length === 2 && bets.every(({ start }) => start) && bets; });
  assert.deepEqual(bets.map(({ up, stake, since, ends }) => [up, stake, ends - since]), [[true, 2n * TOKEN, 10_000n], [false, 1n * TOKEN, 10_000n]]);
  assert.ok(bets.every(({ start }) => start > 5_000_000_000_000n && start <= price));

  const over = await until("both ends", async () => { const all = await ends(app); return all.length === 2 && all; });
  // Each has a timer of its own, so either can be the first to end.
  const [won, lost] = bets.map(({ id }) => over.find(({ event }) => SettleEvent.decode(event)!.fields.bet.id === id));
  assert.deepEqual([won, lost].map((one) => one && SettleEvent.decode(one.event)!.fields.paid), [WIN, 0n]);
  spent.end = (await session.client.waitForTransactionReceipt(won!.transactionHash)).gasUsed;
  await shows(() => held(alice.account.address), has - 3n * TOKEN + WIN);
  const kept = await until("both bets on Stellar", async () => { const now = (await home.market()).result; return now?.bets === 2n && now; });
  assert.deepEqual([kept.won, kept.lost, kept.held, kept.owed], [1n, 1n, 43n * TOKEN - WIN, 0n]);
  assert.deepEqual(kept.latest.map(({ id, up, stake, paid }) => [id, up, stake, paid]), [[bets[1]!.id, false, 1n * TOKEN, 0n], [bets[0]!.id, true, 2n * TOKEN, WIN]]);

  // The session is away while this one ends. Its history has the price if it was back in time, and else the stake comes back.
  await run(alice, bet.invocation(app, gas(), { up: true, amount: 2n * TOKEN }), bet);
  const away = await until("the bet", async () => (await seen()).bets.find(({ start }) => start));
  await hush();
  await session.stop();
  await sleep(Math.max(0, Number(away.ends) - Date.now()));
  session = await start();
  [alice, bob] = signers.map((one) => openWallet(session.client, one)) as [typeof alice, typeof bob];
  push();
  const last = await until("the end after the restart", async () => (await ends(app))[2]);
  const { bet: same, paid } = SettleEvent.decode(last.event)!.fields;
  assert.deepEqual([same.id, same.start, same.ends], [away.id, away.start, away.ends]);
  assert.ok(paid === WIN || paid === 2n * TOKEN, `It paid ${paid}`);
  await shows(() => held(alice.account.address), has - 5n * TOKEN + WIN + paid);
  await shows(() => amounts(app), [45n * TOKEN - WIN - paid, 0n, 45n * TOKEN - WIN - paid]);
  await assert.rejects(run(bob, settle.invocation(app, gas(), { id: away.id }), settle), /NoBet/);
  t.diagnostic(`gas: ${Object.entries(spent).map(([call, used]) => `${call} ${used}`).join(", ")}`);
});

test("a bet that no timer comes for never starts, and the bank's program gives its stake back", async (t) => {
  // Nobody looks after these timers, as if the session had none left.
  const { app } = await open(await deploy(session.wallet, engineCode("flyby_tasks"), 20n * TOKEN));
  const { both: [alice, bob] } = await players(app);
  push();
  t.after(hush);
  const at = { client: session.client, address: app };
  await run(bob, fill.invocation(app, gas(), { amount: 40n * TOKEN }), fill);
  await run(alice, bet.invocation(app, gas(), { up: false, amount: 4n * TOKEN }), bet);
  const waiting = await until("the bet", async () => (await whole(() => look.view({ ...at, args: { player: alice.account.address, after: 0n } }))).value.bets[0]);
  await sleep(Number(waiting.ends) + 3000 - Date.now());
  await shows(() => amounts(app), [36n * TOKEN, 8n * TOKEN, 44n * TOKEN]);
  assert.deepEqual(await ends(app), []);

  const reports: { kind: string }[] = [];
  const flyby = {
    client: session.client, status: { tokens: [{ stellar: "", engine: toBase58(xlm()) }], network: net },
    wallet: (seed: Uint8Array) => openWallet(session.client, Ed25519Signer.fromSeed(seed)),
    faucet: (to: Address) => fund(session.wallet, to, 20n * TOKEN),
    approve: async () => { throw new Error("The bank stays as it is here"); },
  } as unknown as Flyby;
  const stop = await startHouse(flyby, toBase58(app), join(dir, "house.json"), (event) => reports.push(event as { kind: string }));
  t.after(stop);
  const end = await until("the end", async () => (await ends(app))[0]);
  const { bet: same, paid } = SettleEvent.decode(end.event)!.fields;
  assert.deepEqual([same.id, same.start, paid], [waiting.id, 0n, 4n * TOKEN]);
  await shows(() => amounts(app), [40n * TOKEN, 0n, 40n * TOKEN]);
  await until("its report", async () => reports.some(({ kind }) => kind === "settled"));
});
