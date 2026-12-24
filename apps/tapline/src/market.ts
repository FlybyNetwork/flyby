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

/** A column counts once this many of its seconds have a price. */
export const ENOUGH = 3;

/** What the contract's `settle` would find: a touch, a miss, or most prices missing. */
export function outcome(range: (from: number, seconds: number) => Range, column: number, low: number, row: number) {
  // Over a gap the whole range would also span prices nobody saw, so look at each second.
  const seen = Array.from({ length: COLUMN }, (_, i) => range(column * COLUMN + i, 1)).filter((r) => r.complete);
  if (seen.length < ENOUGH) return "back";
  return seen.some((r) => r.high >= low && r.low < low + row) ? "won" : "lost";
}

/** Adds a price to those the chart draws. Hidden pages draw nothing, so old ones go here. */
export function remember(prices: { at: number; price: number }[], at: number, price: number) {
  prices.push({ at, price });
  while (prices[0]!.at < at - 30_000) prices.shift();
}

export function columnAt(ms: number) {
  return Math.floor(ms / 1000 / COLUMN);
}
