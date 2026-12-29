// Plays many hours of made-up players against recorded XLM prices, and compares what the pool lost with the limit of `src/income.ts`.
// Usage: node backtest/income.ts [../../evidence/xlm-prices-47h.csv.gz] [how often each hour is played]

import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { Book } from "../src/feed.ts";
import { limitOf, type Risk, riskOf } from "../src/income.ts";
import { COLUMN, COLUMNS, DOLLAR, LEAD, outcome, PAIRS } from "../src/market.ts";
import { LOOKS, type Market, multiplier, ROWS } from "../src/odds.ts";

const [file = "../../evidence/xlm-prices-47h.csv.gz", often = "20"] = process.argv.slice(2);
const pair = PAIRS.xlm, height = Number(pair.row);
/** The same numbers each time. */
let seed = 1;
const random = () => {
  seed = (seed * 48_271) % 2_147_483_647;
  return seed / 2_147_483_647;
};

interface Square { column: number; row: number; pays: number; above: boolean }
type Pick = (squares: Square[], isUp: boolean) => Square | undefined;
const any: Pick = (squares) => squares[Math.floor(random() * squares.length)];
/** Every player here taps this many times in half a minute, for this many dollars, on one of the squares it likes. */
const PLAYERS: { name: string; taps: number; stake: number; pick: Pick; more?: number }[] = [
  { name: "24 taps of $1, anywhere", taps: 24, stake: 1, pick: any },
  { name: "24 taps of $1, all the way the price went", taps: 24, stake: 1, pick: (all, isUp) => any(all.filter(({ above }) => above === isUp), isUp) },
  { name: "24 taps of $5, over 10x", taps: 24, stake: 5, pick: (all, isUp) => any(all.filter(({ pays }) => pays > 1000), isUp) },
  { name: "1 tap of $5, anywhere", taps: 1, stake: 5, pick: any },
  { name: "240 taps of $1, on one square", taps: 240, stake: 1, pick: (all) => all[Math.floor(all.length / 2)] },
  { name: "24 taps of $1, paid half more than they should be", taps: 24, stake: 1, pick: any, more: 1.5 },
];
interface Tap { column: number; row: number; pays: number }
interface Hour { net: number; staked: number; taps: { column: bigint; stake: bigint; payout: bigint }[]; risk?: Risk }

const book = new Book();
const runs = PLAYERS.flatMap((player) => Array.from({ length: Number(often) }, () => ({ player, open: [] as Tap[], hours: new Map<number, Hour>() })));
let next = 0;
function tick(at: number, price: number) {
  book.push(price, at);
  const second = Math.floor(at / 1000);
  if (second < next) return;
  next = second + 30;
  const ends = new Map<number, ReturnType<typeof outcome>>();
  for (const run of runs) {
    run.open = run.open.filter(({ column, row, pays }) => {
      if (second < (column + 1) * COLUMN + 2) return true;
      const key = column * 1e6 + row;
      if (!ends.has(key)) ends.set(key, outcome((from, seconds) => book.range(from, seconds), column, row * height, height));
      const end = ends.get(key), { stake } = run.player;
      const hour = hourOf(run.hours, (column + 1) * COLUMN);
      hour.staked += stake;
      hour.net += stake - (end === "won" ? (stake * pays) / 100 : end === "back" ? stake : 0);
      hour.taps.push({ column: BigInt(column), stake: BigInt(stake) * DOLLAR, payout: (BigInt(Math.round(pays * 100)) * BigInt(stake) * DOLLAR) / 10_000n });
      return false;
    });
  }
  if (second < book.since + 300) return;
  const { low, high } = book.range(second - 4, 5);
  const then = LOOKS.map((back) => book.middle(second - back, Math.min(5, Math.floor(back / 2))));
  const market: Market = { price, fast: Math.round(book.fast), slow: Math.round(book.slow), low, high, then };
  const middle = Math.floor(price / height), squares: Square[] = [];
  for (let column = Math.floor(second / COLUMN) + 1; column <= Math.floor(second / COLUMN) + COLUMNS; column++) {
    const wait = column * COLUMN * 1000 - at;
    if (wait < LEAD * 1000) continue;
    for (let row = middle - ROWS; row <= middle + ROWS; row++) {
      const pays = multiplier(market, column, wait, row, pair);
      if (pays) squares.push({ column, row, pays, above: row > middle });
    }
  }
  const isUp = price >= (then[0] ?? price);
  for (const { player, open } of runs) for (let i = 0; i < player.taps; i++) {
    const square = player.pick(squares, isUp);
    if (square) open.push({ column: square.column, row: square.row, pays: square.pays * (player.more ?? 1) });
  }
}
const hourOf = (hours: Map<number, Hour>, second: number) => {
  const key = Math.floor(second / 3600), old = hours.get(key - 2);
  // Millions of taps don't fit in memory.
  if (old && !old.risk) Object.assign(old, { risk: riskOf(old.taps), taps: [] });
  return hours.get(key) ?? hours.set(key, { net: 0, staked: 0, taps: [] }).get(key)!;
};

let at = 0, price = 0;
for (const line of gunzipSync(readFileSync(file)).toString().trim().split("\n")) {
  const [ms, moved] = line.split(",");
  const until = at + Number(ms);
  for (; price && at && at + 100 < until && until - at < 30_000;) tick((at += 100), price);
  at = until;
  // An empty one is a price that nobody could tell.
  price = moved ? price + Number(moved) : price;
  if (moved) tick(at, price);
}

console.log(`XLM's prices, each hour and day played ${often} times by each`);
console.log(`${"".padEnd(52)}      back    hours  lost money   worst loss/limit  over it    days  worst  over it`);
for (const player of PLAYERS) {
  const mine = runs.filter((run) => run.player === player);
  const spans = (hours: number) => mine.flatMap((run) => {
    const all = [...run.hours].sort(([a], [b]) => a - b).slice(1, -1).map(([, hour]) => ({ ...hour, risk: hour.risk ?? riskOf(hour.taps) }));
    return Array.from({ length: Math.floor(all.length / hours) }, (_, i) => {
      const part = all.slice(i * hours, (i + 1) * hours);
      const sum = (of: (hour: (typeof all)[number]) => number) => part.reduce((total, hour) => total + of(hour), 0);
      return { net: sum(({ net }) => net), staked: sum(({ staked }) => staked), limit: limitOf({ swing: sum(({ risk }) => risk.swing), most: Math.max(...part.map(({ risk }) => risk.most)) }) };
    });
  });
  const say = (all: ReturnType<typeof spans>) => ({ n: all.length, lost: all.filter(({ net }) => net < 0).length, worst: Math.max(...all.map(({ net, limit }) => -net / limit)), over: all.filter(({ net, limit }) => -net > limit).length });
  const hours = spans(1), day = say(spans(24)), hour = say(hours);
  const [net, staked] = [hours.reduce((sum, one) => sum + one.net, 0), hours.reduce((sum, one) => sum + one.staked, 0)];
  console.log(`${player.name.padEnd(52)} ${(100 * (1 - net / staked)).toFixed(1).padStart(8)}% ${String(hour.n).padStart(8)} ${String(hour.lost).padStart(11)} ${hour.worst.toFixed(2).padStart(18)} ${String(hour.over).padStart(8)} ${String(day.n).padStart(7)} ${day.worst.toFixed(2).padStart(6)} ${String(day.over).padStart(8)}`);
}
