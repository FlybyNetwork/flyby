// A real engine rests for over a minute and wakes: Tapline's own contract then sells at once, as its feed never stopped.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { ERC20 as NativeToken } from "@thruputchain/client/contracts";
import { NATIVE_TOKEN_ADDRESS } from "@thruputchain/protocol";
import { connect, deploy, gas, NETWORKS, openFlyby, openRpc, openWallet, randomProver, run, TOKEN } from "@flyby/sdk";
import { Counter, FlybyApp } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { watchRest } from "../../apps/rest.ts";
import { startKeeper } from "../../apps/tapline/keeper/keeper.ts";
import { firstOnSale } from "../../apps/tapline/src/chart.ts";
import { LEAD, PAIRS } from "../../apps/tapline/src/market.ts";
import { isSold } from "../../apps/tapline/src/odds.ts";
import { Tapline } from "../../apps/tapline/src/tapline.ts";
import { Callers } from "../src/callers.ts";
import { engineCode } from "../src/artifacts.ts";
import { Journal } from "../src/journal.ts";
import { startNames } from "../src/names.ts";
import { startNode } from "../src/node.ts";
import { startPace } from "../src/pace.ts";
import { postPrices, together } from "../src/prices.ts";
import { startServer } from "../src/server.ts";
import { whole } from "../src/whole.ts";
import { startServices } from "../src/services.ts";
import { shows } from "./shows.ts";

/** Longer than the minute of unbroken prices that Tapline asks for. */
const RESTS_MS = 70_000;
/** In memory where there is room: a slow disk holds up blocks, and with them the prices, and this is about waking. */
const MEMORY = "/dev/shm";
const isInMemory = existsSync(MEMORY) && statfsSync(MEMORY).bavail * statfsSync(MEMORY).bsize > 2_000_000_000;
/** What is promised, which only a computer that does nothing else can be held to: set QUIET=1 there. On a busy one, that the feed
 * never starts over is what counts, as that closes Tapline for a minute. */
const [WAKES_MS, FRESH_MS, OLDEST_MS] = process.env.QUIET ? [1000, 500, 1200] : [30_000, isInMemory ? 500 : 3000, 2500];
const COLUMN = 5;
const COLUMNS = 8n;
/** How much longer the column of a tap sells: a slow machine needs some of it from the look at the board to the tap,
 * and in the columns before it this price, which moves fast, makes a square too sure or too unlikely to be sold within seconds. */
const SELLS_MS = 14_000;
const ROWS = 11n;

/** The stock engine makes blocks on demand too, but takes no steady ones besides. */
async function translated(url: string) {
  const server = createServer(async (req, res) => {
    const { heartbeatMilliseconds: beat } = JSON.parse(Buffer.concat(await req.toArray()).toString()).params;
    const params = beat < 50 ? { mode: "interval", intervalMilliseconds: "10" } : { mode: "instant" };
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "dev_setBlockDriver", params });
    res.end(await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body })).text());
  }).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, stop: () => server.close() };
}

test("after a long rest the first visitor plays at once, at a price of now, and timers ran on time meanwhile", { timeout: 900_000 }, async (t) => {
  const dir = mkdtempSync(join(isInMemory ? MEMORY : tmpdir(), "flyby-rest-"));
  const ends: (() => unknown)[] = [];
  t.after(async () => {
    try {
      for (const end of ends.reverse()) await end();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const signer = Ed25519Signer.fromSeed(randomBytes(32));
  const node = await startNode({ dir, operator: toBase58(signer.publicKey.ed25519), port: 9716, blockMs: 10 });
  ends.push(node.stop);
  const journal = new Journal(join(dir, "journal.db"), node.url);
  ends.push(() => journal.close());
  const client = await connect(node.url, { fetch: journal.fetch }), wallet = openWallet(client, signer), me = wallet.account.address;
  const put = (name: string, first?: (at: ContractAddress) => Parameters<typeof run>[1]) => deploy(wallet, engineCode(name), 100n * TOKEN, first);
  const newFeed = () => put("flyby_feed", (at) => FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: me }));
  const [feed, other] = [await newFeed(), await newFeed()];

  const tasks = await put("flyby_tasks");
  const { key: drawn, prove } = randomProver(randomBytes(32)), key = await drawn;
  const random = await put("flyby_random", (at) => FlybyRandom.v0_1.initialize.invocation(at, gas(), { key, stellar: { network: key, keys: [] } }));
  const home = { case: "Contract", value: [new Uint8Array(32)] } as never;
  const counter = await put("flyby_counter", (at) => Counter.v0_1.initialize.invocation(at, gas(), { config: { port: me, home, tasks, random } }));
  const errors: unknown[] = [];
  const stopServices = await startServices({
    client, wallet, tasks, random, port: me, key, prove, stellar: openRpc(NETWORKS.local), memos: { read: async () => {}, find: () => undefined },
    blockMs: 10, owed: { block: "0", tasks: [], requests: [] }, save: () => {}, onError: (e) => errors.push(e),
  });
  ends.push(stopServices);

  const { row, more } = PAIRS.btc, lead = BigInt(LEAD);
  const pool = 40_000n * TOKEN;
  const dollar = await put("flyby_token", (at) => ERC20.v0_1.initialize.invocation(at, gas(), { administrator: me }));
  await run(wallet, ERC20.v0_1.mint.invocation(dollar, gas(), { receiver: me, amount: pool + TOKEN }));
  const market = await put("tapline", (at) => Tapline.v0_1.initialize.invocation(at, gas(), { owner: me, token: dollar, feed, row, more, lead, leastStake: 1n }));
  await run(wallet, ERC20.v0_1.adjustAllowance.invocation(dollar, gas(), { spender: market, difference: pool + TOKEN }));
  await run(wallet, Tapline.v0_1.fund.invocation(market, gas(), { amount: pool }));

  const engine = node.onDemand ? { url: node.url, stop: () => {} } : await translated(node.url);
  ends.push(engine.stop);
  const pace = startPace(engine.url, 10, (e) => errors.push(e), 1000, undefined, true);
  ends.push(pace.stop);
  const source = { latest: () => ({ price: 60_000 + 3 * Math.sin(Date.now() / 700), at: Date.now() }), stop: () => {} };
  const poster = { execute: wallet.execute, join: together(wallet) };
  for (const each of [feed, other]) ends.push(postPrices(poster, each, source, pace, (e) => errors.push(e)));
  const quote = async (of = feed) => (await whole(() => FlybyFeed.v0_1.quote.view({ client, address: of, args: undefined }))).value!;
  const ageOf = async () => Date.now() - Number((await quote()).at / 1_000_000n);
  const height = async () => Number((await client.getChainTip()).blockHeight);

  await run(wallet, FlybyApp.v0_1.flybyReceive.invocation(counter, gas(), { delegation: 1n, app: home, key: new Uint8Array(), state: new Uint8Array(8), data: me }));
  await run(wallet, Counter.v0_1.countEvery.invocation(counter, gas(), { delegation: 1n, ms: 5000n, times: 1000n }));
  const counted = async () => Number((await whole(() => Counter.v0_1.count.view({ client, address: counter, args: { delegation: 1n } }))).value);

  const url = "http://127.0.0.1:9715";
  const [btc, usd] = [feed, dollar].map((at) => toBase58(at));
  ends.push(await startServer({
    host: "127.0.0.1", port: 9715, node: node.url, journal, oldest: () => 1, packs: { blocks: async () => [], oldest: async () => undefined }, state: async () => undefined, client, pace, behindProxy: false, limits: { callsPerSecond: 2000, faucet: 1 }, onError: (e) => errors.push(e),
    status: {
      network: NETWORKS.local, hub: "", operator: 0, account: "", port: "", tokens: [{ symbol: "TESTUSD", stellar: "", engine: usd! }], feeds: [{ name: PAIRS.btc.feed, engine: btc! }],
      tasks: "", random: "", keys: "", blockMs: 10,
    },
    room: () => ({ freeGb: 42, memory: 0.1 }), cashOuts: () => ({ waiting: 0, seconds: 0, failed: 0 }), link: () => ({ waiting: 0, seconds: 0, refused: 0, heard: 1 }),
    isLow: () => false, isFull: () => false, xlmLeft: async () => 0, waysOut: () => new Map(), names: startNames(join(dir, "names.json"), (e) => errors.push(e)), callers: new Callers(), faucet: async () => false,
  }));
  // Tapline's own keeper opens the columns and settles, as it does in a session.
  const [seed, file] = [randomBytes(32), join(dir, "keeper.json")];
  await run(wallet, NativeToken.v0_1.transfer.invocation(NATIVE_TOKEN_ADDRESS, gas(), { receiver: openWallet(client, Ed25519Signer.fromSeed(seed)).account.address, amount: 1000n * TOKEN }));
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: seed.toString("hex"), app: toBase58(market), funded: true }));
  let bets = () => 0;
  const rest = watchRest(url, () => bets() > 0);
  ends.push(rest.stop);
  const trouble: unknown[] = [];
  const keeper = await startKeeper(await openFlyby(url, { background: true }), { file, pair: PAIRS.btc, pool: 0n, leastStake: 1n, isAlone: rest.rests, report: (e) => trouble.push(e) });
  ends.push(keeper.stop);
  bets = keeper.openTaps;

  for (const end = Date.now() + 90_000; !rest.rests(); await sleep(50)) assert(Date.now() < end, "it never rests");
  await sleep(2000);
  const { since } = await quote();
  const before = { block: await height(), count: await counted(), at: Date.now() };
  let oldest = 0;
  while (Date.now() - before.at < RESTS_MS) {
    await sleep(250);
    oldest = Math.max(oldest, await ageOf());
  }
  const seconds = (Date.now() - before.at) / 1000;
  const perSecond = ((await height()) - before.block) / seconds;
  t.diagnostic(`${perSecond.toFixed(2)} blocks a second at rest, the oldest price ${oldest} ms`);
  assert.equal((await quote()).since, since, "the feed started over");
  // One with both prices, and the timer's every five seconds.
  assert(perSecond < 1.6, `${perSecond} blocks a second`);
  assert(oldest < OLDEST_MS, `a price was ${oldest} ms old`);
  assert(pace.resting());
  const ticks = (await counted()) - before.count;
  assert(Math.abs(ticks - seconds / 5) <= 1.5, `${ticks} ticks in ${seconds} s`);

  /** Comes to the page, looks at the board as often as it does, and taps the likeliest square that sells for some seconds yet, once there is one. */
  const visit = async () => {
    const from = Date.now();
    const reader = await connect(`${url}/rpc`), player = openWallet(reader, signer);
    let age: number | undefined;
    for (;; await sleep(200)) {
      const [column, row] = [BigInt(firstOnSale(Date.now() + SELLS_MS, LEAD * 1000)), (await quote()).price / PAIRS.btc.row - 5n];
      // The gateway asks again too, but a machine that takes longer to read a board than to make a block can be refused every time.
      const { value: board } = await whole(() => Tapline.v0_1.board.view({ client: reader, address: market, args: { column, columns: COLUMNS, row, rows: ROWS } }));
      age ??= await ageOf();
      const pays = board.map(Number), best = pays.indexOf(Math.min(...pays.filter((p) => p > 0)));
      assert(Date.now() - from < WAKES_MS, `no square is on sale, and the price was ${age} ms old`);
      if (best < 0) continue;
      const square = { column: column + BigInt(best) / ROWS, row: row + (BigInt(best) % ROWS), stake: TOKEN / 10n, least: 0n };
      await run(player, Tapline.v0_1.tap.invocation(market, gas(), square), Tapline.v0_1.tap).catch(async (e) => {
        throw new Error(`${e.message} at a tap. The price was ${age} ms old at the first look, and is ${await ageOf()} just after`, { cause: e });
      });
      return { took: Date.now() - from, age };
    }
  };
  const visits: { took: number; age: number }[] = [];
  for (let i = 0; i < 10; i++) {
    // Around some times of day Tapline sells nothing, by its own rules.
    const now = () => Math.floor(Date.now() / 1000 / COLUMN);
    while (Array.from({ length: Number(COLUMNS) }, (_, ahead) => now() + ahead).some((column) => !isSold(column))) await sleep(1000);
    // Two come at once, and one of them leaves again.
    const [one] = await Promise.all([visit(), fetch(`${url}/rpc`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getChainTip", params: {} }) })]);
    visits.push(one);
    assert(keeper.openTaps() === 1 || (await sleep(500), keeper.openTaps() === 1), "the keeper knows of the bet");
    assert(!pace.resting(), "it rests with a bet open");
    while (keeper.openTaps()) {
      await sleep(20);
      assert(!pace.resting() || !keeper.openTaps(), "it rests with a bet open");
    }
    for (const end = Date.now() + 90_000; !pace.resting(); await sleep(50)) assert(Date.now() < end, "it never rests again");
    // Tapline's keeper looks every half a second.
    await shows(async () => rest.rests(), true, "the keeper doesn't see that it rests");
  }
  if (trouble.length) t.diagnostic(`the keeper: ${JSON.stringify(trouble).slice(0, 600)}`);
  t.diagnostic(`visits in ms, at load ${loadavg()[0]!.toFixed(1)}: ${JSON.stringify(visits)}`);
  assert(Math.max(...visits.map((v) => v.took)) < WAKES_MS && Math.max(...visits.map((v) => v.age)) < FRESH_MS, JSON.stringify(visits));
  assert.deepEqual(errors, []);
});
