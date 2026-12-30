// The contract's idea of what is solid and where a body can go, in its whole
// centimetres, so that the page sends only what will be taken.
import { DOCK_AT, dockBoxes, dockSolids } from "../sim/dock.ts";
import { DOCK_LEVEL } from "../sim/island.ts";
import type { Box, World } from "../sim/types.ts";
import { enters } from "../../bots/rules.ts";

export interface Point {
  x: number;
  y: number;
  z: number;
}
export interface Block {
  low: Point;
  high: Point;
}
/** A moving body is as tall as a crouched one: the contract is not told when in a step someone stood up. */
const RADIUS = 30,
  TALL = 125,
  STEP_UP = 46;
/** East of the quay is water, with a bed this deep to swim over. */
const QUAY = 6030,
  BED = -400,
  WATER = -100,
  CELL = 400;
const EAST = 8900,
  WEST = -6250,
  SIDE = 4450;

export function dock(): { blocks: Block[] } {
  const up = (v: number) => Math.ceil(v * 100 - 1e-6),
    down = (v: number) => Math.floor(v * 100 + 1e-6),
    boxes = dockBoxes();
  // The fine shapes that only stop shots are in nobody's way, and the contract has none of them.
  const blocks = dockSolids().filter((_, i) => !boxes[i]!.shot).map(([x0, y0, z0, x1, y1, z1]) => ({
    low: { x: up(x0), y: up(z0), z: up(y0) },
    high: { x: down(x1), y: down(z1), z: down(y1) },
  }));
  return { blocks };
}

/** `world` with walls to the sky and a bed under the water where the contract lets nobody go further, for the rules
 *  that move the page's own player. Nothing is drawn there, and shots pass. */
export function edged(world: World): World {
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Box => ({
    min: [DOCK_AT[0] + x0 / 100, DOCK_LEVEL + z0 / 100, DOCK_AT[1] + y0 / 100],
    max: [DOCK_AT[0] + x1 / 100, DOCK_LEVEL + z1 / 100, DOCK_AT[1] + y1 / 100],
    mat: "earth",
  });
  const [far, low, sky] = [200, -2000, 10_000],
    added = [
      box(WEST - far, WEST, -SIDE - far, SIDE + far, low, sky),
      box(EAST, EAST + far, -SIDE - far, SIDE + far, low, sky),
      box(WEST - far, EAST + far, -SIDE - far, -SIDE, low, sky),
      box(WEST - far, EAST + far, SIDE, SIDE + far, low, sky),
      box(QUAY, EAST, -SIDE, SIDE, BED - far, BED),
    ];
  return {
    ...world,
    boxes: [...world.boxes, ...added],
    bodyOnly: [...(world.bodyOnly ?? []), ...added.map((_, i) => world.boxes.length + i)],
  };
}

const grids = new WeakMap<Block[], Map<number, Block[]>>();
const key = (i: number, j: number) => i * 1000 + j;
/** The blocks near a stretch of ground: a tick asks several times, and there are thousands. */
function near(blocks: Block[], x0: number, x1: number, y0: number, y1: number): Iterable<Block> {
  let grid = grids.get(blocks);
  if (!grid) {
    grids.set(blocks, (grid = new Map()));
    for (const b of blocks)
      for (let i = Math.floor(b.low.x / CELL); i <= Math.floor(b.high.x / CELL); i++)
        for (let j = Math.floor(b.low.y / CELL); j <= Math.floor(b.high.y / CELL); j++) {
          const k = key(i, j);
          (grid.get(k) ?? grid.set(k, []).get(k)!).push(b);
        }
  }
  const found = new Set<Block>();
  for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++)
    for (let j = Math.floor(y0 / CELL); j <= Math.floor(y1 / CELL); j++)
      for (const b of grid.get(key(i, j)) ?? []) found.add(b);
  return found;
}

const overlaps = (low: number, high: number, from: number, to: number) => low < to && from < high;

/** The top of what is under a player's feet. */
export function floor(blocks: Block[], p: Point): number {
  let top = p.x <= QUAY ? 0 : BED;
  for (const b of near(blocks, p.x - RADIUS, p.x + RADIUS, p.y - RADIUS, p.y + RADIUS)) {
    if (
      b.high.z > top &&
      b.high.z <= p.z + STEP_UP &&
      overlaps(b.low.x, b.high.x, p.x - RADIUS, p.x + RADIUS) &&
      overlaps(b.low.y, b.high.y, p.y - RADIUS, p.y + RADIUS)
    )
      top = b.high.z;
  }
  return top;
}

/** Where whoever falls here comes to rest: water carries them. */
export const rest = (blocks: Block[], p: Point) => Math.max(floor(blocks, p), p.x <= QUAY ? 0 : WATER);

/** Whether a straight way from one place to another goes through something solid. */
export function passes(blocks: Block[], from: Point, to: Point): boolean {
  if (to.x > EAST - RADIUS || to.x < WEST + RADIUS || Math.abs(to.y) > SIDE - RADIUS || to.z < (to.x <= QUAY ? 0 : BED))
    return false;
  const half = RADIUS - 2,
    ray = [to.x - from.x, to.y - from.y, to.z - from.z];
  for (const b of near(
    blocks,
    Math.min(from.x, to.x) - RADIUS,
    Math.max(from.x, to.x) + RADIUS,
    Math.min(from.y, to.y) - RADIUS,
    Math.max(from.y, to.y) + RADIUS,
  )) {
    const low = [b.low.x - half, b.low.y - half, b.low.z - TALL],
      high = [b.high.x + half, b.high.y + half, b.high.z - STEP_UP],
      at = [from.x, from.y, from.z],
      end = [to.x, to.y, to.z];
    if (end.every((v, i) => low[i]! < v + 1 && v < high[i]!)) return false;
    let first = 0,
      last = 1;
    for (let i = 0; i < 3 && first < last; i++) {
      if (!ray[i]) {
        if (at[i]! <= low[i]! || at[i]! >= high[i]!) last = -1;
        continue;
      }
      const a = (low[i]! - at[i]!) / ray[i]!,
        c = (high[i]! - at[i]!) / ray[i]!;
      first = Math.max(first, Math.min(a, c));
      last = Math.min(last, Math.max(a, c));
    }
    if (first < last) return false;
  }
  return true;
}

/** The nearest place clear of walls. The contract lets a body stand 2 cm deep in one, and to the page a wall that
 *  someone is in is none: they could walk on through it. */
export function clear(blocks: Block[], p: Point): Point {
  const half = RADIUS + 1,
    at = { ...p };
  for (let n = 0; n < 4; n++) {
    let moved = false;
    for (const b of near(blocks, at.x - half, at.x + half, at.y - half, at.y + half)) {
      if (
        !overlaps(b.low.z - TALL, b.high.z - STEP_UP, at.z, at.z + 1) ||
        !overlaps(b.low.x, b.high.x, at.x - half, at.x + half) ||
        !overlaps(b.low.y, b.high.y, at.y - half, at.y + half)
      )
        continue;
      const ways = [b.low.x - half - at.x, b.high.x + half - at.x, b.low.y - half - at.y, b.high.y + half - at.y],
        least = ways.reduce((a, w) => (Math.abs(w) < Math.abs(a) ? w : a));
      if (Math.abs(least) > half) continue;
      if (ways.indexOf(least) < 2) at.x += least;
      else at.y += least;
      moved = true;
    }
    if (!moved) return at;
  }
  return p;
}

/** Whom a shot hits first, by the contract's rules of bodies (arena.rs `body`, `damage`), if nothing at all is in its
 *  way: what the contract lets a shot pass, like a railing, is left for it to say. */
export function struck<T extends { feet: Point; low: boolean }>(
  blocks: Block[],
  from: Point,
  ray: Point,
  bodies: T[],
): { who: T; zone: number; damage: number } | undefined {
  let best: { who: T; zone: number; t: number } | undefined;
  for (const who of bodies) {
    const { feet, low } = who,
      [knee, waist, neck, tall] = low ? ([45, 65, 95, 125] as const) : ([90, 115, 150, 180] as const);
    const enter = (half: number, bottom: number, top: number) =>
      enters(
        from,
        ray,
        { x: feet.x - half, y: feet.y - half, z: feet.z + bottom },
        { x: feet.x + half, y: feet.y + half, z: feet.z + top },
      );
    const head = enter(13, neck - 1, tall),
      rest = enter(25, 0, neck),
      t = Math.min(head ?? 1, rest ?? 1);
    if (t >= (best?.t ?? 1)) continue;
    const high = from.z + ray.z * t - feet.z;
    best = { who, t, zone: head !== undefined && head <= t ? 0 : high >= waist ? 1 : high >= knee ? 2 : 4 };
  }
  if (!best) return;
  const end = { x: from.x + ray.x * best.t, y: from.y + ray.y * best.t, z: from.z + ray.z * best.t },
    way = { x: end.x - from.x, y: end.y - from.y, z: end.z - from.z };
  for (const b of near(
    blocks,
    Math.min(from.x, end.x),
    Math.max(from.x, end.x),
    Math.min(from.y, end.y),
    Math.max(from.y, end.y),
  ))
    if (enters(from, way, b.low, b.high) !== undefined) return;
  const whole = best.zone === 0 ? 132 : best.zone === 1 ? 33 : best.zone === 2 ? 41 : 25;
  return {
    who: best.who,
    zone: best.zone,
    damage: Math.round(whole * 0.97 ** (Math.hypot(way.x, way.y, way.z) / 952.5)),
  };
}
