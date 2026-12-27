// The one cloud layer the sky draws and the sunlight's shadow reads: a shell GRADE.cloudHeight over the map's centre that bends
// down toward the horizon, so far heaps keep their shape (a flat plane seen edge-on squashes them into streaks), and the
// sky's ray from the eye and the sunlight's ray to the ground meet the same cloud wherever the player stands.
import GRADE from "./sky-grade.json";

/** The shell's radius, m: its rim at the horizon lies 5.3 km from the centre, steep enough that low heaps are not squashed flat, so no two points of it seen are a tile apart. */
const CLOUD_ROUND = 10000;

/** The sky's finer heaps: gradient-noise cells across one field tile (about 90 m and 28 m), whole so the noise repeats with the tile. */
export const CLOUD_DETAIL = [142, 457] as const;

/** What the layer's sum needs of a number: the shader's nodes have these methods, and so does a test's wrapper of numbers. */
export interface Arith<T> {
  add(b: T | number): T;
  sub(b: T | number): T;
  mul(b: T | number): T;
  div(b: T | number): T;
  sqrt(): T;
  max(b: number): T;
  negate(): T;
}

/** Where the ray from `o` along the unit `d` (x, y, z) meets the layer, as ground metres (x, z), and how far along: t <= 0 is none. */
export function layerHit<T extends Arith<T>>(
  [ox, oy, oz]: readonly T[],
  [dx, dy, dz]: readonly T[],
): { x: T; z: T; t: T } {
  const cy = oy.sub(GRADE.cloudHeight - CLOUD_ROUND);
  const b = ox.mul(dx).add(cy.mul(dy)).add(oz.mul(dz)),
    c = ox
      .mul(ox)
      .add(cy.mul(cy))
      .add(oz.mul(oz))
      .sub(CLOUD_ROUND * CLOUD_ROUND);
  // -c / (b + root) is root - b without taking two near numbers apart, which in 32 bits loses metres.
  const t = c.negate().div(b.add(b.mul(b).sub(c).max(0).sqrt()));
  return { x: ox.add(dx.mul(t)), z: oz.add(dz.mul(t)), t };
}

/** The field's offset, m, once the layer has drifted `metres` downwind along `wind` (x, z) with the field turned `turn` turns:
 *  each axis wrapped by the tile the field repeats over, so it stays exact in a shader's 32 bits however long the clock. */
export function cloudShift(metres: number, turn: number, [wx, wz]: readonly number[]): [number, number] {
  const a = turn * 2 * Math.PI,
    cs = Math.cos(a),
    sn = Math.sin(a),
    tile = GRADE.cloudTile,
    wrap = (v: number): number => v - Math.floor(v / tile) * tile;
  return [wrap((wx * cs - wz * sn) * metres), wrap((wx * sn + wz * cs) * metres)];
}
