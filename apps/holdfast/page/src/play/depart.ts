// The way out of a match, to the door or into another region.
import { choose } from "../../../src/arenas.ts";
import { net } from "../link/chip.ts";
import { loadAs } from "./visit.ts";

/** `close` gives the seat up, and `waits` is told if the player has to stay for a while first, and whether for a hit. Only the first press counts,
 *  but of the regions the last one picked. */
export function departure(close: () => void, waits: (isHit: boolean) => void) {
  let going = false,
    picked: string | undefined;
  return async (to: Parameters<typeof loadAs>[0], region?: string) => {
    // Kept at once, for a reload or a second pick while the player still waits.
    if (region) choose((picked = region));
    if (going) return;
    going = true;
    close();
    await net.leave?.(waits);
    // Again, as a way back into the old region may have ended meanwhile and kept that one.
    if (picked) choose(picked);
    loadAs(to);
  };
}
