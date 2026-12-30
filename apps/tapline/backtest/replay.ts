// Plays the odds against recorded prices, as the contract sells and settles, and says what players got back.
// Usage: node backtest/replay.ts btc|xlm FILE... [--tighter] [--write]
// FILE has a line for each change of a price: time in ms, source, price. The source `board` is what the board had. If its lines also
// have the time in ms at which that price was seen, each is a price as it was posted; else that is made up here. Any other source
// is what a player may watch, and an empty price ends it. The source `apart` is 1 while the markets were too far apart, and else 0. Each file's first hour is only used to know the price's habits.
// --tighter plays the numbers that kept about 20 of every 100.
// --write keeps some of the squares for the contract's tests and the page's.

import { readFileSync, writeFileSync } from "node:fs";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { gunzipSync } from "node:zlib";
import { Book, UNIT } from "../src/feed.ts";
import { COLUMN, COLUMNS, KEPT, LEAD, leastFor, outcome, type Pair, PAIRS, PATIENCE, TIGHTER, WAIT } from "../src/market.ts";
import { ROWS as BOARD } from "../src/chart.ts";
import { heightOf, isCut, isWild, LEAST, LOOKS, type Market, mostAt, multiplier, price, ROWS } from "../src/odds.ts";

const unknown = process.argv.slice(2).find((arg) => arg.startsWith("--") && !["--tighter", "--write"].includes(arg));
if (unknown) throw new Error(`There is no ${unknown}`);
const [coin, ...files] = process.argv.slice(2).filter((arg) => !arg.startsWith("--")) as ["btc" | "xlm", ...string[]];
const pair: Pair = { ...PAIRS[coin], ...(process.argv.includes("--tighter") ? TIGHTER[coin] : {}) };
const LONG = COLUMN * 1000;
/** Every so many ms all squares are looked at. The nearest are, more often. */
const [EVERY, NEAREST] = [35_000, 3000];
/** What the squares kept for the tests are asked: this market's own, the tighter odds, and the least and the most that one may ask. */
const KEEP = [{}, TIGHTER[coin], { more: 0n, lean: 100n, near: 0n }, { more: 500n, lean: 50n, near: 120n }, { lean: 0n, near: 500n, likely: 25n, wild: 1n, cut: 5n }, { lean: 100n, near: 500n, likely: 25n }];
/** How long a tap takes to the session: a program's, on what it sees elsewhere, and a person's. */
const [QUICK, SLOW] = [20, 120];
/** How far a player lets the odds fall under those shown. The contract refuses a tap that asks for more than `KEPT` hundredths of
 * the odds at its arrival, so with a small one it is taken only if the odds rose on its way. */
const DROPS: Record<string, (shown: number) => number> = {
  "30%, half above 5x": (shown) => 1 - leastFor(shown) / shown,
  "40%, 60% above 5x": (shown) => 1 - (shown <= 500 ? shown * 0.6 : Math.max(300, shown * 0.4)) / shown,
  "0%": () => 0,
  "5%": () => 0.05,
  "10%": () => 0.1,
  "15%": () => 0.15,
  "20%": () => 0.2,
  "25%": () => 0.25,
  "30%": () => 0.3,
  "35%": () => 0.35,
  "any size": () => 1,
};
/** What the board has unless a player chooses. */
const USUAL = "30%, half above 5x";
const LESS = "above the most";
/** So many ten thousandths apart are the markets that a player may watch, at the most, now or in the last five seconds. */
const APART = [3, 5, 7, 10];
/** A new price is posted so many ms after the last one at the earliest. */
const PACE = 100;

/** How old in ms a price is when it's posted: half of them more than the first, one in ten more than the second. What is
 * recorded as `board` without a time of its own was that old already. */
const [AGE, OLD, RECORDED] = [243, 364, 50];

/** The age of the prices posted in one second, the same in each run. */
function ageAt(second: number) {
  const draw = (salt: number) => {
    let bits = Math.imul(second ^ salt, 0x9e3779b1);
    bits = Math.imul(bits ^ (bits >>> 15), 0x85ebca6b);
    return ((bits ^ (bits >>> 13)) >>> 0) / 2 ** 32;
  };
  const normal = Math.sqrt(-2 * Math.log(1 - draw(1))) * Math.cos(2 * Math.PI * draw(0x5bd1e995));
  return AGE * Math.exp((normal * Math.log(OLD / AGE)) / 1.2816);
}

/** One square as it was shown, and how a tap on it went. */
interface Square { at: number; column: number; row: number; height: number; shown: number; away: number; hint: number; gaps: number[]; ways: string[]; isSample: boolean; mood: string; isBurst: boolean; pace: number; apart: number; met: number; soon: number; why: string; quick?: number; slow?: number; got: number }
/** What a kind of tap got back. Taps of one minute share their luck, so minutes are what is counted. */
interface Sum { taps: number; back: number; minutes: number; squares: number; crossed: number; counts: number }
interface Result { sums: Record<string, Sum>; moments: number; full: number; isWild: number; isOver: number; longest: number; heights: Record<string, number>; dashes: Record<string, number>; empty: number; hours: number; kept: string[]; turned: Record<string, [number, number, number]>; won: Record<string, [number, number]>; whys: Record<string, number>; apart: number[] }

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
  if (!lines.some((line) => line.split(",")[1] === "board")) throw new Error(`${file} has no price of a source named board`);
  const names = [...new Set(lines.slice(0, 200_000).map((line) => line.split(",", 2)[1]!))].filter((name) => name !== "board" && name !== "apart");
  const farApart = APART.map(() => -Infinity);
  let marked = 0;
  const book = new Book();
  const latest = new Map<string, number>();
  const usual = new Map<string, number>();
  /** Two seconds of each price, to see who went first. */
  const history = new Map<string, number[]>();
  const heights = new Map<number, number>();
  const result: Result = { sums: {}, moments: 0, full: 0, isWild: 0, isOver: 0, longest: 0, heights: {}, dashes: {}, empty: 0, hours: 0, kept: [], turned: {}, won: {}, whys: {}, apart: APART.map(() => 0) };
  const done: Square[] = [];
  const moments: { gaps: number[]; later: number; at: number; price: number }[] = [];
  let open: Square[] = [];
  let wildSince = 0;
  let [posted, last, seen] = [0, 0, 0];
  /** What the board had, and when, from the one last posted on. */
  const boards: [number, number][] = [];
  /** A price as it was posted, and when it was seen. */
  let post: [number, number] | undefined, isPosted = false;
  let had: number | undefined;

  const marketAt = (second: number): Market => {
    const { low, high } = book.range(second - 4, 5);
    const then = LOOKS.map((back) => book.middle(second - back, Math.min(5, Math.floor(back / 2))));
    return { apart: marked > 0, price: book.price, fast: Math.round(book.fast), slow: Math.round(book.slow), low, high, then };
  };
  const went = (name: string) => {
    const list = history.get(name)!;
    return 1e4 * (list.at(-1)! - list[0]!);
  };

  function step(at: number) {
    if (isPosted) {
      if (post) [posted, last, seen, post] = [at, ...post, undefined];
      if (!last) return;
    } else if (at - posted >= PACE) {
      const when = Math.max(seen, at - ageAt(Math.floor(at / 1000)));
      while (boards.length > 1 && boards[1]![0] <= when + RECORDED) boards.shift();
      if (!boards.length || boards[0]![0] > when + RECORDED) return;
      [posted, last, seen] = [at, boards[0]![1], when];
    }
    const board = last;
    book.push(Math.round(board * UNIT), at);
    const own = Math.log(board);
    for (const [name, price] of [...latest, ["board", board] as const]) {
      const list = history.get(name) ?? history.set(name, []).get(name)!;
      list.push(Math.log(price));
      if (list.length > 150) list.shift();
      const off = Math.log(price) - own;
      usual.set(name, (usual.get(name) ?? off) + (off - (usual.get(name) ?? off)) / 6000);
    }
    const offs = names.filter((name) => latest.has(name)).map((name) => 1e4 * (Math.log(latest.get(name)!) - own - usual.get(name)!)).concat(0);
    const width = Math.max(...offs) - Math.min(...offs);
    APART.forEach((far, i) => void (width >= far && (farApart[i] = at)));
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
    // A tap counts at the first price that was seen so long after it.
    const lands = (after: number, square: Square) => posted === at && seen >= square.at + after + WAIT;
    const quick = open.filter((square) => square.quick === undefined && lands(QUICK, square));
    const slow = open.filter((square) => square.slow === undefined && lands(SLOW, square));
    const arrived = open.filter((square) => at === square.at + SLOW);
    const early = open.filter((square) => at === square.at + QUICK);
    const isDue = at % NEAREST === 0;
    if (!quick.length && !slow.length && !arrived.length && !early.length && !isDue && at % LONG) return;
    const market = marketAt(second);
    const isOver = isWild(market, pair.wildest);
    /** Why a square that was for sale is none any more. */
    const why = ({ column, row, height }: Square) => {
      if (isOver || market.then[0] === undefined || market.then[1] === undefined) return "nothing is sold";
      if (Math.abs(row - Math.floor(market.price / height)) > ROWS) return "too many rows away";
      return price(market, column, column * LONG - at, row, { ...pair, row: BigInt(height) }).pays > 200 ? LESS : "too likely";
    };
    const now = (column: number, row: number, height: number) => (isOver ? 0 : multiplier(market, column, column * LONG - at, row, { ...pair, row: BigInt(height) }));
    // As the contract's `landing`: beyond what is sold as well, for no more than was sold at its tap.
    const landed = ({ at: since, column, row, height }: Square) => {
      if (isOver || market.then[0] === undefined || market.then[1] === undefined) return 0;
      const { pays } = price(market, column, column * LONG - at, row, { ...pair, row: BigInt(height) });
      return pays > 100 ? Math.min(pays, mostAt(column * LONG - since, pair.most)) : 0;
    };
    for (const square of quick) square.quick = at < square.at + QUICK + PATIENCE ? landed(square) : 0;
    for (const square of slow) square.slow = at < square.at + SLOW + PATIENCE ? landed(square) : 0;
    for (const square of arrived) if (!(square.met = now(square.column, square.row, square.height))) {
      square.why = why(square);
      // What has become less likely than all that is sold counts for the most that is.
      if (square.why === LESS) square.met = mostAt(square.column * LONG - at, pair.most);
    }
    for (const square of early) if (!(square.soon = now(square.column, square.row, square.height)) && why(square) === LESS) square.soon = mostAt(square.column * LONG - at, pair.most);
    const from = Math.floor(at / LONG) + 1;
    if (at % LONG === 0) {
      had = heightOf(market.slow, Number(pair.row), had);
      for (let column = from; column < from + COLUMNS; column++) if (!heights.has(column)) heights.set(column, had);
      const isWildNow = isCut(market, pair);
      result.isWild += Number(isWildNow);
      result.isOver += Number(isOver);
      APART.forEach((_, i) => void (result.apart[i]! += Number(at - farApart[i]! < 5000)));
      result.hours += COLUMN / 3600;
      if (!isWildNow) wildSince = at;
      result.longest = Math.max(result.longest, (at - (wildSince ||= at)) / 60_000);
    }
    if (!isDue) return;
    const gaps = names.map((name) => (latest.has(name) ? 1e4 * (Math.log(latest.get(name)!) - own - usual.get(name)!) : 0));
    moments.push({ gaps, later: 0, at, price: board });
    const hint = names.filter((name) => latest.has(name)).map((name) => went(name) - went("board")).reduce((most, by) => (Math.abs(by) > Math.abs(most) ? by : most), 0);
    const isSample = at % EVERY < NEAREST;
    const moved = market.price - (market.then[0] ?? market.price), five = 2 * market.price - market.low - market.high;
    const isFast = Math.abs(moved) > Math.max(market.fast, market.slow) / 2;
    for (let column = Math.ceil((at + LEAD * 1000) / LONG); column < from + COLUMNS; column++) {
      const wait = column * LONG - at;
      if (!isSample && wait >= LONG + LEAD * 1000) break;
      const height = heights.get(column);
      if (!height) continue;
      const middle = Math.floor(book.price / height);
      const sides = [0, 0, 0];
      const first = done.length;
      for (let row = middle - ROWS; row <= middle + ROWS; row++) {
        const shown = now(column, row, height);
        if (isSample && Math.abs(row - middle) <= BOARD >> 1) {
          const why = shown ? "none" : price(market, column, wait, row, { ...pair, row: BigInt(height) }).pays < LEAST ? "too likely" : "too unlikely, or none are sold";
          result.dashes[why] = (result.dashes[why] ?? 0) + 1;
        }
        if (!shown) continue;
        const away = Math.sign(row - middle);
        sides[away + 1]!++;
        const [pace, burst] = [market.slow, market.fast].map((move) => (1e6 * move) / market.price) as [number, number];
        const mood = pace > Number(pair.wild) ? "wild, odds cut" : pace > 200 ? "lively" : pace > 50 ? "usual" : "quiet";
        const behind = away * moved < 0, ahead = away * moved > 0;
        const ways = Object.entries({
          "behind the last second's move": behind,
          "ahead of the last second's move": ahead,
          "behind a fast second": behind && isFast,
          "ahead of a fast second": ahead && isFast,
          "beside a second without a move": away !== 0 && !moved,
          "behind the last seconds' middle": away * five < 0,
          "ahead of the last seconds' middle": away * five > 0,
          "behind both": behind && away * five < 0,
          "above the price": away > 0,
          "below the price": away < 0,
          "the price's own row": !away,
          "the last column": column === from + COLUMNS - 1,
          "the rows that the board shows": Math.abs(row - middle) <= BOARD >> 1,
        }).filter(([, is]) => is).map(([way]) => way);
        open.push({ at, column, row, height, shown, away, hint, gaps, ways, isSample, mood, isBurst: burst > Number(pair.wild) && pace <= Number(pair.wild), pace, apart: marked ? Infinity : APART.findLast((_, i) => at - farApart[i]! < 5000) ?? 0, met: 0, soon: 0, why: "", got: 0 });
        done.push(open.at(-1)!);
        if (isSample && done.length % 997 === 0) for (const asks of KEEP) {
          const pays = multiplier(market, column, wait, row, { ...pair, ...asks, row: BigInt(height) });
          const { more, thin, lean, near, likely, jumpy, most, wild, cut } = { ...pair, ...asks };
          if (pays && !market.then.includes(undefined)) result.kept.push([market.price, market.fast, market.slow, market.low, market.high, ...market.then, column * COLUMN, wait, row, height, more, thin, lean, near, likely, jumpy, most, wild, cut, pays].join(" "));
        }
      }
      for (const edge of [done[first], done.at(-1)]) if (edge?.away && done.length > first) edge.ways.push("the outermost squares on sale");
      if (!isSample) continue;
      result.empty += Number(!sides.some(Boolean));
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
    if (name === "apart") marked = Number(price);
    else if (name === "board") {
      const when = Number(line.split(",")[3]);
      isPosted ||= !!when;
      if (when) post = [Number(price), when];
      else boards.push([at, Number(price)]);
    }
    else if (price) latest.set(name, Number(price));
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
    const { at, column, away, hint, gaps, ways, shown, isSample, isBurst, mood, met, soon, pace } = square;
    const wait = column * LONG - at;
    const isNear = wait < LONG + LEAD * 1000;
    const guess = away * gaps.reduce((sum, gap, i) => sum + gap * weights[i]!, 0);
    const starts = (column * COLUMN) % 3600;
    const band = ([2, 6, 15, 25, 50, 101] as const).find((top) => shown < top * 100)!;
    const kinds = ["all", `pays ${{ 2: "1.05x to 2x", 6: "2x to 6x", 15: "6x to 15x", 25: "15x to 25x", 50: "25x to 50x", 101: "50x to 100x" }[band]}`, starts < 60 ? "in an hour's first minute" : starts >= 1800 && starts < 1860 ? "in a half hour's first minute" : "", pace > Number(pair.wild) ? "while the price is wild" : "", isBurst ? "in a burst" : ""].filter(Boolean);
    for (const way of ways) kinds.push(`only ${way}`, `only ${way}, ${kinds[1]}`);
    for (const far of APART) if (square.apart >= far) kinds.push(`markets ${far} ten thousandths apart or more`);
    if (square.apart === Infinity) kinds.push("marked as apart");
    if (isSample && !met) result.whys[square.why] = (result.whys[square.why] ?? 0) + 1;
    for (const [name, drop] of Object.entries(DROPS)) {
      const asked = Math.floor((1 - drop(shown)) * shown + 1e-6);
      const isTaken = (met: number) => !!met && asked <= Math.floor((met * KEPT) / 100);
      if (isSample) for (const kind of [mood, kinds[1]]) {
        const turned = (result.turned[`${name}, ${kind}`] ??= [0, 0, 0]);
        turned[0]++;
        if (!isTaken(met)) turned[1]++;
        else if (!square.slow || square.slow < asked) turned[2]++;
      }
      // A tap that lands below its least isn't taken, so it is no part of what players staked.
      const back = (met: number, pays = 0) => (!isTaken(met) || !pays || pays < asked ? undefined : square.got === 2 ? pays / 100 : square.got);
      const [quick, slow] = [back(soon, square.quick), back(met, square.slow)];
      if (name === USUAL && isSample && slow !== undefined) for (const kind of [kinds[1]!, shown <= 500 ? "pays 5x or less" : ""]) {
        const won = (result.won[kind] ??= [0, 0]);
        won[0]++;
        won[1] += Number(square.got === 2);
      }
      const allowed = `a drop of ${name}`;
      for (const kind of name === USUAL ? kinds : [allowed, `${allowed}, ${kinds[1]}`]) {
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
  const all: Result = { sums: {}, moments: 0, full: 0, isWild: 0, isOver: 0, longest: 0, heights: {}, dashes: {}, empty: 0, hours: 0, kept: [], turned: {}, won: {}, whys: {}, apart: APART.map(() => 0) };
  await Promise.all(Array.from({ length: Math.min(3, files.length) }, async () => {
    for (let file = left.shift(); file; file = left.shift()) {
      const got = await new Promise<Result>((resolve, reject) => new Worker(new URL(import.meta.url), { workerData: file, argv: process.argv.slice(2) }).once("message", resolve).once("error", reject));
      for (const [kind, sum] of Object.entries(got.sums)) {
        const to = (all.sums[kind] ??= { taps: 0, back: 0, minutes: 0, squares: 0, crossed: 0, counts: 0 });
        for (const key of Object.keys(to) as (keyof Sum)[]) to[key] += sum[key];
      }
      for (const key of ["moments", "full", "isWild", "isOver", "hours", "empty"] as const) all[key] += got[key];
      for (const key of ["heights", "dashes"] as const) for (const [what, n] of Object.entries(got[key])) all[key][what] = (all[key][what] ?? 0) + n;
      all.longest = Math.max(all.longest, got.longest);
      all.kept.push(...got.kept);
      got.apart.forEach((n, i) => void (all.apart[i]! += n));
      for (const [why, n] of Object.entries(got.whys)) all.whys[why] = (all.whys[why] ?? 0) + n;
      for (const [kind, counts] of Object.entries(got.won)) all.won[kind] = (all.won[kind] ?? [0, 0]).map((n, i) => n + counts[i]!) as [number, number];
      for (const [mood, counts] of Object.entries(got.turned)) all.turned[mood] = (all.turned[mood] ?? [0, 0, 0]).map((n, i) => n + counts[i]!) as [number, number, number];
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
  const { feed: _feed, name: _name, mostLost: _mostLost, digits: _digits, file: _file, ...odds } = pair;
  console.log(`Settings: ${Object.entries(odds).map((one) => one.join(" ")).join(", ")}\n`);
  console.log(`${pair.name}, ${all.hours.toFixed(1)} hours. Back of every 100 staked, by minutes, for taps that count if the odds fell by ${USUAL}, at the most.\n`);
  console.log("".padEnd(60) + ["saw it first", "best guesser", "nearest squares", "anywhere"].map((name) => name.padStart(20)).join(""));
  const kinds = [...new Set(Object.keys(all.sums).map((kind) => kind.split("|")[0]!))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  for (const kind of kinds) console.log(kind.padEnd(60) + show(kind));
  const squares = Object.values(all.dashes).reduce((a, b) => a + b, 0), columns = Object.values(all.heights).reduce((a, b) => a + b, 0);
  console.log(`\nOf the squares in the ${BOARD} rows that the board shows, these have a dash: ${Object.entries(all.dashes).filter(([why]) => why !== "none").map(([why, n]) => `${why} ${share(n, squares)}`).join(", ")}. Columns with nothing for sale: ${share(all.empty, columns)}`);
  console.log(`Four rows or more for sale on both sides of the price, from the second column on: ${share(all.full, all.moments)} of the time`);
  console.log(`Rows: ${Object.entries(all.heights).sort(([a], [b]) => Number(a) - Number(b)).map(([height, n]) => `$${Number(height).toFixed(pair.digits)} ${share(n, columns)}`).join(", ")}`);
  console.log(`Odds are cut ${share(all.isWild, steps)} of the time, ${all.longest.toFixed(0)} minutes at the longest, and nothing is sold ${share(all.isOver, steps)}`);
  console.log(`The markets are apart by ${APART.map((far, i) => `${far} ten thousandths or more ${share(all.apart[i]!, steps)}`).join(", ")} of the time`);
  console.log("\nA person's taps that don't count, by the drop allowed: refused as they come, and given back");
  for (const [mood, [taps, refused, returned]] of Object.entries(all.turned).sort()) console.log(`  ${mood}: ${share(refused, taps)} and ${share(returned, taps)} of ${taps}`);
  const taps = Object.entries(all.turned).filter(([kind]) => kind.startsWith(`${USUAL}, pays`)).reduce((sum, [, [n]]) => sum + n, 0);
  console.log(`Refused at any drop, as the square is no longer sold: ${Object.entries(all.whys).map(([why, n]) => `${why} ${((100 * n) / taps).toFixed(2)}%`).join(", ")}`);
  const won = Object.entries(all.won).filter(([kind]) => kind).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
  console.log(`\nA person's taps that counted and won: ${won.map(([kind, [n, wins]]) => `${kind} ${share(wins, n)}`).join(", ")}`);
  if (process.argv.includes("--write")) {
    const each = Math.ceil(all.kept.length / 400);
    writeFileSync(new URL(`../contract/tests/${coin}.txt`, import.meta.url), `${all.kept.filter((_, i) => i % each === 0).join("\n")}\n`);
  }
}
