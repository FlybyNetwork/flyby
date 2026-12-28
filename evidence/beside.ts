// Taps only the two squares beside XLM's price on Tapline, as late as sales allow, and says what comes back of 100 staked.
// Usage: node evidence/beside.ts FILE [FILE]...
// Each FILE is like evidence/xlm-prices.csv.gz once unpacked. Of its lines only the board's own price counts: time in ms, "agreed", bid, ask.
import { readFileSync } from "node:fs";
import { Book, UNIT } from "../apps/tapline/src/feed.ts";
import { COLUMN, LEAD, outcome, PAIRS } from "../apps/tapline/src/market.ts";
import { LOOKS, multiplier } from "../apps/tapline/src/odds.ts";

const { row: height } = PAIRS.xlm, rows = Number(height), long = COLUMN * 1000;
/** Milliseconds before the end of sales at which somebody taps. */
const EARLY = [0, 500, 1000, 2000, 3000, 4000];
interface Bet { column: number; row: number; pays: number; early: number; at: number; got: number }
const done: Bet[] = [];
let hours = 0;

function* pricesOf(file: string): Generator<{ at: number; price?: number }> {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const part = line.split(",");
    if (part[1] === "agreed") yield { at: Number(part[0]), price: part[2] === "open" ? undefined : (Number(part[2]) + Number(part[3])) / 2 };
  }
}

function play(file: string) {
  const book = new Book();
  let open: Bet[] = [], posted = { price: 0, at: 0 }, mid: number | undefined, clock = 0, first = 0;
  let tapped = new Set<number>();
  /** The gateway posts a new price at most each 100 ms, and an old one again after 400. */
  function tick(at: number) {
    if (mid === undefined) return;
    const price = Math.round(mid * UNIT);
    if (at - posted.at < (price === posted.price ? 400 : 100)) return;
    book.push((posted = { price, at }).price, at);
    if (at / 1000 < book.since + 300) return;
    const second = Math.floor(at / 1000);
    open = open.filter((bet) => {
      if (second < (bet.column + 1) * COLUMN + 2) return true;
      const end = outcome((from, seconds) => book.range(from, seconds), bet.column, bet.row * rows, rows);
      done.push({ ...bet, got: end === "won" ? bet.pays / 100 : end === "back" ? 1 : 0 });
      return false;
    });
    const starts = Math.ceil((at + LEAD * 1000) / long) * long, left = starts - LEAD * 1000 - at;
    const early = EARLY.find((ms) => left >= ms && left < ms + 100);
    if (early === undefined || tapped.has(starts + early)) return;
    tapped = new Set([...tapped].filter((key) => key > at - long)).add(starts + early);
    const { low, high } = book.range(second - 4, 5);
    const then = LOOKS.map((back) => book.middle(second - back, Math.min(5, Math.floor(back / 2))));
    const market = { price, fast: Math.round(book.fast), slow: Math.round(book.slow), low, high, then };
    for (const way of [-1, 1]) {
      const row = Math.floor(price / rows) + way, column = starts / long;
      const pays = multiplier(market, column, starts - at, row, PAIRS.xlm);
      if (pays) open.push({ column, row, pays, early, at, got: 0 });
    }
  }
  for (const { at, price } of pricesOf(file)) {
    first ||= at;
    // The last price stands between two lines, but not over a hole.
    if (clock && at - clock < 30_000) while (clock + 100 < at) tick((clock += 100));
    clock = Math.max(clock, at);
    mid = price;
    tick(at);
  }
  hours += (clock - first) / 3_600_000;
}

const files = process.argv.slice(2);
files.forEach(play);
console.log(`${hours.toFixed(1)} hours of prices, rows of $${rows / UNIT}, ${PAIRS.xlm.more} thousandths more, sales end ${LEAD} s ahead`);
for (const early of EARLY) {
  const bets = done.filter((bet) => bet.early === early);
  if (!bets.length) continue;
  // Bets of one minute share their luck, so minutes are what is counted.
  const minutes = [...Map.groupBy(bets, ({ at }) => Math.floor(at / 60_000)).values()];
  const back = bets.reduce((sum, { got }) => sum + got, 0) / bets.length;
  const off = Math.sqrt(minutes.reduce((sum, some) => sum + some.reduce((s, { got }) => s + got - back, 0) ** 2, 0)) / bets.length;
  console.log(`${(early / 1000).toFixed(1)} s before sales end: ${(100 * back).toFixed(1).padStart(5)} back of 100, ±${(100 * off).toFixed(1)} (${bets.length} taps, which paid ${(bets.reduce((sum, { pays }) => sum + pays, 0) / bets.length / 100).toFixed(1)} times the stake on average)`);
}
