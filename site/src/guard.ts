// What the price guard on Stellar says about each oracle, in words.

import type { Look } from "@flyby/sdk/bindings/stellar/guard/index.js";

/** As the guard has it: how many have to agree. */
export const FEWEST = 3;
/** Of the guard's prices. */
const UNIT = 1e14;

export interface Row { name: string; address: string; price?: number; seconds?: number; counts: boolean; note: string }

const clock = (ms: number) => {
  const at = new Date(ms);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
};

const middle = (prices: number[]) => {
  const sorted = prices.sort((a, b) => a - b);
  const half = sorted.length / 2;
  return (sorted[Math.ceil(half) - 1]! + sorted[Math.floor(half)]!) / 2;
};

/** Keeps since when each oracle has been too far off, which the contract cannot know. */
export function reader(opened = Date.now()) {
  const off = new Map<string, number>();
  let isFirst = true;
  return (look: Look): { median?: number; note: string; rows: Row[] } => {
    const fresh = look.answers.filter((a) => a.state.tag === "Counted" || a.state.tag === "Apart");
    const counted = fresh.filter((a) => a.state.tag === "Counted").length;
    const median = look.median === null ? undefined : Number(look.median) / UNIT;
    const near = median ?? (fresh.length ? middle(fresh.map((a) => Number(a.last.price) / UNIT)) : 0);
    const rows = look.answers.map(({ source, last, state }) => {
      const name = source.kind.tag === "Flyby" ? "Ours" : source.kind.tag;
      const price = state.tag === "Missing" ? undefined : Number(last.price) / UNIT;
      if (state.tag !== "Apart") off.delete(source.address);
      else if (!off.has(source.address)) off.set(source.address, isFirst ? opened : Date.now());
      const since = off.get(source.address);
      const note = state.tag === "Counted" ? (median === undefined ? "Fresh" : "Counted")
        : state.tag === "Stale" ? `Left out. Too old since ${clock(Number(state.values[0]) * 1000)}`
        : state.tag === "Missing" ? "Left out. It gave no price"
        : `Left out. ${((100 * Math.abs(price! - near)) / near).toFixed(1)}% ${price! > near ? "above" : "below"} the middle, since ${since === opened ? "before " : ""}${clock(since!)}`;
      return { name, address: source.address, price, seconds: price === undefined ? undefined : Number(last.timestamp), counts: state.tag === "Counted", note };
    });
    isFirst = false;
    const all = look.answers.length;
    const note = median !== undefined ? `${counted} of ${all} oracles agree within 2%.`
      : fresh.length < FEWEST ? `No price now. Only ${fresh.length} of ${all} oracles have a fresh one, and it takes ${FEWEST}.`
      : `No price now. Fewer than ${FEWEST} of ${all} oracles agree within 2%.`;
    return { median, note, rows };
  };
}
