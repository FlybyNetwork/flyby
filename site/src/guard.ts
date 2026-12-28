// What the price guard on Stellar says about each oracle, in words.

import type { Look } from "@flyby/sdk/bindings/stellar/guard/index.js";

/** As the guard has it: how many have to agree. */
const FEWEST = 3;
/** Of the guard's prices. */
const UNIT = 1e14;

export interface Row { name: string; address: string; price?: number; seconds?: number; note: string }

const clock = (ms: number) => {
  const at = new Date(ms);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
};

/** How long ago a Unix second was, or how far ahead it is. */
export function when(second: number) {
  const seconds = Math.round(Date.now() / 1000 - second);
  const size = Math.abs(seconds);
  const [n, unit] = size < 100 ? [size, "second"] : size < 6000 ? [Math.round(size / 60), "minute"] : [Math.round(size / 3600), "hour"];
  // Clocks are off by seconds.
  return seconds < -30 ? `${n} ${unit}s ahead` : `${seconds < 0 ? 0 : n} ${unit}${n === 1 ? "" : "s"} ago`;
}

export function read(look: Look): { price?: number; note: string; rows: Row[] } {
  const all = look.answers.length;
  if (!all) return { note: "It has BTC and XLM alone.", rows: [] };
  const agreed = look.median === null ? undefined : Number(look.median) / UNIT;
  const rows = look.answers.map(({ source, last, state }) => {
    const price = state.tag === "Missing" ? undefined : Number(last.price) / UNIT;
    const off = agreed && price ? `${(Math.ceil((1e4 * Math.abs(price - agreed)) / agreed) / 100).toFixed(2)}% ${price > agreed ? "above" : "below"} the price` : "Too far from the median";
    const note = state.tag === "Counted" ? (agreed === undefined ? "Fresh" : "Agrees")
      : state.tag === "Stale" ? `Left out. Too old since ${clock(Number(state.values[0]) * 1000)}`
      : state.tag === "Missing" ? "Left out. It gave no price"
      : state.tag === "Ahead" ? "Left out. Its clock is ahead"
      : `Left out. ${off}`;
    return { name: source.kind.tag === "Flyby" ? "Ours" : source.kind.tag, address: source.address, price, seconds: price === undefined ? undefined : Number(last.timestamp), note };
  });
  const counted = look.answers.filter((a) => a.state.tag === "Counted").length;
  const fresh = counted + look.answers.filter((a) => a.state.tag === "Apart").length;
  const note = agreed !== undefined ? `${counted} of ${all} oracles are within 2% of the price.`
    : `No price now. ${fresh < FEWEST ? `Only ${fresh} of ${all} oracles have a fresh one, and it takes ${FEWEST}` : `Fewer than ${FEWEST} of ${all} oracles agree within 2%`}. A contract that asks is told so, and gets no price.`;
  return { price: agreed, note, rows };
}
