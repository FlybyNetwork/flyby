import { type ContractAddress, toBase58 } from "@thruputchain/client";

/** Seconds a column lasts, and how many are on sale; see `contract/src/lib.rs`. */
export const COLUMN = 5;
export const COLUMNS = 8;
/** A row is five dollars of Bitcoin's price, the size the odds were fitted on. */
export const ROW = 5n * 100_000_000n;
export const XLM = 10_000_000n;

export interface OpenTap {
  column: bigint;
  row: bigint;
  player: ContractAddress;
}

export function tapKey({ column, row, player }: OpenTap) {
  return `${column}/${row}/${toBase58(player)}`;
}

export interface Range {
  low: number;
  high: number;
  complete: boolean;
}

/** What the contract's `settle` would find: a touch, a miss, or prices missing. */
export function outcome(range: (from: number, seconds: number) => Range, column: number, low: number, row: number) {
  const touched = (r: Range) => r.high >= low && r.low < low + row;
  const from = column * COLUMN;
  const whole = range(from, COLUMN);
  if (whole.complete) return touched(whole) ? "won" : "lost";
  // Over a gap the range also spans prices nobody saw, so look at each second.
  return Array.from({ length: COLUMN }, (_, i) => range(from + i, 1)).some(touched) ? "won" : "back";
}

/** How far the engine's clock is ahead of ours. The price that travelled fastest
 * tells best, unless our clock was set since. */
export function clockGap(known: number, seen: number) {
  return seen < known - 5000 ? seen : Math.max(known, seen);
}

/** Adds a price to those the chart draws. Hidden pages draw nothing, so old ones go here. */
export function remember(prices: { at: number; price: number }[], at: number, price: number) {
  prices.push({ at, price });
  while (prices[0]!.at < at - 30_000) prices.shift();
}

export function columnAt(ms: number) {
  return Math.floor(ms / 1000 / COLUMN);
}
