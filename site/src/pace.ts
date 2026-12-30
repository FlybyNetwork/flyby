// How fast blocks come, from the heights that were read.

export interface Reading {
  at: number;
  block: number;
}

/** Heights are looked at this far back. */
const WINDOW_MS = 2500;
/** A session at rest may take 1.5 seconds to the next block, so none in less than this says nothing. */
const NONE_MS = 2000;
/** Across a longer gap the page was hidden, and the pace may have been another. Slow answers come within this. */
const GAP_MS = 7000;

/** The readings that still count, with this one. */
export function heard(readings: Reading[], now: Reading) {
  const last = readings.at(-1);
  if (!last || now.block < last.block || now.at - last.at > GAP_MS) return [now];
  // One from before the window is needed to span it.
  const from = readings.findLastIndex(({ at }) => now.at - at > WINDOW_MS);
  return [...readings.slice(Math.max(0, from)), now];
}

/** Blocks a second, or `undefined` while there is too little to tell by. */
export function perSecond(readings: Reading[]) {
  const [first, last] = [readings[0]!, readings.at(-1)!];
  const span = last.at - first.at;
  return span > (last.block > first.block ? 400 : NONE_MS) ? ((last.block - first.block) * 1000) / span : undefined;
}

/** With less than this the session takes only withdrawals. */
const FULL_GB = 2;

/** What to say beside the room on a disk that lasts for so many hours, or of a session that keeps its blocks for `keepHours`. Nothing of
 * months, which one hour doesn't tell. */
export function lasts(freeGb: number, hours?: number, keepHours?: number) {
  if (freeGb < FULL_GB) return ", so the session takes only withdrawals";
  if (keepHours) return `. The last ${keepHours === 1 ? "hour is" : `${keepHours} hours are`} kept`;
  if (hours === undefined || hours > 24 * 60) return "";
  const [n, unit] = hours < 48 ? [hours, "hour"] : [Math.floor(hours / 24), "day"];
  return `, ${n ? `enough for about ${n} ${unit}${n > 1 ? "s" : ""}` : "enough for less than an hour"} if it goes on as in the last hour`;
}
