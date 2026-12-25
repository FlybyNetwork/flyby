// The contract's own sums (contract/src/arena.rs), so that a page sends only what will be taken.

export interface Point { x: number; y: number; z: number }
export interface Block { low: Point; high: Point }

export const RADIUS = 35;
export const TALL = 175;
export const EYE = 162;
export const STEP_UP = 46;
export const JUMP = 125;
export const SPEED = 640;
export const LEASH = 400;
export const EDGE = 1900;
const WHOLE = 1 << 20;

const overlaps = (low: number, high: number, from: number, to: number) => low < to && from < high;

/** How far along `ray` it enters the box, of 2^20, if it does before its end. */
export function enters(from: Point, ray: Point, low: Point, high: Point): number | undefined {
  let first = 0;
  let last = WHOLE;
  for (const axis of ["x", "y", "z"] as const) {
    if (ray[axis] === 0) {
      if (from[axis] <= low[axis] || from[axis] >= high[axis]) return;
      continue;
    }
    const along = (edge: number) => Math.trunc(((edge - from[axis]) * WHOLE) / ray[axis]);
    const a = along(low[axis]);
    const b = along(high[axis]);
    first = Math.max(first, Math.min(a, b));
    last = Math.min(last, Math.max(a, b));
    if (first >= last) return;
  }
  return first;
}

/** How far a shot gets before something solid, of 2^20. */
export const wall = (blocks: Block[], from: Point, ray: Point) =>
  blocks.reduce((end, b) => Math.min(end, enters(from, ray, b.low, b.high) ?? WHOLE), WHOLE);

const under = (b: Block, p: Point) =>
  overlaps(b.low.x, b.high.x, p.x - RADIUS, p.x + RADIUS) && overlaps(b.low.y, b.high.y, p.y - RADIUS, p.y + RADIUS);

/** The top of what is under a player's feet. */
export const floor = (blocks: Block[], p: Point) =>
  blocks.reduce((top, b) => (under(b, p) && b.high.z <= p.z + STEP_UP ? Math.max(top, b.high.z) : top), 0);

/** Blocks this high stop a player at any height. */
export const WALL = 300;

/** Whether the contract lets a player go from one whole place to another. */
export function passes(blocks: Block[], from: Point, to: Point): boolean {
  const most = EDGE - RADIUS;
  if (Math.abs(to.x) > most || Math.abs(to.y) > most || to.z < 0) return false;
  const ray = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
  const half = RADIUS - 2;
  return blocks.every((b) => {
    const low = { x: b.low.x - half, y: b.low.y - half, z: b.low.z - TALL };
    const high = { x: b.high.x + half, y: b.high.y + half, z: b.high.z >= WALL ? Infinity : b.high.z - STEP_UP };
    const stands = (["x", "y", "z"] as const).every((a) => overlaps(low[a], high[a], to[a], to[a] + 1));
    return !stands && enters(from, ray, low, high) === undefined;
  });
}

export const COST = 64;
/** What the contract takes a move for, in 64ths of a centimetre. */
export const cost = (a: Point, b: Point) =>
  Math.max(Math.floor(Math.hypot(a.x - b.x, a.y - b.y) * COST), Math.abs(a.z - b.z) * COST);

export const distance = (a: Point, b: Point) => Math.floor(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
