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

/** How far the engine's clock is ahead of ours. The price that travelled fastest
 * tells best, unless our clock was set since. */
export function clockGap(known: number, seen: number) {
  return seen < known - 5000 ? seen : Math.max(known, seen);
}

export function columnAt(ms: number) {
  return Math.floor(ms / 1000 / COLUMN);
}
