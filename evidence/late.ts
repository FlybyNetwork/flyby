// How much later the gateway's price of a coin follows the exchanges than the price it had before, on a recording.
//   node evidence/late.ts MARKETS.csv NAME=PRICE.csv…    a line for each change: [ms, market, price] in MARKETS.csv, and [ms, price] in the others
import { readFileSync } from "node:fs";

const STEP_MS = 50;
const SECOND = 1000 / STEP_MS;
/** How long is waited for a price to follow. */
const WAIT = 5 * SECOND;

const [marketsFile, ...prices] = process.argv.slice(2) as [string, ...string[]];
const rows = (file: string) => readFileSync(file, "utf8").trim().split("\n").slice(1).map((line) => line.split(","));

/** What was said last at each step. */
function steps(all: [at: number, value: number][], from: number, to: number) {
  const said: number[] = [];
  let i = 0, last = NaN;
  for (let at = from; at < to; at += STEP_MS) {
    while (i < all.length && all[i]![0] <= at) last = all[i++]![1];
    said.push(last);
  }
  return said;
}

const byMarket = Map.groupBy(rows(marketsFile), ([, name]) => name!);
const said = prices.map((one) => { const [name, file] = one.split("=") as [string, string]; return { name, all: rows(file).map(([at, price]) => [Number(at), price ? Number(price) : NaN] as [number, number]) }; });
const from = Math.max(...said.map(({ all }) => all[0]![0]), ...[...byMarket.values()].map((all) => Number(all[0]![0]))) + 60_000;
const to = Math.min(...said.map(({ all }) => all.at(-1)![0]), Math.max(...[...byMarket.values()].map((all) => Number(all.at(-1)![0]))));
/** Each market by its own average, so that nobody missing for a moment moves the average of all. */
const markets = [...byMarket.values()].map((all) => {
  const own = steps(all.map(([at, , price]) => [Number(at), price ? Number(price) : NaN]), from, to);
  const there = own.filter((one) => !isNaN(one)), mean = there.reduce((sum, one) => sum + one, 0) / there.length;
  return own.map((one) => one / mean);
});
const average = markets[0]!.map((_, i) => { const there = markets.map((one) => one[i]!).filter((one) => !isNaN(one)); return there.reduce((sum, one) => sum + one, 0) / there.length; });
const quantile = (all: number[], part: number) => all.toSorted((a, b) => a - b)[Math.floor((all.length - 1) * part)];

console.log(`${byMarket.size} markets, ${((to - from) / 60_000).toFixed(0)} minutes from ${new Date(from).toISOString()}`);
for (const least of [0.0002, 0.0003]) {
  const moves: number[] = [];
  for (let i = SECOND; i + 2 * WAIT < average.length; i++) if (Math.abs(average[i]! / average[i - SECOND]! - 1) >= least) moves.push(i), i += 2 * SECOND;
  console.log(`${moves.length} moves of ${(100 * least).toFixed(2)}% or more within a second in the average of all markets. Half of each move is in the price later by`);
  for (const { name, all } of said) {
    const price = steps(all, from, to);
    let never = 0;
    const later = moves.flatMap((i) => {
      const start = i - SECOND, half = (average[i]! / average[start]! - 1) / 2;
      const when = (series: number[]) => { for (let j = start; j < i + WAIT; j++) if ((series[j]! / series[start]! - 1) / half >= 1) return j; };
      const [own, real] = [when(price), when(average)!];
      if (own === undefined) return never++, [];
      return [(own - real) * STEP_MS];
    });
    console.log(`  ${name}: ${quantile(later, 0.5)} ms in the middle, ${quantile(later, 0.9)} ms in 90 of 100, not within five seconds ${never} times`);
  }
}
