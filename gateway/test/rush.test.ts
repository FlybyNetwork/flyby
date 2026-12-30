// Many tap at once on both of Tapline's boards: its keeper has every tap decided in time, though one call decides only a few.
// Needs a local Stellar network; see NETWORKS.local in the SDK. It takes two minutes, one of which the odds wait for prices.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { deploy, fund, gas, NETWORKS, openFlyby, openWallet, run, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { MOST_LANDED, startKeeper } from "../../apps/tapline/keeper/keeper.ts";
import { ROWS } from "../../apps/tapline/src/chart.ts";
import { columnAt, DOLLAR, LEAD, PAIRS, PATIENCE } from "../../apps/tapline/src/market.ts";
import { decodeEvent, Tapline } from "../../apps/tapline/src/tapline.ts";
import { engineCode } from "../src/artifacts.ts";
import { Callers } from "../src/callers.ts";
import { startNames } from "../src/names.ts";
import { startPace } from "../src/pace.ts";
import { PRICE as UNIT, postPrices } from "../src/prices.ts";
import { startServer } from "../src/server.ts";
import { startSession } from "../src/session.ts";
import { whole } from "../src/whole.ts";
import { steady } from "./shows.ts";

const BLOCK_MS = 10;
const PLAYERS = 25;
/** Of one column, so one of them has many times what a call decides. */
const SQUARES = 8;
/** On each board each player taps so many of them at once, and as many again a second later. */
const AT_ONCE = 2;
/** Of the taps so many may be refused as the last price is too old. */
const MOST_PAUSED = 4;
const STAKE = DOLLAR / 10n;
const POOL = 10_000n * DOLLAR;
const START = { btc: 60_000, xlm: 0.11 };

test("when many tap at once on both boards, all taps are decided in time", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  const session = await startSession({ dir, stellar: NETWORKS.local, port: 9692, blockMs: BLOCK_MS, report: () => {}, onError: console.error });
  const ends: (() => unknown)[] = [];
  t.after(async () => {
    for (const end of ends.reverse()) await end();
    await session.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const { wallet } = session, client = steady(session.client);
  const dollar = session.tokens.find(({ symbol }) => symbol === "TESTUSD")!.engine;
  const url = "http://127.0.0.1:9691";
  const pace = startPace(session.url, BLOCK_MS, console.error, undefined, undefined, session.onDemand);
  ends.push(pace.stop);
  ends.push(await startServer({
    host: "127.0.0.1", port: 9691, node: session.url, journal: session.journal, oldest: session.oldest, waits: () => 0, packs: session.packs, state: session.state, client: session.client, pace, behindProxy: false,
    limits: { callsPerSecond: 2000, faucet: 1 }, onError: console.error, room: () => ({ freeGb: 42, memory: 0.1 }), cashOuts: session.cashOuts, link: session.link,
    status: {
      network: NETWORKS.local, hub: "", operator: 0, account: "", port: "", tokens: [{ symbol: "TESTUSD", stellar: "", engine: toBase58(dollar) }],
      feeds: session.feeds.map(({ name, engine }) => ({ name, engine: toBase58(engine) })), tasks: "", random: "", keys: "", blockMs: BLOCK_MS,
    },
    isLow: () => false, isFull: () => false, xlmLeft: session.xlmLeft, waysOut: () => new Map(), names: startNames(join(dir, "names.json"), console.error), callers: new Callers(), faucet: async () => false,
  }));
  const flyby = await openFlyby(url, { background: true });
  const owner = openWallet(client, Ed25519Signer.fromSeed(randomBytes(32))), me = owner.account.address;
  const held = async (of: typeof me) => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: dollar, args: { addr: of } }))).value;
  await fund(wallet, me, 1000n * TOKEN);
  while ((await held(me)) < 2n * POOL) await session.giveDollars(me).catch(() => sleep(200));

  const names = ["btc", "xlm"] as const;
  for (const name of names) {
    const feed = session.feeds.find((feed) => feed.name === PAIRS[name].feed)!.engine;
    // As old as real ones, and up and down by a row.
    const latest = () => ({ price: START[name] + (Date.now() % 1400 < 700 ? Number(PAIRS[name].row) / UNIT : 0), at: Date.now() - 250 });
    ends.push(postPrices(wallet, feed, { latest, stop() {} }, { blockMs: () => BLOCK_MS }, (e) => console.warn("a price", e)));
  }
  const trouble: unknown[] = [];
  const boards = await Promise.all(names.map(async (name) => {
    const { row, wildest } = PAIRS[name];
    const feed = session.feeds.find((feed) => feed.name === PAIRS[name].feed)!.engine;
    const app = await deploy(wallet, engineCode("tapline"), 150n * TOKEN, (at) =>
      Tapline.v0_1.initialize.invocation(at, gas(), { owner: me, token: dollar, feed, row, share: PAIRS[name], wildest, lead: BigInt(LEAD), leastStake: STAKE, mostPayout: 500n * DOLLAR }));
    await run(owner, ERC20.v0_1.adjustAllowance.invocation(dollar, gas(), { spender: app, difference: POOL }));
    await run(owner, Tapline.v0_1.fund.invocation(app, gas(), { amount: POOL }), Tapline.v0_1.fund);
    const [seed, file] = [randomBytes(32), join(dir, `${name}.json`)];
    await fund(wallet, openWallet(client, Ed25519Signer.fromSeed(seed)).account.address, 1000n * TOKEN);
    writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: seed.toString("hex"), app: toBase58(app), funded: true }));
    const keeper = await startKeeper(flyby, { file, pair: PAIRS[name], pool: 0n, leastStake: STAKE, report: (e) => e.kind === "retrying" && trouble.push(e) });
    ends.push(keeper.stop);
    return { name, app };
  }));

  const players = await Promise.all(Array.from({ length: PLAYERS }, async () => {
    const seed = randomBytes(32), player = openWallet(client, Ed25519Signer.fromSeed(seed)), me = player.account.address;
    await fund(wallet, me, 200n * TOKEN);
    while (!(await held(me))) await session.giveDollars(me).catch(() => sleep(200));
    for (const { app } of boards) await run(player, ERC20.v0_1.adjustAllowance.invocation(dollar, gas(), { spender: app, difference: 100n * DOLLAR }));
    return seed;
  }));
  const crowd = new Worker(new URL("crowd.ts", import.meta.url), { workerData: { url: `${url}/rpc`, seeds: players, stake: STAKE } });
  ends.push(() => crowd.terminate());
  await once(crowd, "message");

  /** When a tap was in a block and when it was decided, by this machine's clock. */
  const heard = new Map<string, { tapped?: number; ended?: number; counts?: boolean }>();
  ends.push(flyby.follow({
    contracts: boards.map(({ app }) => app),
    connected() {},
    take(events) {
      for (const { contract, topics, data } of events) {
        const event = decodeEvent({ topics, data });
        if (!event || !("player" in event.topics) || !("row" in event.fields)) continue;
        const key = [contract, event.topics.player, event.fields.column, event.fields.row].join();
        const mine = heard.get(key) ?? {};
        heard.set(key, mine);
        if (event.name === "TapEvent") mine.tapped = performance.now();
        else if (mine.ended === undefined) Object.assign(mine, { ended: performance.now(), counts: event.name === "LandEvent" });
      }
    },
  }));

  const onSale = async ({ name, app }: (typeof boards)[number]) => {
    for (const end = Date.now() + 120_000; ; await sleep(200)) {
      const column = BigInt(columnAt(Date.now()) + 4), middle = BigInt(Math.round(START[name] * UNIT));
      const { value } = await whole(() => Tapline.v0_1.board.view({ client, address: app, args: { column, columns: 1n, middle, rows: BigInt(ROWS) } }));
      const rows = value[0]!.pays.flatMap((pays, i) => (pays > 0n ? [{ pays, row: value[0]!.row + BigInt(i) }] : [])).sort((a, b) => Number(a.pays - b.pays));
      // The likeliest, as the pool can take the most taps on those.
      if (rows.length >= SQUARES) return rows.slice(0, SQUARES).map(({ row }) => ({ app, column, row }));
      assert(Date.now() < end, `${name} sells ${rows.length} squares: ${JSON.stringify(trouble.slice(-3))}`);
    }
  };
  await Promise.all(boards.map(onSale));
  const offers = await Promise.all(boards.map(onSale));
  const from = performance.now();
  crowd.postMessage(Array.from({ length: SQUARES / AT_ONCE }, (_, wave) => offers.flatMap((offer) => offer.slice(wave * AT_ONCE, (wave + 1) * AT_ONCE))));
  /** Why each was refused, if it was. */
  const [taps] = (await once(crowd, "message")) as [(string | undefined)[]];
  const sent = performance.now() - from;
  await sleep(PATIENCE + LEAD * 1000);

  const missing = taps.filter((why) => why !== undefined);
  const paused = missing.filter((why) => why.includes("Paused")).length;
  const all = [...heard.values()].filter(({ tapped }) => tapped !== undefined), done = all.filter(({ ended }) => ended !== undefined);
  const waits = done.map(({ tapped, ended }) => ended! - tapped!).sort((a, b) => a - b);
  const at = (share: number) => Math.round(waits[Math.min(waits.length - 1, Math.floor(waits.length * share))]!);
  const counted = done.filter(({ counts }) => counts).length;
  t.diagnostic(`${taps.length} taps, all answered after ${Math.round(sent)} ms, ${missing.length} not taken${missing[0] ? ` (${missing[0]})` : ""}, ${paused} of them for an old price; ${MOST_LANDED} a call: ${counted} count, ${done.length - counted} went back, ${all.length - done.length} still wait; decided after ${at(0.5)} ms at the median, ${at(0.99)} for 99 of 100, ${at(1)} at most; keeper: ${JSON.stringify(trouble.slice(-3))}`);
  assert.equal(all.length, taps.length - missing.length);
  assert.deepEqual(missing.filter((why) => !/Paused|StakeTooLarge/.test(why)), [], "a tap was refused for something else than its price or the pool");
  assert(paused <= MOST_PAUSED, `${paused} taps were refused for an old price`);
  assert.equal(counted, all.length, "a tap was not decided in time");
});
