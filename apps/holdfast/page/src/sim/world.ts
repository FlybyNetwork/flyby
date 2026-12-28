import type { Material } from "./material.ts";
import type { Ladder } from "./types.ts";

/** What each YARD block is made of, as it is drawn (sand under the lane, painted container-sized blocks of metal). */
export const YARD_MADE: Material[] = [
  "earth",
  "earth",
  "concrete",
  "plaster",
  "plaster",
  "plaster",
  "brick",
  "concrete",
  "sheet_metal",
  "sheet_metal",
  "wood",
  "wood",
  "wood",
  "concrete",
];
/** The yard's ladder: up the east face of the 4 m block west of the start, onto its roof. */
export const YARD_LADDERS: Ladder[] = [{ x: -5, z: 8, nx: 1, nz: 0, width: 0.6, y0: 0, y1: 4 }];
/** The YARD blocks that are hollow (Box.hollow), by place: the two container-sized steel blocks and the three crates. */
export const YARD_HOLLOW: ReadonlySet<number> = new Set([8, 9, 10, 11, 12]);
