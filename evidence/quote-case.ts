// What a market maker in XLM loses to takers who trade on a newer price, if it moves its offers once a ledger or every 250 ms.
// Usage: node evidence/quote-case.ts, from the repository's folder. evidence/quote-case.txt has the output and what is assumed.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const LEDGER = 5000, ROUND = 250, HOUR = 3_600_000;
/** What the maker offers on each side, in dollars, every time it moves. */
const SIZE = 1000;
/** Stellar's fee for one offer in XLM, as in evidence/offers.txt. */
const FEE = 0.00001;
const EDGES = [0.00005, 0.0001, 0.0002, 0.0003, 0.0005, 0.001, 0.002];

// Each line is the time and the price since the line before, in ms and 1e-8 dollars. A line without a price means there was none.
const times: number[] = [], prices: number[] = [];
let clock = 0, sum = 0;
for (const line of gunzipSync(readFileSync(new URL("xlm-prices-47h.csv.gz", import.meta.url))).toString().trimEnd().split("\n")) {
  const [ms, more] = line.split(",");
  clock += Number(ms);
  sum += Number(more);
  times.push(clock);
  prices.push(more ? sum / 1e8 : 0);
}
const from = times[0]!, hours = (clock - from) / HOUR;
/** The place of the last line up to `at`, looked for from `i` on. */
const until = (at: number, i: number) => {
  while (i + 1 < times.length && times[i + 1]! <= at) i++;
  return i;
};

interface Way {
  /** Time between two moves, in ms. */
  every: number;
  /** Whether takers' orders count only at the next move, as with a ledger. If not, a taker has every price until then to pick from. */
  waits?: boolean;
  /** How much longer the maker's call takes than a taker's, in ms. */
  late?: number;
}

/** What takers cost the maker in a day, in dollars, if its offers are `edge` from the price and a taker has costs of `cost` elsewhere. */
function lost({ every, waits, late = 0 }: Way, edge: number, cost: number) {
  const byHour = Array.from({ length: Math.ceil(hours) }, () => 0);
  let trades = 0, i = 0, j = 0;
  for (let at = from; at + every + late <= clock; at += every) {
    i = until(at, i);
    j = until(at + late, Math.max(i, j));
    const quoted = prices[i]!, last = until(at + late + every, j);
    let up = 0, down = 0, open = quoted > 0;
    for (let k = j; k <= last && open; k++) {
      const price = prices[k]!;
      open = price > 0;
      if (waits && k < last) continue;
      up = Math.max(up, price / quoted - 1);
      down = Math.max(down, 1 - price / quoted);
    }
    if (!open) continue;
    for (const off of [up, down]) {
      if ((off - edge - cost) * SIZE <= FEE * quoted) continue;
      byHour[Math.floor((at - from) / HOUR)]! += (off - edge) * SIZE;
      trades++;
    }
  }
  const all = byHour.reduce((a, b) => a + b, 0), mean = all / byHour.length;
  const give = Math.sqrt(byHour.reduce((a, b) => a + (b - mean) ** 2, 0)) / byHour.length;
  return { day: (all / hours) * 24, give: give * 24, trades: (trades / hours) * 24 };
}

const ledger: Way = { every: LEDGER, waits: true }, session: Way = { every: ROUND };
const percent = (n: number, digits = 3) => `${(n * 100).toFixed(digits)}%`;
const shown = ({ day, give, trades }: ReturnType<typeof lost>, part = 1) =>
  `${(day * part).toFixed(2)} ±${(give * part).toFixed(2)}`.padStart(17) + (trades * part).toFixed(0).padStart(7);

console.log(`${hours.toFixed(1)} hours of XLM's price. One maker offers $${SIZE} on each side. Dollars lost in a day, and trades in a day`);
for (const cost of [0, 0.0002, 0.001]) {
  console.log(`\nTakers with ${cost ? `costs of ${percent(cost, 2)}` : "no costs"} elsewhere`);
  console.log(`${"offers".padStart(10)}|${"once a ledger,".padStart(24)}|${"once a ledger,".padStart(24)}|${"every 250 ms,".padStart(24)}|${"every 250 ms,".padStart(24)}`);
  console.log(`${"from price".padStart(10)}|${"takers first in half".padStart(24)}|${"takers always first".padStart(24)}|${"at the best moment".padStart(24)}|${"takers 65 ms quicker".padStart(24)}`);
  for (const edge of EDGES) {
    const first = lost(ledger, edge, cost);
    console.log([percent(edge).padStart(10), shown(first, 0.5), shown(first), shown(lost(session, edge, cost)), shown(lost({ ...session, late: 65 }, edge, cost))].join("|"));
  }
}

console.log("\nHow far offers that move once a ledger have to be from the price to lose no more than those every 250 ms, takers without costs");
for (const edge of EDGES.slice(2, 6)) {
  const goal = lost(session, edge, 0).day;
  const same = (part: number) => {
    let low = 0, high = 0.01;
    for (let n = 0; n < 14; n++) {
      const middle = (low + high) / 2;
      if (lost(ledger, middle, 0).day * part > goal) low = middle;
      else high = middle;
    }
    return percent(high);
  };
  console.log(`${percent(edge)} every 250 ms: ${same(0.5)} if takers are first in half of the ledgers, ${same(1)} if always`);
}

const price = prices.findLast((one) => one > 0)!, fees = (86_400_000 / LEDGER) * 2 * FEE;
console.log(`\nStellar's fees for ${86_400_000 / LEDGER} moves of two offers: ${fees.toFixed(2)} XLM or $${(fees * price).toFixed(2)} a day. Exchange takes none`);
