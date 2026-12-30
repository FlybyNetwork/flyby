// A Tapline market on real chains: a bet, its result, and the totals and prices that its contract on Stellar takes over.
// Needs a local Stellar network; see NETWORKS.local in the SDK. It takes two minutes, one of which the odds wait for prices.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { deploy, type Flyby, friendbot, fund, gas, NETWORKS, openHub, openWallet, run, toEngine, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { onStellar } from "../../apps/tapline/keeper/stellar.ts";
import { COLUMN, columnAt, DOLLAR, LEAD, PAIRS, WAIT } from "../../apps/tapline/src/market.ts";
import { check } from "../../apps/tapline/src/proof.ts";
import { Tapline } from "../../apps/tapline/src/tapline.ts";
import { isRefused, readTotals } from "../../apps/tapline/src/totals.ts";
import { verdictOf } from "../../apps/tapline/src/verdict.ts";
import { engineCode } from "../src/artifacts.ts";
import { PRICE as UNIT, postPrices, type PriceSource } from "../src/prices.ts";
import { startSession } from "../src/session.ts";
import { assetContract } from "../src/stellar.ts";
import { whole } from "../src/whole.ts";
import { shows, steady } from "./shows.ts";

const net = NETWORKS.local;
const dir = mkdtempSync(join(tmpdir(), "flyby-"));
const POOL = 900n * DOLLAR;
/** Small enough that it is still taken with a dozen columns open. */
const STAKE = DOLLAR / 10n;
const { row: ROW } = PAIRS.btc;
const PRICE = 60_000n * 100_000_000n;
let session: Awaited<ReturnType<typeof startSession>>;

before(async () => {
  session = await startSession({ dir, stellar: net, port: 9692, blockMs: 10, report: () => {}, onError: console.error });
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

test("a bet is taken, paid, and can be checked against the hash of its prices on Stellar", async (t) => {
  const { wallet } = session, client = steady(session.client);
  const dollar = session.tokens.find(({ symbol }) => symbol === "TESTUSD")!.engine;
  const feed = session.feeds.find(({ name }) => name === PAIRS.btc.feed)!.engine;
  const home = session.hub.options.contractId;
  const status = { network: net, hub: home, operator: session.operator, tokens: session.tokens.map((token) => ({ ...token, engine: toBase58(token.engine) })) };
  const flyby = { client, status, record: async () => undefined } as unknown as Flyby;
  const { initialize, fund: fill, keep, open, close, tap, land, tapOf, settle, board, report, isTold, totals } = Tapline.v0_1;

  const [owner, player] = [0, 1].map(() => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)))) as [ReturnType<typeof openWallet>, ReturnType<typeof openWallet>];
  const [me, them] = [owner.account.address, player.account.address];
  const app = await deploy(wallet, engineCode("tapline"), 50n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { owner: me, token: dollar, feed, row: ROW, more: 0n, thin: 0n, likely: 0n, jumpy: 0n, most: 10_000n, wild: 1_000_000n, cut: 0n, wildest: 1_000_000n, apart: 0n, lead: BigInt(LEAD), leastStake: DOLLAR / 10n, mostPayout: 500n * DOLLAR }));
  const at = { client, address: app };
  const held = async (of: typeof me) => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: dollar, args: { addr: of } }))).value;
  for (const one of [owner, player]) {
    await fund(wallet, one.account.address, 20n * TOKEN);
    await until("dollars", async () => (await held(one.account.address)) >= POOL || (await session.giveDollars(one.account.address).catch(() => {}), false));
    await run(one, ERC20.v0_1.adjustAllowance.invocation(dollar, gas(), { spender: app, difference: POOL }));
  }
  await run(owner, fill.invocation(app, gas(), { amount: POOL }), fill);

  const spent: Record<string, bigint> = {};
  let price = PRICE;
  const push = FlybyFeed.v0_1.push.invocation(feed, gas(), { price, seen: 0n, until: 2n ** 64n - 1n });
  spent.price = (await run(wallet, push)).receipt.gasUsed;
  // Prices from now on, sent as the gateway sends real ones: up and down by a row, until the test says otherwise.
  const source: PriceSource = {
    latest: () => ({ price: Number(price + (Date.now() % 1400 < 700 ? ROW : 0n)) / UNIT, at: Date.now() }),
    stop() {},
  };
  t.after(postPrices(wallet, feed, source, { blockMs: () => 100 }, (e) => console.warn("a price", e)));

  const keeper = Keypair.random();
  await friendbot(net, keeper.publicKey());
  const book = await onStellar.make(flyby, keeper, PAIRS.xlm);
  await run(owner, keep.invocation(app, gas(), { book: { port: session.port, home: toEngine(book) } }), keep);
  await onStellar.open(flyby, keeper, book, app);

  // A column that is far enough off to be opened and tapped, once a minute of prices is there.
  let had = 0n;
  let refused = "nothing was on sale";
  const { column, row, height } = await until("a bet that is taken", async () => {
    const column = columnAt(Date.now()) + 4;
    await run(owner, open.invocation(app, gas(), { column: BigInt(column) }), open).catch(() => {});
    const { value } = await whole(() => board.view({ ...at, args: { column: BigInt(column), columns: 1n, middle: PRICE, rows: 10n } }));
    const [line] = value;
    const best = line!.pays.findIndex((pays, i) => pays > 0n && pays < 500n && (line!.row + BigInt(i)) * line!.height > PRICE + ROW);
    if (best < 0) return;
    const row = line!.row + BigInt(best);
    had = await held(them);
    // The odds may move before it lands.
    const taken = await run(player, tap.invocation(app, gas(), { column: BigInt(column), row, stake: STAKE, least: 0n }), tap).catch((e) => { refused = e.message; return undefined; });
    spent.tap = taken?.receipt.gasUsed ?? 0n;
    if (!taken) return;
    // Until a price came that it counts at.
    await sleep(WAIT + 300);
    spent.land = (await run(owner, land.invocation(app, gas(), { taps: [{ column: BigInt(column), row, player: them }] }), land)).receipt.gasUsed;
    const counts = (await whole(() => tapOf.view({ ...at, args: { column: BigInt(column), row, player: them } }))).value;
    refused = "it did not count";
    return counts && counts.payout > 0n && { column, row, height: line!.height };
  }, 300).catch((e) => { throw new Error(`${e.message}: ${refused}`); });
  const args = { column: BigInt(column), row };
  const bet = await until("the bet to show", async () => (await whole(() => tapOf.view({ ...at, args: { ...args, player: them } }))).value);
  await shows(async () => { const { taps, owed } = (await whole(() => totals.view({ ...at, args: undefined }))).value; return [taps, owed]; }, [0n, bet.payout]);

  // The line goes through it in the middle of its column, and back.
  await until("its column", async () => Date.now() > (column * COLUMN + 2) * 1000);
  price = row * height + height / 2n;
  await until("the touch", async () => run(owner, settle.invocation(app, gas(), { ...args, player: them }), settle).then(({ receipt }) => ((spent.settle = receipt.gasUsed), true), () => false), 10);
  price = PRICE;
  await shows(() => held(them), had - STAKE + bet.payout);
  await until("the column's end", async () => Date.now() > (column + 1) * COLUMN * 1000 + 1000);
  await run(owner, close.invocation(app, gas(), { column: args.column }), close);

  assert.equal((await whole(() => isTold.view({ ...at, args: undefined }))).value, false);
  spent.report = (await run(owner, report.invocation(app, gas()), report)).receipt.gasUsed;
  const { totals: kept } = await until("the totals on Stellar", async () => { const read = await readTotals(flyby, book, app); return read.totals && read; });
  assert.deepEqual([kept!.taps, kept!.staked, kept!.paid, kept!.owed], [1n, STAKE, bet.payout, 0n]);
  assert.equal(kept!.held, POOL + STAKE - bet.payout);
  assert.equal((await until("the hub's answer", async () => { const said = await verdictOf(status, book); return said.ok !== undefined && said; })).ok, true);

  const found = await check(flyby, { feed, home: book }, { column, row: Number(row), height: Number(height) });
  assert.deepEqual([found.end, found.isWhole, found.commits.map(({ isSame }) => isSame)], ["won", true, [true]]);
  assert.equal(found.commits[0]!.hash, Buffer.from(kept!.prices).toString("hex"));
  t.diagnostic(`gas: ${Object.entries(spent).map(([call, used]) => `${call} ${used}`).join(", ")}; the report covered ${kept!.until - kept!.from} seconds`);
});

/** A market of its owner's with so much in its pool, whose owner may also bet. */
async function marketOf(owner: ReturnType<typeof openWallet>, amount: bigint) {
  const { wallet } = session, client = steady(session.client);
  const dollar = session.tokens.find(({ symbol }) => symbol === "TESTUSD")!.engine;
  const feed = session.feeds.find(({ name }) => name === PAIRS.btc.feed)!.engine;
  const { initialize, fund: fill } = Tapline.v0_1;
  const me = owner.account.address;
  const app = await deploy(wallet, engineCode("tapline"), 50n * TOKEN, (at) =>
    initialize.invocation(at, gas(), { owner: me, token: dollar, feed, row: ROW, more: 0n, thin: 0n, likely: 0n, jumpy: 0n, most: 10_000n, wild: 1_000_000n, cut: 0n, wildest: 1_000_000n, apart: 0n, lead: BigInt(LEAD), leastStake: DOLLAR / 10n, mostPayout: 500n * DOLLAR }));
  await fund(wallet, me, 20n * TOKEN);
  await until("dollars", async () => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: dollar, args: { addr: me } }))).value >= 2n * amount || (await session.giveDollars(me).catch(() => {}), false));
  await run(owner, ERC20.v0_1.adjustAllowance.invocation(dollar, gas(), { spender: app, difference: 2n * amount }));
  await run(owner, fill.invocation(app, gas(), { amount }), fill);
  return { app, dollar, feed };
}

test("a player's taps at one moment all count, on one square and on the one beside it", async (t) => {
  const { wallet } = session, client = steady(session.client);
  const player = openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)));
  const { app, feed } = await marketOf(player, 100n * DOLLAR);
  const { open, tap, land, tapOf, board } = Tapline.v0_1;
  const at = { client, address: app };
  t.after(postPrices(wallet, feed, { latest: () => ({ price: Number(PRICE) / UNIT, at: Date.now() }), stop() {} }, { blockMs: () => 100 }, (e) => console.warn("a price", e)));

  const { column, rows } = await until("two squares on sale", async () => {
    const column = BigInt(columnAt(Date.now()) + 4);
    await run(player, open.invocation(app, gas(), { column }), open).catch(() => {});
    const [line] = (await whole(() => board.view({ ...at, args: { column, columns: 1n, middle: PRICE, rows: 10n } }))).value;
    const first = line!.pays.findIndex((pays, i) => pays > 200n && line!.pays[i + 1]! > 200n && (line!.row + BigInt(i)) * line!.height > PRICE);
    return first >= 0 && { column, rows: [first, first + 1].map((i) => line!.row + BigInt(i)) };
  });
  const all = async (calls: ReturnType<typeof run>[]) => {
    const failed = (await Promise.allSettled(calls)).flatMap((r) => (r.status === "rejected" ? [String(r.reason)] : []));
    assert.deepEqual(failed, []);
  };
  await all([...rows, ...rows, ...rows].map((row) => run(player, tap.invocation(app, gas(), { column, row, stake: STAKE, least: 0n }), tap)));
  await sleep(WAIT + 300);
  await all(rows.map((row) => run(player, land.invocation(app, gas(), { taps: [{ column, row, player: player.account.address }] }), land)));
  for (const row of rows) {
    const mine = (await whole(() => tapOf.view({ ...at, args: { column, row, player: player.account.address } }))).value!;
    assert.deepEqual([mine.stake, mine.waits.length], [3n * STAKE, 0]);
    assert.ok(mine.payout > mine.stake);
  }
});

test("totals that Stellar refuses are heard of, and the owner's smallest withdrawal has them sent anew", async () => {
  const client = steady(session.client);
  const { keep, report, isTold, withdraw } = Tapline.v0_1;
  const owner = openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)));
  const { app, dollar } = await marketOf(owner, DOLLAR);
  const at = { client, address: app };

  // Its contract on Stellar looks at a token that the hub has none of, so nothing backs what the market holds.
  const keeper = Keypair.random();
  await friendbot(net, keeper.publicKey());
  const empty = await assetContract(net, keeper, new Asset("NONE", keeper.publicKey()));
  const status = { network: net, hub: session.hub.options.contractId, operator: session.operator, tokens: [{ symbol: "TESTUSD", stellar: empty, engine: toBase58(dollar) }] };
  const hub = openHub(net, status.hub);
  const record = async (app: string, key: Uint8Array) => (await hub.record({ app, key: Buffer.from(key) })).result;
  const flyby = { client, status, record } as unknown as Flyby;
  const book = await onStellar.make(flyby, keeper, PAIRS.xlm);
  await run(owner, keep.invocation(app, gas(), { book: { port: session.port, home: toEngine(book) } }), keep);
  assert.deepEqual([(await verdictOf(status, book)).ok, await isRefused(flyby, app)], [undefined, false], "nothing was sent yet");
  await onStellar.open(flyby, keeper, book, app);
  const send = () => run(owner, report.invocation(app, gas()), report);
  await until("the record", () => send().then(() => true, () => false));

  await until("the refusal", () => isRefused(flyby, app));
  // They land, and the contract leaves them aside.
  const leftAside = async (commits: bigint) => assert.deepEqual([(await verdictOf(status, book)).ok, (await record(book, Buffer.from("totals")))!.commits], [false, commits]);
  await leftAside(1n);
  assert.equal((await readTotals(flyby, book, app)).totals, undefined);
  const told = async () => (await whole(() => isTold.view({ ...at, args: undefined }))).value;
  await shows(told, true, "the session doesn't know");
  await run(owner, withdraw.invocation(app, gas(), { amount: 1n }), withdraw);
  await shows(told, false, "the withdrawal didn't clear it");
  await send();
  await until("the next refusal", async () => (await record(book, Buffer.from("totals")))!.commits === 2n);
  await leftAside(2n);
  assert(await isRefused(flyby, app));
});
