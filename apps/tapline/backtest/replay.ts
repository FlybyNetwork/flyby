// Plays the odds against recorded prices, as the contract sells and settles, and says what players got back.
// Usage: node backtest/replay.ts btc|xlm FILE... [--write]
// FILE has a line for each change of a price: time in ms, source, price. The source `board` is what the board had; any other
// is what a player may watch, and an empty price ends it. Each file's first hour is only used to know the price's habits.
// --write keeps some of the squares for the contract's tests and the page's.

import { readFileSync, writeFileSync } from "node:fs";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { gunzipSync } from "node:zlib";
import { Book, UNIT } from "../src/feed.ts";
import { COLUMN, COLUMNS, LEAD, outcome, PAIRS, WAIT } from "../src/market.ts";
import { heightOf, isWild, LOOKS, type Market, multiplier, ROWS } from "../src/odds.ts";

const [coin, ...files] = process.argv.slice(2).filter((arg) => arg !== "--write") as ["btc" | "xlm", ...string[]];
const pair = PAIRS[coin];
const LONG = COLUMN * 1000;
/** Every so many ms all squares are looked at. The nearest are, more often. */
const [EVERY, NEAREST] = [35_000, 3000];
/** How long a tap takes: a program's, on what it sees elsewhere, and a person's. */
const [QUICK, SLOW] = [WAIT + 20, WAIT + 120];
/** The least that a player takes, as a part of the odds shown. */
const LEASTS = [0.8, 1, 0];
const percent = (least: number) => Math.round(100 * (1 - least));

/** One square as it was shown, and how a tap on it went. */
interface Square { at: number; column: number; row: number; height: number; shown: number; away: number; hint: number; gaps: number[]; isSample: boolean; pace: number; quick: number; slow: number; got: number }
/** What a kind of tap got back. Taps of one minute share their luck, so minutes are what is counted. */
interface Sum { taps: number; back: number; minutes: number; squares: number; crossed: number; counts: number }
interface Result { sums: Record<string, Sum>; moments: number; full: number; isWild: number; isOver: number; longest: number; heights: Record<string, number>; hours: number; kept: string[] }

function read(file: string) {
  const bytes = readFileSync(file);
  return (file.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString().trim().split("\n");
}

/** How the board's price goes on in three seconds by what each source is ahead of it: least squares through zero. */
function fit(moments: { gaps: number[]; later: number }[], sources: number) {
  const rows = Array.from({ length: sources }, (_, i) =>
    Array.from({ length: sources + 1 }, (_, j) => moments.reduce((sum, { gaps, later }) => sum + gaps[i]! * (j < sources ? gaps[j]! : later), i === j ? 1 : 0)));
  for (const [i, row] of rows.entries()) {
    for (const other of rows) {
      if (other === row) continue;
      const times = other[i]! / row[i]!;
      row.forEach((value, j) => (other[j]! -= times * value));
    }
  }
  return rows.map((row, i) => row[sources]! / row[i]!);
}

function play(file: string): Result {
  const lines = read(file);
  const names = [...new Set(lines.slice(0, 200_000).map((line) => line.split(",", 2)[1]!))].filter((name) => name !== "board");
  const book = new Book();
  const latest = new Map<string, number>();
  const usual = new Map<string, number>();
  /** Two seconds of each price, to see who went first. */
  const history = new Map<string, number[]>();
  const heights = new Map<number, number>();
  const result: Result = { sums: {}, moments: 0, full: 0, isWild: 0, isOver: 0, longest: 0, heights: {}, hours: 0, kept: [] };
  const done: Square[] = [];
  const moments: { gaps: number[]; later: number; at: number; price: number }[] = [];
  let open: Square[] = [];
  let wildSince = 0;
  let had: number | undefined;

  const marketAt = (second: number): Market => {
    const { low, high } = book.range(second - 4, 5);
    const then = LOOKS.map((back) => book.middle(second - back, Math.min(5, Math.floor(back / 2))));
    return { price: book.price, fast: Math.round(book.fast), slow: Math.round(book.slow), low, high, then };
  };
  const went = (name: string) => {
    const list = history.get(name)!;
    return 1e4 * (list.at(-1)! - list[0]!);
  };

  function step(at: number) {
    const board = latest.get("board");
    if (!board) return;
    book.push(Math.round(board * UNIT), at);
    const own = Math.log(board);
    for (const [name, price] of latest) {
      const list = history.get(name) ?? history.set(name, []).get(name)!;
      list.push(Math.log(price));
      if (list.length > 150) list.shift();
      const off = Math.log(price) - own;
      usual.set(name, (usual.get(name) ?? off) + (off - (usual.get(name) ?? off)) / 6000);
    }
    const second = Math.floor(at / 1000);
    const known = second - book.since - 3600;
    if (known < 0) return;
    for (const moment of moments.slice(-2)) if (at === moment.at + 3000) moment.later = 1e4 * (own - Math.log(moment.price));
    open = open.filter((square) => {
      // Settled a second after the end, when all prices are in.
      if (at < (square.column + 1) * LONG + 1000) return true;
      const end = outcome((from, seconds) => book.range(from, seconds), square.column, square.row * square.height, square.height);
      square.got = end === "won" ? 2 : end === "back" ? 1 : 0;
      return false;
    });
    const landing = open.filter((square) => at === square.at + QUICK || at === square.at + SLOW);
    const isDue = at % NEAREST === 0;
    if (!landing.length && !isDue && at % LONG) return;
    const market = marketAt(second);
    const isOver = isWild(market, pair.wildest);
    const now = (column: number, row: number, height: number) => (isOver ? 0 : multiplier(market, column, column * LONG - at, row, { ...pair, row: BigInt(height) }));
    for (const square of landing) square[at === square.at + QUICK ? "quick" : "slow"] = now(square.column, square.row, square.height);
    const from = Math.floor(at / LONG) + 1;
    if (at % LONG === 0) {
      had = heightOf(market.slow, Number(pair.row), had);
      for (let column = from; column < from + COLUMNS; column++) if (!heights.has(column)) heights.set(column, had);
      const isWildNow = isWild(market, pair.wild);
      result.isWild += Number(isWildNow);
      result.isOver += Number(isOver);
      result.hours += COLUMN / 3600;
      if (!isWildNow) wildSince = at;
      result.longest = Math.max(result.longest, (at - (wildSince ||= at)) / 60_000);
    }
    if (!isDue) return;
    const gaps = names.map((name) => (latest.has(name) ? 1e4 * (Math.log(latest.get(name)!) - own - usual.get(name)!) : 0));
    moments.push({ gaps, later: 0, at, price: board });
    const hint = names.filter((name) => latest.has(name)).map((name) => went(name) - went("board")).reduce((most, by) => (Math.abs(by) > Math.abs(most) ? by : most), 0);
    const isSample = at % EVERY < NEAREST;
    for (let column = Math.ceil((at + LEAD * 1000) / LONG); column < from + COLUMNS; column++) {
      const wait = column * LONG - at;
      if (!isSample && wait >= LONG + LEAD * 1000) break;
      const height = heights.get(column);
      if (!height) continue;
      const middle = Math.floor(book.price / height);
      const sides = [0, 0, 0];
      for (let row = middle - ROWS; row <= middle + ROWS; row++) {
        const shown = now(column, row, height);
        if (!shown) continue;
        const away = Math.sign(row - middle);
        sides[away + 1]!++;
        open.push({ at, column, row, height, shown, away, hint, gaps, isSample, pace: (1e6 * market.slow) / market.price, quick: 0, slow: 0, got: 0 });
        done.push(open.at(-1)!);
        if (isSample && done.length % 997 === 0) for (const more of [0n, pair.more, 500n]) {
          const pays = multiplier(market, column, wait, row, { ...pair, row: BigInt(height), more });
          const { thin, soon, jumpy, most, wild, cut } = pair;
          if (pays && !market.then.includes(undefined)) result.kept.push([market.price, market.fast, market.slow, market.low, market.high, ...market.then, column * COLUMN, wait, row, height, more, thin, soon, jumpy, most, wild, cut, pays].join(" "));
        }
      }
      if (!isSample) continue;
      result.heights[height / UNIT] = (result.heights[height / UNIT] ?? 0) + 1;
      if (wait < LONG + LEAD * 1000) continue;
      result.moments++;
      result.full += Number(sides[0]! >= 4 && sides[2]! >= 4);
    }
  }

  let clock = 0;
  for (const line of lines) {
    const [ms, name, price] = line.split(",") as [string, string, string];
    const at = Number(ms);
    // Not over a hole in the recording.
    if (!clock || at - clock > 30_000) clock = Math.ceil(at / 10) * 10;
    for (; clock < at; clock += 10) step(clock);
    if (price) latest.set(name, Number(price));
    else latest.delete(name);
  }

  const weights = fit(moments, names.length);
  const minutes = new Map<string, Map<number, [number, number]>>();
  const add = (kind: string, { at }: Square, back: number) => {
    const list = minutes.get(kind) ?? minutes.set(kind, new Map()).get(kind)!;
    const sum = list.get(Math.floor(at / 60_000)) ?? list.set(Math.floor(at / 60_000), [0, 0]).get(Math.floor(at / 60_000))!;
    sum[0]++;
    sum[1] += back;
  };
  const isStillOpen = new Set(open);
  for (const square of done) {
    if (isStillOpen.has(square)) continue;
    const { at, column, away, hint, gaps, shown, isSample, pace } = square;
    const wait = column * LONG - at;
    const isNear = wait < LONG + LEAD * 1000;
    const guess = away * gaps.reduce((sum, gap, i) => sum + gap * weights[i]!, 0);
    const starts = (column * COLUMN) % 3600;
    const band = ([2, 6, 15, 25, 50, 101] as const).find((top) => shown < top * 100)!;
    const kinds = ["all", `pays ${{ 2: "1.05x to 2x", 6: "2x to 6x", 15: "6x to 15x", 25: "15x to 25x", 50: "25x to 50x", 101: "50x to 100x" }[band]}`, starts < 60 ? "in an hour's first minute" : starts >= 1800 && starts < 1860 ? "in a half hour's first minute" : "", pace > Number(pair.wild) ? "while the price is wild" : ""].filter(Boolean);
    for (const least of LEASTS) {
      // A tap that lands below its least isn't taken, so it is no part of what players staked.
      const back = (pays: number) => (!pays || pays < least * shown ? undefined : square.got === 2 ? pays / 100 : square.got);
      const [quick, slow] = [back(square.quick), back(square.slow)];
      for (const kind of least === LEASTS[0] ? kinds : [`at ${percent(least)}% down at most`]) {
        if (quick !== undefined && isNear && away * hint >= 0.5) add(`${kind}|first`, square, quick);
        if (quick !== undefined && isNear && guess >= 0.3) add(`${kind}|guesser`, square, quick);
        if (slow !== undefined && isNear) add(`${kind}|nearest`, square, slow);
        if (slow !== undefined && isSample) add(`${kind}|anywhere`, square, slow);
      }
    }
  }
  for (const [kind, list] of minutes) {
    const sum: Sum = { taps: 0, back: 0, minutes: list.size, squares: 0, crossed: 0, counts: 0 };
    for (const [taps, back] of list.values()) {
      sum.taps += taps;
      sum.back += back;
      sum.squares += back * back;
      sum.crossed += back * taps;
      sum.counts += taps * taps;
    }
    result.sums[kind] = sum;
  }
  return result;
}

if (!isMainThread) parentPort!.postMessage(play(workerData as string));
else {
  const left = [...files];
  const all: Result = { sums: {}, moments: 0, full: 0, isWild: 0, isOver: 0, longest: 0, heights: {}, hours: 0, kept: [] };
  await Promise.all(Array.from({ length: Math.min(3, files.length) }, async () => {
    for (let file = left.shift(); file; file = left.shift()) {
      const got = await new Promise<Result>((resolve, reject) => new Worker(new URL(import.meta.url), { workerData: file, argv: process.argv.slice(2) }).once("message", resolve).once("error", reject));
      for (const [kind, sum] of Object.entries(got.sums)) {
        const to = (all.sums[kind] ??= { taps: 0, back: 0, minutes: 0, squares: 0, crossed: 0, counts: 0 });
        for (const key of Object.keys(to) as (keyof Sum)[]) to[key] += sum[key];
      }
      for (const key of ["moments", "full", "isWild", "isOver", "hours"] as const) all[key] += got[key];
      for (const [height, n] of Object.entries(got.heights)) all.heights[height] = (all.heights[height] ?? 0) + n;
      all.longest = Math.max(all.longest, got.longest);
      all.kept.push(...got.kept);
    }
  }));
  const WHO = ["first", "guesser", "nearest", "anywhere"];
  const show = (kind: string) => WHO.map((who) => {
    const sum = all.sums[`${kind}|${who}`];
    if (!sum || sum.minutes < 5) return "–".padStart(20);
    const back = sum.back / sum.taps;
    const off = Math.sqrt(sum.squares - 2 * back * sum.crossed + back * back * sum.counts) / sum.taps;
    return `${(100 * back).toFixed(1)} ±${(100 * off).toFixed(1)} (${(sum.taps / 1000).toFixed(0)}k)`.padStart(20);
  }).join("");
  const steps = (all.hours * 3600) / COLUMN;
  const share = (n: number, of: number) => `${((100 * n) / of).toFixed(1)}%`;
  console.log(`${pair.name}, ${all.hours.toFixed(1)} hours. Back of every 100 staked, by minutes, for taps that count at ${percent(LEASTS[0]!)}% under the odds shown at most.\n`);
  console.log("".padEnd(32) + ["saw it first", "best guesser", "nearest squares", "anywhere"].map((name) => name.padStart(20)).join(""));
  const kinds = [...new Set(Object.keys(all.sums).map((kind) => kind.split("|")[0]!))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  for (const kind of kinds) console.log(kind.padEnd(32) + show(kind));
  console.log(`\nFour rows or more for sale on both sides of the price, from the second column on: ${share(all.full, all.moments)} of the time`);
  const rows = Object.values(all.heights).reduce((a, b) => a + b, 0);
  console.log(`Rows: ${Object.entries(all.heights).sort(([a], [b]) => Number(a) - Number(b)).map(([height, n]) => `$${Number(height).toFixed(pair.digits)} ${share(n, rows)}`).join(", ")}`);
  console.log(`Odds are cut ${share(all.isWild, steps)} of the time, ${all.longest.toFixed(0)} minutes at the longest, and nothing is sold ${share(all.isOver, steps)}`);
  if (process.argv.includes("--write")) {
    const each = Math.ceil(all.kept.length / 400);
    writeFileSync(new URL(`../contract/tests/${coin}.txt`, import.meta.url), `${all.kept.filter((_, i) => i % each === 0).join("\n")}\n`);
  }
}
