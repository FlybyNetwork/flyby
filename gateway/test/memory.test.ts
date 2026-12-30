// Tapline's largest calls on a real engine, with less memory than its contract gets. Tests that aren't on an engine have no limit.
// Needs a local Stellar network; see NETWORKS.local in the SDK. It takes two minutes, one of which the odds wait for prices.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Ed25519Signer } from "@thruputchain/client";
import { deploy, fund, gas, NETWORKS, openWallet, run, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { MOST_LANDED } from "../../apps/tapline/keeper/keeper.ts";
import { ROWS } from "../../apps/tapline/src/chart.ts";
import { columnAt, COLUMNS, DOLLAR, LEAD, PAIRS } from "../../apps/tapline/src/market.ts";
import { Tapline } from "../../apps/tapline/src/tapline.ts";
import { engineCode } from "../src/artifacts.ts";
import { PRICE as UNIT, postPrices } from "../src/prices.ts";
import { startSession } from "../src/session.ts";
import { whole } from "../src/whole.ts";
import { steady } from "./shows.ts";

/** What has to stay free in the largest call, in KB of the 64 that a contract gets. */
const FREE = (process.env.FREE ?? "8").split(",").map(Number);
/** Where a built contract says how much memory it gets. */
const MEMORY_AT = 40;
/** The most gas for a call here, of the 25 million that it gets, `CALL_GAS` in the SDK. */
const MOST_GAS = 20_000_000n;
/** As the contract has it: so many taps of one player's wait on a box. */
const WAITS = 4;
/** So small that the pool has room for all of them. */
const STAKE = DOLLAR / 1000n;
const POOL = 900n * DOLLAR;
const PRICE = 60_000n * 100_000_000n;

function smaller(code: Buffer, free: number) {
  const less = Buffer.from(code);
  assert.equal(less.readUInt32LE(MEMORY_AT), 65_536);
  less.writeUInt32LE(65_536 - free * 1024, MEMORY_AT);
  return less;
}

test("Tapline's largest calls leave some of the memory and the gas free", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  const session = await startSession({ dir, stellar: NETWORKS.local, port: 9694, blockMs: 10, report: () => {}, onError: console.error });
  t.after(async () => {
    await session.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const { wallet } = session, client = steady(session.client);
  const dollar = session.tokens.find(({ symbol }) => symbol === "TESTUSD")!.engine;
  const feed = session.feeds.find(({ name }) => name === PAIRS.btc.feed)!.engine;
  const { row } = PAIRS.btc;
  // Up and down by a row, but not while the taps come: a box that the board had may be off sale by then.
  let isStill = false;
  const latest = () => ({ price: Number(PRICE + (!isStill && Date.now() % 1400 < 700 ? row : 0n)) / UNIT, at: Date.now() });
  t.after(postPrices(wallet, feed, { latest, stop() {} }, { blockMs: () => 100 }, (e) => console.warn("a price", e)));
  const warm = Date.now() + 65_000;

  const { initialize, fund: fill, open, tap, tapOf, land, board, settle } = Tapline.v0_1;
  const failed: string[] = [];
  for (const free of FREE) {
    const player = openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)));
    const me = player.account.address;
    const held = async () => (await whole(() => ERC20.v0_1.getBalanceOf.view({ client, address: dollar, args: { addr: me } }))).value;
    const app = await deploy(wallet, smaller(engineCode("tapline"), free), 50n * TOKEN, (at) =>
      initialize.invocation(at, gas(), { owner: me, token: dollar, feed, row, more: 0n, thin: 0n, likely: 0n, jumpy: 0n, most: 10_000n, wild: 1_000_000n, cut: 0n, wildest: 1_000_000n, apart: 0n, lead: BigInt(LEAD), leastStake: STAKE, mostPayout: 500n * DOLLAR }));
    const at = { client, address: app };
    await fund(wallet, me, 200n * TOKEN);
    while ((await held()) < POOL + 10n * DOLLAR) await session.giveDollars(me).catch(() => sleep(200));
    await run(player, ERC20.v0_1.adjustAllowance.invocation(dollar, gas(), { spender: app, difference: POOL + 10n * DOLLAR }));
    await run(player, fill.invocation(app, gas(), { amount: POOL }), fill);
    await sleep(Math.max(0, warm - Date.now()));

    // A full board, and as many taps on it as one call decides, each box with all that may wait there. One more box is decided by
    // itself, as that can't be split.
    isStill = true;
    await sleep(1000);
    const now = columnAt(Date.now());
    const columns = Array.from({ length: COLUMNS }, (_, i) => BigInt(now + 1 + i));
    await Promise.all(columns.map((column) => run(player, open.invocation(app, gas(), { column }), open).catch(() => {})));
    const { value: lines } = await whole(() => board.view({ ...at, args: { column: columns[0]!, columns: BigInt(COLUMNS), middle: PRICE, rows: BigInt(ROWS) } }));
    const boxes = lines.flatMap(({ row, pays }, i) => pays.flatMap((pays, j) => (pays > 0n ? [{ column: columns[i]!, row: row + BigInt(j), player: me }] : [])));
    // Of the last columns, so that none starts before its taps are in.
    const taps = boxes.slice(-MOST_LANDED - 1);
    assert.equal(taps.length, MOST_LANDED + 1, `only ${boxes.length} boxes are on sale`);
    const put = await Promise.allSettled(taps.flatMap(({ column, row }) => Array.from({ length: WAITS }, () => run(player, tap.invocation(app, gas(), { column, row, stake: STAKE, least: 100n }), tap))));
    const missing = put.filter(({ status }) => status === "rejected") as PromiseRejectedResult[];
    await sleep(500);
    const [one, ...others] = taps;
    const used = (call: ReturnType<typeof run>) => call.then(({ receipt }) => receipt.gasUsed, (e: Error) => e);
    const first = await used(run(player, land.invocation(app, gas(), { taps: [one!] }), land));
    // Fewer at once if that is too much, to see how many would do.
    const landed: string[] = [];
    let fits = 0, spent: bigint | Error = 0n;
    for (const count of [MOST_LANDED, 8, 4]) {
      spent = await used(run(player, land.invocation(app, gas(), { taps: others.slice(0, count) }), land));
      landed.push(`for ${count} ${spent}`);
      if (spent instanceof Error) continue;
      fits = count;
      break;
    }
    const stakes = await Promise.all(taps.map(async (args) => (await whole(() => tapOf.view({ ...at, args }))).value?.stake));
    isStill = false;
    const counts = taps.filter((_, i) => stakes[i] === BigInt(WAITS) * STAKE);
    const last = counts[0] ?? one!;
    await sleep(Math.max(0, (Number(last.column) + 1) * 5000 + 500 - Date.now()));
    const settled = await used(run(player, settle.invocation(app, gas(), last), settle));
    t.diagnostic(`${free} KB less: ${put.length - missing.length} of ${put.length} taps${missing[0] ? ` (${missing[0].reason})` : ""}, gas for one box ${first}, ${landed.join(", ")}, for settling ${settled}; ${counts.length} of ${taps.length} boxes count in full`);
    if (missing.length || fits < MOST_LANDED || [first, spent, settled].some((gas) => gas instanceof Error || gas > MOST_GAS) || !counts.length) failed.push(`${free} KB`);
  }
  assert.deepEqual(failed, [], "a call needs more memory than what is left, or too much gas");
});
