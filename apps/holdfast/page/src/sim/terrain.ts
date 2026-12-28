import * as fm from "./fmath.ts";
// Ground that is not flat: a height for every point, the same on every machine (plain arithmetic, no tables).

interface Hill {
  x: number;
  z: number;
  radius: number;
  height: number;
}

/** Heights on a square grid (metres, row-major in x then z), sampled bilinearly and held at the edge value beyond it. */
export interface Grid {
  minX: number;
  minZ: number;
  cell: number;
  nx: number;
  nz: number;
  h: ArrayLike<number>;
}

export interface TerrainSpec {
  /** The patch of world the hills live in; outside it the ground is at `base`. */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  base: number;
  /** Metres over which the hills fade to `base` at the patch's edge, so it meets flat ground without a step. */
  fade: number;
  hills: Hill[];
  /** Levelled ground for buildings and roads: flat at `height` within `radius`, easing back to the hills over `blend`. */
  pads?: { x: number; z: number; radius: number; height: number; blend: number }[];
  /** A stream bed: a channel cut along a wandering line of constant x. */
  stream?: { x: number; wander: number; wavelength: number; width: number; depth: number };
  /** The land under everything, added to the rest (the island; 0 under the hills patch). */
  grid?: Grid;
}

/** The terrain formula's numbers: a hill's reach in squared radii; the rolls' amplitude, x and z frequency and phase;
 *  the ripple's amplitude and frequencies; how much a stream bed deepens per metre of height; the slope's half step. */
const HILL_REACH = 9,
  ROLL = [0.35, 0.21, 1.3, 0.17, 0.4] as const,
  RIPPLE = [0.18, 0.53, 0.37] as const,
  STREAM_BANK = 0.03,
  SLOPE_STEP = 0.25;

const smooth = (t: number) => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};

export function gridHeight(g: Grid, x: number, z: number): number {
  const fx = Math.min(Math.max((x - g.minX) / g.cell, 0), g.nx - 1),
    fz = Math.min(Math.max((z - g.minZ) / g.cell, 0), g.nz - 1);
  const i = Math.min(Math.floor(fx), g.nx - 2),
    j = Math.min(Math.floor(fz), g.nz - 2),
    u = fx - i,
    v = fz - j,
    k = j * g.nx + i;
  const a = g.h[k],
    b = g.h[k + 1],
    c = g.h[k + g.nx],
    d = g.h[k + g.nx + 1];
  return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
}

export function terrainHeight(t: TerrainSpec, x: number, z: number): number {
  const edge = Math.min(x - t.minX, t.maxX - x, z - t.minZ, t.maxZ - z),
    base = t.grid ? t.base + gridHeight(t.grid, x, z) : t.base;
  if (edge <= 0) return base;
  let h = 0;
  for (const k of t.hills) {
    const d2 = ((x - k.x) * (x - k.x) + (z - k.z) * (z - k.z)) / (k.radius * k.radius);
    if (d2 < HILL_REACH) h += k.height * fm.exp(-d2);
  }
  // Small rolls so no stretch is perfectly even.
  h +=
    ROLL[0] * fm.sin(x * ROLL[1] + ROLL[2]) * fm.sin(z * ROLL[3] + ROLL[4]) +
    RIPPLE[0] * fm.sin(x * RIPPLE[1] + z * RIPPLE[2]);
  for (const p of t.pads ?? []) {
    const w = smooth(1 - (fm.hypot(x - p.x, z - p.z) - p.radius) / p.blend);
    h += (p.height - h) * w;
  }
  if (t.stream) {
    const s = t.stream,
      off = x - (s.x + s.wander * fm.sin((z / s.wavelength) * 2 * Math.PI));
    h -= s.depth * fm.exp(-(off * off) / (s.width * s.width)) * (1 + Math.max(0, h) * STREAM_BANK);
  }
  return base + h * smooth(edge / t.fade);
}

/** Which way is downhill and how steeply: the height's rate of change along x and z. */
export function terrainSlope(ground: (x: number, z: number) => number, x: number, z: number): [dx: number, dz: number] {
  const e = SLOPE_STEP;
  return [(ground(x + e, z) - ground(x - e, z)) / (2 * e), (ground(x, z + e) - ground(x, z - e)) / (2 * e)];
}

/** The hills east of the test yard: two hills with a saddle between, a steep knoll, and a stream down the middle. */
export const TEST_HILLS: TerrainSpec = {
  minX: 40,
  maxX: 220,
  minZ: -90,
  maxZ: 90,
  base: 0,
  fade: 22,
  hills: [
    { x: 95, z: -25, radius: 30, height: 13 },
    { x: 164, z: 52, radius: 30, height: 16 },
    { x: 175, z: -45, radius: 16, height: 14 },
    { x: 80, z: 50, radius: 22, height: 6 },
  ],
  // The town's shelf on the east bank, the road down to the bridge, and the west bank's landing.
  pads: [
    { x: 152, z: 4, radius: 24, height: 3, blend: 20 },
    // The two landings stop short of the stream, so its bed runs on under the bridge.
    { x: 133, z: 0, radius: 4, height: 3, blend: 5 },
    { x: 111, z: 0, radius: 4, height: 3, blend: 5 },
  ],
  stream: { x: 122, wander: 9, wavelength: 70, width: 3.2, depth: 2.4 },
};
