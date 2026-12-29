import type { Mark } from "./chart.ts";
import { tapline } from "./tapline.ts";

/** A tap or its result; any other event is null. */
export function decodeTap(event: { topics: Uint8Array[]; data: Uint8Array }) {
  const { TapEvent, SettleEvent } = tapline.v0_1;
  return TapEvent.decode(event) ?? SettleEvent.decode(event);
}

/** Open taps the session no longer knows: those that a restart undid with its newest block, and those for columns before `from`, which
 * may only be older than what it keeps. */
export function undone(marks: Map<string, Mark>, taps: ReturnType<typeof decodeTap>[], asked: number, from = 0) {
  const known = new Set(taps.map((e) => `${e!.fields.column}/${e!.fields.row}`));
  const newest = Math.max(...taps.map((e) => Number(e!.fields.column)));
  const missing = [...marks].filter(([key, { state, opened, column }]) => {
    // A tap just placed may not be in the history yet, and one long past is not asked for.
    const covered = (state === "open" || state === "hit") && opened! < asked - 2000 && !(column < newest - 24);
    return covered && !known.has(key);
  });
  const keys = (isOld: boolean) => missing.flatMap(([key, { column }]) => (column < from === isOld ? [key] : []));
  return [keys(false), keys(true)] as const;
}
