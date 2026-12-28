// The way out of a match, to the door or into another region.
import { net } from "../link/chip.ts";
import { loadAs } from "./visit.ts";

/** `close` gives the seat up, and `waits` is told if the player has to stay for a while first. Only the first press counts. */
export function departure(close: () => void, waits: () => void) {
  let going = false;
  return async (to: Parameters<typeof loadAs>[0]) => {
    if (going) return;
    going = true;
    close();
    await net.leave?.(waits);
    loadAs(to);
  };
}
