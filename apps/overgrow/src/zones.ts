// The outlines of what each seat holds, on the lattice of cell centres. A cell's neighbours are the eight around it, so
// cells that touch at a corner are joined too.

import { SIDE } from "./garden.ts";

/** The lattice has a row and a column of nothing around it, so that every outline closes. */
export const WIDE = SIDE + 2;
export const node = (cell: number) => (Math.floor(cell / SIDE) + 1) * WIDE + (cell % SIDE) + 1;
/** Above a half, so that a gap stays between two zones. */
const LEVEL = 0.58;
const T = 0, R = 1, B = 2, L = 3;
/** Which sides of a square of four nodes the outline goes in and out by, with what is held on its right. The bits of a
 * case are the corners held: top left, top right, bottom right, bottom left. */
const CASES: number[][] = [[], [T, L], [R, T], [R, L], [B, R], [T, L, B, R], [B, T], [B, L], [L, B], [T, B], [R, T, L, B], [R, B], [L, R], [T, R], [L, T], []];
/** The same for two corners across, when they are joined. */
const JOINED: Record<number, number[]> = { 5: [T, R, B, L], 10: [L, T, R, B] };

const next = new Int16Array(2 * WIDE * WIDE);
/** The outline crosses each side of a square at one point at most. */
const crossing = (tile: number, side: number) =>
  side === T ? tile : side === B ? tile + WIDE : WIDE * WIDE + (side === L ? tile : tile + 1);

/** Draws around where `held` is above the level, in units of a cell. `split` tells where two corners across are not to be
 * joined, as two others across are. */
export function outline(held: Float32Array, path: Pick<Path2D, "moveTo" | "lineTo" | "closePath">, split: (tile: number) => boolean) {
  next.fill(-1);
  let any = false;
  for (let y = 0; y < WIDE - 1; y++) {
    for (let x = 0; x < WIDE - 1; x++) {
      const tile = y * WIDE + x;
      const corners = +(held[tile]! > LEVEL) | (+(held[tile + 1]! > LEVEL) << 1) | (+(held[tile + WIDE + 1]! > LEVEL) << 2) | (+(held[tile + WIDE]! > LEVEL) << 3);
      if (!corners || corners === 15) continue;
      any = true;
      const sides = corners in JOINED && !split(tile) ? JOINED[corners]! : CASES[corners]!;
      for (let i = 0; i < sides.length; i += 2) next[crossing(tile, sides[i]!)] = crossing(tile, sides[i + 1]!);
    }
  }
  if (!any) return;
  for (let first = 0; first < next.length; first++) {
    if (next[first]! < 0) continue;
    for (let at = first, start = true; next[at]! >= 0; start = false) {
      const down = at >= WIDE * WIDE, from = down ? at - WIDE * WIDE : at;
      const a = held[from]!, along = (LEVEL - a) / (held[from + (down ? WIDE : 1)]! - a);
      // Half a cell in from the lattice's corner, less the row around it.
      const x = (from % WIDE) - 0.5 + (down ? 0 : along), y = Math.floor(from / WIDE) - 0.5 + (down ? along : 0);
      if (start) path.moveTo(x, y);
      else path.lineTo(x, y);
      const then = next[at]!;
      next[at] = -1;
      at = then;
    }
    path.closePath();
  }
}

/** For each seat, the cell of what it holds that is furthest from others, where a name fits best: `last` if that is as good. */
export function middles(cells: Uint8Array, seats: number, last: (number | undefined)[]) {
  const deep = new Uint8Array(WIDE * WIDE), who = new Uint8Array(WIDE * WIDE);
  cells.forEach((seat, cell) => (who[node(cell)] = seat));
  const least = (at: number, beside: number[]) => 1 + Math.min(...beside.map((by) => (who[at + by] === who[at] ? deep[at + by]! : 0)));
  for (let at = WIDE; at < WIDE * (WIDE - 1); at++) if (who[at]) deep[at] = least(at, [-1, -WIDE - 1, -WIDE, -WIDE + 1]);
  for (let at = WIDE * (WIDE - 1) - 1; at >= WIDE; at--) if (who[at]) deep[at] = Math.min(deep[at]!, least(at, [1, WIDE - 1, WIDE, WIDE + 1]));
  return Array.from({ length: seats }, (_, seat) => {
    let best: number | undefined, most = 0;
    cells.forEach((now, cell) => {
      // What it had has to be beaten by more than a cell, or names would wander.
      const worth = now === seat + 1 ? deep[node(cell)]! * 2 + (cell === last[seat] ? 3 : 0) : 0;
      if (worth > most) [best, most] = [cell, worth];
    });
    return best;
  });
}
