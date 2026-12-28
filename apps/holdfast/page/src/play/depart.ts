// The way out of a match, to the door or into another region.
import { choose } from "../../../src/arenas.ts";
import { net } from "../link/chip.ts";
import { loadAs } from "./visit.ts";

/** `close` gives the seat up, and `waits` is told if the player has to stay for a while first, and whether for a hit. Only the first press counts. */
export function departure(close: () => void, waits: (isHit: boolean) => void) {
  let going = false;
  return async (to: Parameters<typeof loadAs>[0], region?: string) => {
    if (going) return;
    going = true;
    close();
    await net.leave?.(waits);
    // Only now, as a way back into the old region may have ended meanwhile and kept that one.
    if (region) choose(region);
    loadAs(to);
  };
}
