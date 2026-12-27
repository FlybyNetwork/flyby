import type { Mark } from "./chart.ts";
import { tapline } from "./tapline.ts";

/** A tap or its result; any other event is null. */
export function decodeTap(event: { topics: Uint8Array[]; data: Uint8Array }) {
  const { TapEvent, SettleEvent } = tapline.v0_1;
  return TapEvent.decode(event) ?? SettleEvent.decode(event);
}

/** Open taps the session no longer knows: a restart can undo its newest block. */
export function undone(marks: Map<string, Mark>, taps: ReturnType<typeof decodeTap>[], asked: number) {
  const known = new Set(taps.map((e) => `${e!.fields.column}/${e!.fields.row}`));
  const newest = Math.max(...taps.map((e) => Number(e!.fields.column)));
  return [...marks].flatMap(([key, { state, opened, column }]) => {
    // A tap just placed may not be in the history yet, and one long past is not asked for.
    const covered = state === "open" && opened! < asked - 2000 && !(column < newest - 24);
    return covered && !known.has(key) ? [key] : [];
  });
}

/** What a board paid in the ends of bets that are not in `told` yet, which they are from then on. */
export function news(told: Set<string>, events: ReturnType<typeof decodeTap>[]) {
  let [paid, stake, squares] = [0n, 0n, 0];
  for (const event of events) {
    const key = `${event?.fields.column}/${event?.fields.row}`;
    if (event?.name !== "SettleEvent" || told.has(key)) continue;
    told.add(key);
    if (!event.fields.paid) continue;
    [paid, stake, squares] = [paid + event.fields.paid, stake + event.fields.stake, squares + 1];
  }
  return { paid, stake, squares };
}
