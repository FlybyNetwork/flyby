// What a market maker in XLM loses to takers who trade on a newer price, if it moves its offers once a ledger or every 250 ms.
// Usage: node evidence/quote-case.ts, from the repository's folder. evidence/quote-case.txt has the output and what is assumed.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";

const LEDGER = 5000, ROUND = 250, HOUR = 3_600_000;
/** What the maker offers on each side, in dollars, every time it moves. */
const SIZE = 1000;
/** Stellar's fee for one offer in XLM, as in evidence/offers.txt. */
const FEE = 0.00001;
const EDGES = [0.00005, 0.0001, 0.0002, 0.0003, 0.0005, 0.001, 0.002];

/** Prices in dollars and the time of each in ms. A price of 0 means there was none. */
export interface Record { times: number[]; prices: number[] }

interface Way {
  /** Time between two moves, in ms. */
  every: number;
  /** When a taker trades: at the price the maker moves at next, as soon as that pays, or at the best price between two moves. */
  when: "end" | "soon" | "best";
  /** How much longer the maker's call takes than a taker's, in ms. */
  late?: number;
}

/** What takers cost the maker in a day, in dollars, if its offers are `edge` from the price and a taker has costs of `cost` elsewhere, and the trades in the whole record. */
export function lost({ times, prices }: Record, { every, when, late = 0 }: Way, edge: number, cost: number) {
  /** The place of the last price up to `at`, looked for from `i` on. */
  const until = (at: number, i: number) => {
    while (i + 1 < times.length && times[i + 1]! <= at) i++;
    return i;
  };
  const from = times[0]!, end = times.at(-1)!, hours = (end - from) / HOUR;
  const byHour = Array.from({ length: Math.ceil(hours) }, () => 0);
  let trades = 0, i = 0, j = 0;
  for (let at = from; at + every + late <= end; at += every) {
    i = until(at, i);
    j = until(at + late, Math.max(i, j));
    const quoted = prices[i]!, last = until(at + late + every, j);
    const pays = (off: number) => (off - edge - cost) * SIZE > FEE * quoted;
    let up = 0, down = 0, open = quoted > 0;
    for (let k = j; k <= last && open; k++) {
      const price = prices[k]!;
      open = price > 0;
      if (when === "end" && k < last) continue;
      if (when !== "soon" || !pays(up)) up = Math.max(up, price / quoted - 1);
      if (when !== "soon" || !pays(down)) down = Math.max(down, 1 - price / quoted);
    }
    if (!open) continue;
    for (const off of [up, down]) {
      if (!pays(off)) continue;
      byHour[Math.floor((at - from) / HOUR)]! += (off - edge) * SIZE;
      trades++;
    }
  }
  const all = byHour.reduce((a, b) => a + b, 0), mean = all / byHour.length;
  const give = Math.sqrt(byHour.reduce((a, b) => a + (b - mean) ** 2, 0)) / byHour.length;
  return { day: (all / hours) * 24, give: give * 24, trades };
}

/** Each line of the file has the time and the price since the line before, in ms and 1e-8 dollars, or no price. */
export function read(): Record {
  const times: number[] = [], prices: number[] = [];
  let clock = 0, sum = 0;
  for (const line of gunzipSync(readFileSync(new URL("xlm-prices-47h.csv.gz", import.meta.url))).toString().trimEnd().split("\n")) {
    const [ms, more] = line.split(",");
    clock += Number(ms);
    sum += Number(more);
    times.push(clock);
    prices.push(more ? sum / 1e8 : 0);
  }
  return { times, prices };
}

/** All that quote-case.txt has below the command. */
export function report() {
  const record = read(), { times, prices } = record, lines: string[] = [];
  const ledger: Way = { every: LEDGER, when: "end" }, session: Way = { every: ROUND, when: "end" };
  const percent = (n: number, digits = 3) => `${(n * 100).toFixed(digits)}%`;
  const shown = ({ day, give, trades }: ReturnType<typeof lost>, part = 1) =>
    `${(day * part).toFixed(2)} ±${(give * part).toFixed(2)}`.padStart(16) + (trades * part).toFixed(0).padStart(6);
  const line = (first: string, rest: string[]) => [first.padStart(10), ...rest.map((one) => one.padStart(22))].join("|");

  lines.push(`${((times.at(-1)! - times[0]!) / HOUR).toFixed(1)} hours of XLM's price. One maker offers $${SIZE} on each side. Dollars lost in a day, and trades in all those hours`);
  for (const cost of [0, 0.0002, 0.001]) {
    lines.push(`\nTakers with ${cost ? `costs of ${percent(cost, 2)}` : "no costs"} elsewhere`);
    lines.push(line("offers", ["once a ledger,", "once a ledger,", "every 250 ms,", "every 250 ms,", "every 250 ms,", "every 250 ms,"]));
    lines.push(line("from price", ["takers first in half", "takers always first", "at the next move", "as soon as it pays", "at the best moment", "takers 65 ms quicker"]));
    for (const edge of EDGES) {
      const first = lost(record, ledger, edge, cost);
      const ways: Way[] = [session, { ...session, when: "soon" }, { ...session, when: "best" }, { ...session, late: 65 }];
      lines.push(line(percent(edge), [shown(first, 0.5), shown(first), ...ways.map((way) => shown(lost(record, way, edge, cost)))]));
    }
  }

  const price = prices.findLast((one) => one > 0)!, fees = (86_400_000 / LEDGER) * 2 * FEE;
  lines.push(`\nStellar's fees for ${86_400_000 / LEDGER} moves of two offers: ${fees.toFixed(2)} XLM or $${(fees * price).toFixed(2)} a day. Exchange takes none`);
  return `${lines.join("\n")}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.stdout.write(report());
