// The world's ambience: looping beds that follow where the listener stands (the sea, the harbour, a town, woods, wind)
// and now and then a sound placed near it (a gull, a dog, a creak, a clank, a bird). All of it is made here in code from
// seeded noise, filters and tones when first needed: nothing is served.
import { SEA } from "../sim/island.ts";
import type { Box } from "../sim/types.ts";
import { random } from "../core/random.ts";
import type { V3 } from "./steps.ts";

export const BEDS = ["sea", "harbour", "town", "woods", "wind"] as const;
type Bed = (typeof BEDS)[number];
type BedMix = Record<Bed, number>;

/** What the beds read of the map: the ground's height, the dock's pad, and within NEAR of a place the ground buildings
 *  stand on, square metres, and how many trees, each counted once. */
export interface Places {
  ground(x: number, z: number): number;
  dock: readonly [minX: number, maxX: number, minZ: number, maxZ: number];
  built(x: number, z: number): number;
  trees(x: number, z: number): number;
}

/** How far buildings and trees are counted, and how far inland the sea and the harbour carry. */
const NEAR = 40,
  SEA_REACH = 140,
  HARBOUR_REACH = 80;
/** The built ground (m²) and trees within NEAR that make a full town and full woods. In the play world the town's
 *  middle has some 540 m² built; one land place in ten with trees has 22 or more, the thickest woods about 90. */
const BUILT_FULL = 300,
  TREES_FULL = 30;
const RINGS = [6, 15, 30, 50, 80, 110, 140],
  BEARINGS = 12;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Metres to the nearest ground under the sea: 0 over the water, SEA_REACH when there is none within it. */
export function shoreDistance(ground: (x: number, z: number) => number, x: number, z: number, sea = SEA): number {
  if (ground(x, z) < sea) return 0;
  let inside = 0;
  for (const r of RINGS) {
    for (let k = 0; k < BEARINGS; k++) {
      const a = (k / BEARINGS) * 2 * Math.PI;
      if (ground(x + r * Math.cos(a), z + r * Math.sin(a)) < sea) return (inside + r) / 2;
    }
    inside = r;
  }
  return SEA_REACH;
}

/** Each bed's weight, 0..1, for a listener at `at`: the sea grows as the shore nears, the harbour round the dock, a town
 *  with the buildings about, woods with the trees, and wind with height and open ground. */
export function bedMix([x, y, z]: readonly number[], p: Places): BedMix {
  const sea = clamp01(1 - shoreDistance(p.ground, x, z) / SEA_REACH) ** 2;
  const [x0, x1, z0, z1] = p.dock;
  const harbour = clamp01(1 - Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(z0 - z, 0, z - z1)) / HARBOUR_REACH);
  const town = clamp01(p.built(x, z) / BUILT_FULL) * (1 - harbour);
  const woods = clamp01(p.trees(x, z) / TREES_FULL) * (1 - town);
  const open = 1 - Math.max(town, woods * 0.7),
    high = clamp01((y - SEA) / 60);
  return { sea, harbour, town, woods, wind: clamp01((0.25 + 0.75 * high) * (0.35 + 0.65 * open)) };
}

/** Counts of points within NEAR of a place, from cells of NEAR metres. */
export function counter(points: readonly (readonly [number, number])[]): (x: number, z: number) => number {
  const cells = new Map<string, [number, number][]>();
  for (const [x, z] of points) {
    const key = `${Math.floor(x / NEAR)},${Math.floor(z / NEAR)}`;
    (cells.get(key) ?? cells.set(key, []).get(key)!).push([x, z]);
  }
  return (x, z) => {
    const i = Math.floor(x / NEAR),
      j = Math.floor(z / NEAR);
    let n = 0;
    for (let a = i - 1; a <= i + 1; a++)
      for (let b = j - 1; b <= j + 1; b++)
        for (const [px, pz] of cells.get(`${a},${b}`) ?? []) if (Math.hypot(px - x, pz - z) <= NEAR) n++;
    return n;
  };
}

const BUILDING = new Set(["brick", "plaster", "concrete", "sheet_metal", "plate_metal", "glass", "wood"]);
/** Cell size, metres, on which buildings' ground is counted; and how far round the dock's pad its own boxes reach (cranes,
 *  containers, the pier), which are the harbour's and not a town's. */
const CELL = 2,
  DOCK_OWN = 30;
const overlaps = (a: Box, b: Box) =>
  a.min[0] <= b.max[0] && b.min[0] <= a.max[0] && a.min[2] <= b.max[2] && b.min[2] <= a.max[2];

/** Each tree once, at its lowest box: a tree is many sheer boxes (an oak up to 17) that overlap in plan, so each
 *  overlapping group counts as one. */
function treesOf(boxes: readonly Box[], sheer: readonly number[]): [number, number][] {
  const up = sheer.map((_, k) => k),
    find = (k: number): number => {
      while (up[k] !== k) k = up[k] = up[up[k]];
      return k;
    };
  const cells = new Map<string, number[]>();
  sheer.forEach((i, k) => {
    const b = boxes[i];
    for (let a = Math.floor(b.min[0] / 4); a <= Math.floor(b.max[0] / 4); a++)
      for (let c = Math.floor(b.min[2] / 4); c <= Math.floor(b.max[2] / 4); c++) {
        const key = `${a},${c}`,
          list = cells.get(key) ?? cells.set(key, []).get(key)!;
        for (const o of list) if (overlaps(b, boxes[sheer[o]])) up[find(o)] = find(k);
        list.push(k);
      }
  });
  const lowest = new Map<number, Box>();
  sheer.forEach((i, k) => {
    const r = find(k),
      l = lowest.get(r);
    if (!l || boxes[i].min[1] < l.min[1]) lowest.set(r, boxes[i]);
  });
  return [...lowest.values()].map((b) => [(b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2]);
}

/** The places of a play world: its trees counted one each (treesOf), its buildings by the ground in square metres that
 *  their made boxes 2.5 m tall or more stand on, leaving out the dock's own. */
export function placesOf(
  world: { ground: (x: number, z: number) => number; boxes: readonly Box[]; sheer?: readonly number[] },
  dock: Places["dock"],
): Places {
  const sheer = new Set(world.sheer ?? []),
    [x0, x1, z0, z1] = dock,
    cells = new Set<string>(),
    covered: [number, number][] = [];
  world.boxes.forEach((b, i) => {
    const cx = (b.min[0] + b.max[0]) / 2,
      cz = (b.min[2] + b.max[2]) / 2;
    if (sheer.has(i) || !BUILDING.has(b.mat ?? "") || b.max[1] - b.min[1] < 2.5) return;
    if (cx > x0 - DOCK_OWN && cx < x1 + DOCK_OWN && cz > z0 - DOCK_OWN && cz < z1 + DOCK_OWN) return;
    for (let a = Math.floor(b.min[0] / CELL); a * CELL < b.max[0]; a++)
      for (let c = Math.floor(b.min[2] / CELL); c * CELL < b.max[2]; c++) {
        const key = `${a},${c}`;
        if (!cells.has(key)) {
          cells.add(key);
          covered.push([(a + 0.5) * CELL, (c + 0.5) * CELL]);
        }
      }
  });
  const area = counter(covered);
  return {
    ground: world.ground,
    dock,
    built: (x, z) => area(x, z) * CELL * CELL,
    trees: counter(treesOf(world.boxes, [...sheer])),
  };
}

export const SPOTS = ["gull", "creak", "dog", "clank", "bird"] as const;
type SpotKind = (typeof SPOTS)[number];
const LIKES: Record<SpotKind, (m: BedMix) => number> = {
  gull: (m) => Math.max(m.sea, m.harbour),
  creak: (m) => m.harbour * 0.6,
  dog: (m) => m.town * 0.7,
  clank: (m) => Math.max(m.town * 0.4, m.harbour * 0.5),
  bird: (m) => m.woods,
};
/** Below this much liking for any spot sound, none plays: out on open ground, or at sea far from the shore's birds. */
const SPOT_FLOOR = 0.2;
/** The spot sound a roll in 0..1 picks where the beds are `m`, each as likely as the place suits it; null when none does. */
export function pickSpot(m: BedMix, roll: number): SpotKind | null {
  const w = SPOTS.map((k) => LIKES[k](m)),
    sum = w.reduce((a, b) => a + b, 0);
  if (sum < SPOT_FLOOR) return null;
  let left = roll * sum;
  for (let i = 0; i < SPOTS.length; i++) if ((left -= w[i]) < 0) return SPOTS[i];
  return SPOTS[SPOTS.length - 1];
}

/** The least gap between spot sounds, and the most added to it: one every 27 s on average; and each kind's takes. */
export const SPOT_GAP = 14,
  SPOT_SPREAD = 26,
  SPOT_TAKES = 3;
interface Spot {
  at: number;
  roll: number;
  bearing: number;
  metres: number;
  take: number;
}
/** When spot sounds fall, and their rolls: the same seed gives the same spots at the same times however often it is asked. */
export class SpotClock {
  private readonly r: () => number;
  private next: number;
  constructor(seed: number, start = 0) {
    this.r = random(seed);
    this.next = start + this.gap();
  }
  private gap() {
    return SPOT_GAP + this.r() * SPOT_SPREAD;
  }
  due(now: number): Spot[] {
    const out: Spot[] = [];
    while (this.next <= now) {
      out.push({
        at: this.next,
        roll: this.r(),
        bearing: this.r() * 2 * Math.PI,
        metres: 35 + this.r() * 55,
        take: Math.floor(this.r() * SPOT_TAKES),
      });
      this.next += this.gap();
    }
    return out;
  }
}

/** The beds' cut-off and level in the open and with the ears under the sea. */
export const OPEN_AIR = { cutoff: 18000, level: 1 },
  UNDER_WATER = { cutoff: 320, level: 0.45 };
/** Each bed's gain at full weight and each spot's before distance, on a sound normalised to RMS_TARGET: set so the beds
 *  summed where they are loudest sit just inside 6 dB under the loudest 50 ms of a walking foe's step at 10 m and the
 *  player's own crouch step, and a spot at its nearest just inside 3 dB under a jogging foe's step halfway to its
 *  reach. */
export const BED_LEVEL: BedMix = { sea: 0.000665, harbour: 0.000639, town: 0.000825, woods: 0.000639, wind: 0.000931 };
export const SPOT_LEVEL: Record<SpotKind, number> = {
  gull: 0.00854,
  creak: 0.0125,
  dog: 0.00829,
  clank: 0.00682,
  bird: 0.0102,
};
/** How far a heard shot dips the beds (at a level of 1), and how fast they come back, seconds. */
export const DUCK_DEPTH = 0.7,
  DUCK_BACK = 0.8;

// --- Making the sounds ---------------------------------------------------------------------------------------------

export const RATE = 24000,
  LOOP = 10,
  SEAM = 1,
  RMS_TARGET = 0.1;
type Pass = "lowpass" | "highpass" | "bandpass";
function coeffs(kind: Pass, f: number, q: number, rate: number): number[] {
  const w = (2 * Math.PI * Math.min(f, rate * 0.45)) / rate,
    cw = Math.cos(w),
    a = Math.sin(w) / (2 * q),
    a0 = 1 + a;
  const b =
    kind === "lowpass"
      ? [(1 - cw) / 2, 1 - cw, (1 - cw) / 2]
      : kind === "highpass"
        ? [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2]
        : [a, 0, -a];
  return [b[0] / a0, b[1] / a0, b[2] / a0, (-2 * cw) / a0, (1 - a) / a0];
}
/** Filters `x` in place; a cut-off given as a function of the time in seconds is re-read every 64 samples. */
function pass(x: Float32Array, kind: Pass, f: number | ((t: number) => number), q: number, rate: number): Float32Array {
  let c = coeffs(kind, typeof f === "number" ? f : f(0), q, rate),
    x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < x.length; i++) {
    if (typeof f !== "number" && i % 64 === 0) c = coeffs(kind, f(i / rate), q, rate);
    const y = c[0] * x[i] + c[1] * x1 + c[2] * x2 - c[3] * y1 - c[4] * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
  return x;
}
const noiseOf = (n: number, r: () => number) => {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = r() * 2 - 1;
  return x;
};
/** A slow envelope of the time in seconds, worked out every 64 samples and held between. */
const held = (n: number, rate: number, f: (t: number) => number) => {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i += 64) x.fill(f(i / rate), i, i + 64);
  return x;
};
/** Seconds since `e` on a loop of `l` seconds. */
const since = (t: number, e: number, l: number) => (((t - e) % l) + l) % l;
const hit = (d: number, rise: number, fall: number) => (d < rise ? d / rise : Math.exp(-(d - rise) / fall));
/** A struck thing: partials [Hz, decay s, loudness]. */
function struck(rate: number, parts: readonly (readonly [number, number, number])[], seconds: number): Float32Array {
  const x = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < x.length; i++) {
    const t = i / rate;
    for (const [f, d, a] of parts)
      x[i] += a * Math.sin(2 * Math.PI * f * t) * Math.exp(-t / d) * Math.min(1, t / 0.002);
  }
  return x;
}
/** A pitch sweep with harmonics: f(t) Hz over `seconds`, a smooth rise and fall in loudness. */
function call(
  rate: number,
  seconds: number,
  f: (u: number) => number,
  harmonics: readonly number[],
  rough = 0,
): Float32Array {
  const x = new Float32Array(Math.round(seconds * rate));
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const u = i / x.length,
      t = i / rate;
    ph += (2 * Math.PI * f(u)) / rate;
    let s = 0;
    harmonics.forEach((a, k) => {
      s += a * Math.sin((k + 1) * ph);
    });
    x[i] = s * Math.sin(Math.PI * Math.min(1, u * 4, (1 - u) * 2.5)) * (1 + rough * Math.sin(2 * Math.PI * 55 * t));
  }
  return x;
}
const creak = (rate: number, r: () => number) => {
  const x = new Float32Array(Math.round((0.7 + r() * 0.5) * rate)),
    from = 18 + r() * 10,
    to = 45 + r() * 25;
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const u = i / x.length;
    ph += (from + (to - from) * u) / rate;
    if (ph >= 1) {
      ph -= 1;
      x[i] = 1;
    }
  }
  const y = pass(Float32Array.from(x), "bandpass", 640 + r() * 200, 5, rate),
    z = pass(x, "bandpass", 1500, 6, rate);
  return y.map((v, i) => (v + 0.5 * z[i]) * Math.sin(Math.PI * (i / y.length)));
};
const CLANK = [
  [380, 0.9, 1],
  [1020, 0.5, 0.6],
  [1870, 0.35, 0.4],
  [2760, 0.25, 0.25],
] as const;

/** One bed's loop: noise layers under periodic envelopes (so the loop's seam is a crossfade of like with like), then
 *  its tones laid on the finished loop round the seam. Events come from `ev`, the same for both channels. */
const BED_MAKE: Record<
  Bed,
  {
    layers(t: Float32Array, n: () => Float32Array, ev: () => number, rate: number): void;
    tones?(add: (at: number, x: Float32Array, gain: number) => void, ev: () => number, rate: number): void;
  }
> = {
  wind: {
    layers(x, n, ev, rate) {
      const p1 = ev() * 6.3,
        p2 = ev() * 6.3,
        gust = (t: number) =>
          0.6 + 0.25 * Math.sin((2 * Math.PI * 2 * t) / LOOP + p1) + 0.15 * Math.sin((2 * Math.PI * 5 * t) / LOOP + p2);
      const low = pass(n(), "lowpass", (t) => 220 + 480 * gust(t), 0.7, rate),
        whistle = pass(n(), "bandpass", (t) => 480 + 420 * gust(t), 7, rate);
      const g = held(x.length, rate, (t) => gust(t) ** 1.5);
      for (let i = 0; i < x.length; i++) x[i] = (low[i] + 0.35 * whistle[i]) * g[i];
    },
  },
  sea: {
    layers(x, n, ev, rate) {
      const e0 = ev() * LOOP,
        waves = [e0, e0 + LOOP / 2 + (ev() - 0.5) * 1.5];
      const body = pass(n(), "lowpass", 420, 0.7, rate),
        crash = pass(n(), "bandpass", 1100, 0.5, rate),
        fizz = pass(n(), "highpass", 2600, 0.7, rate);
      const each = (shape: (d: number, s: number) => number) =>
        held(x.length, rate, (t) =>
          waves.reduce((a, e) => a + shape(since(t, e, LOOP), since(t, e + LOOP / 2, LOOP) - LOOP / 2), 0),
        );
      const swell = each((_, s) => 0.65 * Math.exp(-(s * s) / 2.9)),
        c = each((d) => hit(d, 0.18, 0.9)),
        f = each((d) => hit(d, 0.45, 1.8));
      for (let i = 0; i < x.length; i++)
        x[i] = body[i] * (0.35 + swell[i]) + 0.8 * crash[i] * c[i] + 0.35 * fizz[i] * f[i];
    },
  },
  woods: {
    layers(x, n, ev, rate) {
      const p = ev() * 6.3,
        rustle = pass(n(), "bandpass", 3200, 0.5, rate),
        air = pass(n(), "lowpass", 300, 0.7, rate);
      const g = held(x.length, rate, (t) => 0.55 + 0.45 * Math.sin((2 * Math.PI * 3 * t) / LOOP + p));
      for (let i = 0; i < x.length; i++) x[i] = 0.6 * rustle[i] * g[i] + 0.5 * air[i];
    },
    tones(add, ev, rate) {
      for (let k = 0; k < 5; k++) {
        let at = ev() * LOOP;
        const base = 2600 + ev() * 2800,
          notes = 2 + Math.floor(ev() * 4),
          gain = 0.6 + ev() * 0.6;
        for (let j = 0; j < notes; j++) {
          const dur = 0.05 + ev() * 0.08,
            sweep = 0.7 + ev() * 0.8;
          add(
            at,
            call(rate, dur, (u) => base * (1 + (sweep - 1) * u), [1, 0.15]),
            gain,
          );
          at += dur + 0.06 + ev() * 0.06;
        }
      }
    },
  },
  town: {
    layers(x, n, _ev, rate) {
      const rumble = pass(n(), "lowpass", 140, 0.7, rate),
        murmur = pass(n(), "bandpass", 520, 1.2, rate),
        am = pass(n(), "lowpass", 3, 0.7, rate);
      for (let i = 0; i < x.length; i++) x[i] = rumble[i] + 0.4 * murmur[i] * clamp01(0.4 + 25 * am[i]);
    },
    tones(add, ev, rate) {
      for (let k = 0; k < 3; k++) {
        const at = ev() * LOOP,
          f = 90 + ev() * 60,
          thud = struck(
            rate,
            [
              [f, 0.25, 1],
              [f * 2.4, 0.15, 0.5],
              [f * 3.9, 0.1, 0.3],
            ],
            1,
          );
        add(at, thud, 0.8);
        add(at + 0.3, thud, 0.3);
      }
    },
  },
  harbour: {
    layers(x, n, ev, rate) {
      const laps = Array.from({ length: 6 }, (_, k) => (k * LOOP) / 6 + ev() * 0.5);
      const lap = pass(n(), "bandpass", 450, 0.9, rate),
        mass = pass(n(), "lowpass", 200, 0.7, rate);
      const s = held(x.length, rate, (t) => laps.reduce((a, e) => a + hit(since(t, e, LOOP), 0.12, 0.45), 0.15));
      for (let i = 0; i < x.length; i++) x[i] = lap[i] * s[i] + 0.5 * mass[i];
    },
    tones(add, ev, rate) {
      add(ev() * LOOP, struck(rate, CLANK, 1.5), 0.35);
      add(ev() * LOOP, creak(rate, ev), 0.5);
    },
  },
};

function rms(chans: readonly Float32Array[]): number {
  let s = 0,
    n = 0;
  for (const c of chans)
    for (const v of c) {
      s += v * v;
      n++;
    }
  return Math.sqrt(s / n);
}

/** One bed's two channels, LOOP seconds at `rate` that loop without a seam, at RMS_TARGET. */
export function bedSamples(bed: Bed, seed: number, rate = RATE): [Float32Array, Float32Array] {
  const n = LOOP * rate,
    m = SEAM * rate,
    make = BED_MAKE[bed];
  const chans = [0, 1].map((ch) => {
    const r = random(seed * 2 + ch + 1),
      x = new Float32Array(n + m);
    make.layers(x, () => noiseOf(n + m, r), random(seed), rate);
    const out = x.slice(0, n);
    for (let i = 0; i < m; i++) {
      const g = ((i / m) * Math.PI) / 2;
      out[i] = x[i] * Math.sin(g) + x[n + i] * Math.cos(g);
    }
    return out;
  }) as [Float32Array, Float32Array];
  // Tones fall the same in both channels, each a little to one side, and wrap round the seam.
  const ev = random(seed + 7919),
    side = random(seed + 104729);
  make.tones?.(
    (at, x, gain) => {
      const lean = side(),
        start = Math.round(at * rate);
      chans.forEach((c, ch) => {
        const g = gain * (ch ? Math.sqrt(lean) : Math.sqrt(1 - lean));
        for (let i = 0; i < x.length; i++) c[(start + i) % n] += g * x[i];
      });
    },
    ev,
    rate,
  );
  const k = RMS_TARGET / rms(chans);
  for (const c of chans) for (let i = 0; i < n; i++) c[i] *= k;
  return chans;
}

/** One spot sound, mono, at RMS_TARGET over its sounding part; `take` picks one of a few. */
export function spotSamples(kind: SpotKind, take: number, rate = RATE): Float32Array {
  const r = random(SPOTS.indexOf(kind) * 31 + take + 1),
    parts: Float32Array[] = [];
  const gap = (s: number) => parts.push(new Float32Array(Math.round(s * rate)));
  if (kind === "gull") {
    const f0 = 1050 + r() * 350;
    for (let k = 0, calls = 2 + Math.floor(r() * 3); k < calls; k++) {
      parts.push(
        call(
          rate,
          0.26 + r() * 0.18,
          (u) => f0 * (0.85 + 0.45 * Math.sin(Math.PI * Math.min(1, u * 1.4))),
          [1, 0.6, 0.35, 0.2],
          0.3,
        ),
      );
      gap(0.1 + r() * 0.15);
    }
  } else if (kind === "bird") {
    const base = 2800 + r() * 2400;
    for (let k = 0, notes = 6 + Math.floor(r() * 5); k < notes; k++) {
      const s = 0.6 + r() * 0.9,
        d = 0.04 + r() * 0.07;
      parts.push(call(rate, d, (u) => base * (1 + (s - 1) * u), [1, 0.2]));
      gap(0.03 + r() * 0.05);
    }
  } else if (kind === "dog") {
    for (let k = 0, barks = 2 + Math.floor(r() * 2); k < barks; k++) {
      const len = Math.round(0.16 * rate),
        f = 340 + r() * 60,
        raw = new Float32Array(len);
      let ph = 0;
      for (let i = 0; i < len; i++) {
        const t = i / rate;
        ph = (ph + (f * (1 - 0.35 * (i / len))) / rate) % 1;
        raw[i] = (2 * ph - 1 + 0.3 * (r() * 2 - 1)) * hit(t, 0.008, 0.05);
      }
      const a = pass(Float32Array.from(raw), "bandpass", 900, 2, rate),
        b = pass(raw, "bandpass", 1800, 3, rate);
      parts.push(
        pass(
          a.map((v, i) => v + 0.6 * b[i]),
          "lowpass",
          2200,
          0.7,
          rate,
        ),
      );
      gap(0.22 + r() * 0.2);
    }
  } else if (kind === "creak") parts.push(creak(rate, r));
  else
    parts.push(
      struck(
        rate,
        CLANK.map(([f, d, a]) => [f * (0.85 + r() * 0.3), d, a] as const),
        1.6,
      ),
    );
  const x = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) {
    x.set(p, at);
    at += p.length;
  }
  let s = 0,
    loud = 0;
  for (const v of x)
    if (Math.abs(v) > 1e-4) {
      s += v * v;
      loud++;
    }
  const k = RMS_TARGET / Math.sqrt(s / Math.max(1, loud));
  return x.map((v) => v * k);
}

// --- Playing them --------------------------------------------------------------------------------------------------

/** How often the beds' weights are worked out again, seconds, and how slowly they cross-fade to them. */
const EVERY = 0.25,
  FADE = 1.2;
/** How long a shot holds the beds down before they come back, seconds. */
const DUCK_HOLD = 0.3;

/** A sound to make: a bed's loop or one take of a spot sound. */
export type Job = { bed: Bed; seed: number } | { spot: SpotKind; take: number };
/** A job's channels: a bed's two, a spot's one. */
export const making = (j: Job): Float32Array[] =>
  "bed" in j ? bedSamples(j.bed, j.seed) : [spotSamples(j.spot, j.take)];

type Make = (job: Job) => Promise<Float32Array[]>;
let worker: Worker | null = null,
  asked = 0;
const waiting = new Map<number, { done: (x: Float32Array[]) => void; fail: (e: unknown) => void }>();
/** A page error, every job waiting failed, and the worker dropped so the next job starts another. */
function broken(why: unknown): void {
  console.error(`[holdfast] ambience worker failed: ${why}`);
  for (const w of waiting.values()) w.fail(why);
  waiting.clear();
  worker?.terminate();
  worker = null;
}
/** Makes sounds in a worker (ambienceWorker.ts): a bed takes 30 to 60 ms, a spot 2 to 12, too long for a frame. Any
 *  failure, a throw starting the worker too, ends as a rejected promise and never reaches the frame. */
const inWorker: Make = (job) =>
  new Promise((done, fail) => {
    try {
      if (!worker) {
        worker = new Worker(new URL("./ambienceWorker.ts", import.meta.url), { type: "module" });
        worker.onmessage = (e: MessageEvent<{ id: number; chans: Float32Array[] }>) => {
          waiting.get(e.data.id)?.done(e.data.chans);
          waiting.delete(e.data.id);
        };
        worker.onerror = (e) => {
          e.preventDefault();
          broken(e.message || "error");
        };
        worker.onmessageerror = () => broken("a made sound could not be read");
      }
      const id = ++asked;
      waiting.set(id, { done, fail });
      worker.postMessage({ id, ...job });
    } catch (e) {
      fail(e);
      broken(e);
    }
  });
/** A job that failed was reported by `broken`; what waited on it stays silent. */
const quiet = () => {};

/** The ambience as it plays: open() once sound can start, update() each frame with the ears' place, duck() on a shot. */
export class Ambience {
  private ctx: BaseAudioContext | null = null;
  private beds = new Map<Bed, GainNode>();
  /** Each spot kind's takes once made, asked for when a place first suits the kind; until then none of it plays. */
  private spots = new Map<SpotKind, AudioBuffer[]>();
  private readonly asked = new Set<SpotKind>();
  private muffle: BiquadFilterNode | null = null;
  private under: GainNode | null = null;
  private dip: GainNode | null = null;
  private wet: boolean | null = null;
  /** The dip in force: its level and when it lets go. */
  private dipTo = 1;
  private dipEnd = -Infinity;
  private last = -Infinity;
  private readonly clock: SpotClock;
  /** The beds' weights where the ears were last. */
  mix: BedMix = { sea: 0, harbour: 0, town: 0, woods: 0, wind: 0 };

  constructor(
    private readonly seed = 1,
    private readonly make: Make = inWorker,
  ) {
    this.clock = new SpotClock(seed);
  }

  open(ctx: BaseAudioContext, out: AudioNode): void {
    this.ctx = ctx;
    this.muffle = ctx.createBiquadFilter();
    this.muffle.type = "lowpass";
    this.muffle.Q.value = 0.7;
    this.muffle.frequency.value = OPEN_AIR.cutoff;
    this.under = ctx.createGain();
    this.dip = ctx.createGain();
    this.muffle.connect(this.under).connect(this.dip).connect(out);
  }

  /** Where the ears are, and whether under the sea: the beds' weights at most every EVERY seconds, and the spots due. */
  update(ear: V3, underWater: boolean, places: Places | null): void {
    const c = this.ctx;
    if (!c || !places) return;
    const now = c.currentTime;
    if (underWater !== this.wet) {
      this.wet = underWater;
      const air = underWater ? UNDER_WATER : OPEN_AIR;
      this.muffle!.frequency.setTargetAtTime(air.cutoff, now, 0.08);
      this.under!.gain.setTargetAtTime(air.level, now, 0.08);
    }
    if (now - this.last < EVERY) return;
    this.last = now;
    this.mix = bedMix(ear, places);
    for (const bed of BEDS) {
      const w = this.mix[bed],
        g = this.beds.get(bed) ?? (w > 0.01 ? this.start(c, bed) : null);
      g?.gain.setTargetAtTime(BED_LEVEL[bed] * w, now, FADE);
    }
    for (const k of SPOTS) if (!this.asked.has(k) && LIKES[k](this.mix) > 0) this.prepare(c, k);
    for (const s of this.clock.due(now)) {
      const kind = now - s.at < 1 && !underWater ? pickSpot(this.mix, s.roll) : null,
        buffer = kind ? this.spots.get(kind)?.[s.take] : undefined;
      if (kind && buffer) this.spot(c, buffer, kind, s, ear);
    }
  }

  /** A shot heard at `at` with loudness `level` (1 beside it): the beds dip under it and come back. The deepest dip in
   *  force holds: a later shot only deepens it or holds it longer. */
  duck(at: number, level: number): void {
    const g = this.dip?.gain;
    if (!g) return;
    const live = at <= this.dipEnd,
      to = Math.min(1 - DUCK_DEPTH * Math.min(1, level), live ? this.dipTo : 1),
      end = Math.max(at + DUCK_HOLD, live ? this.dipEnd : -Infinity);
    if (live && to === this.dipTo && end === this.dipEnd) return;
    [this.dipTo, this.dipEnd] = [to, end];
    g.cancelScheduledValues(at);
    g.setTargetAtTime(to, at, 0.02);
    g.setTargetAtTime(1, end, DUCK_BACK);
  }

  /** The death cam's replay begins or ends (Sfx.hush): dips for shots that will now never play are let go. */
  hush(): void {
    const g = this.dip?.gain,
      c = this.ctx;
    if (!g || !c) return;
    g.cancelScheduledValues(c.currentTime);
    g.setTargetAtTime(1, c.currentTime, DUCK_BACK);
    [this.dipTo, this.dipEnd] = [1, -Infinity];
  }

  /** A bed's gain at once, its sound joining when made. */
  private start(c: BaseAudioContext, bed: Bed): GainNode {
    const g = c.createGain();
    g.gain.value = 0;
    g.connect(this.muffle!);
    this.beds.set(bed, g);
    void this.make({ bed, seed: this.seed + BEDS.indexOf(bed) * 101 }).then(([l, r]) => {
      const b = c.createBuffer(2, l.length, RATE),
        src = c.createBufferSource();
      b.getChannelData(0).set(l);
      b.getChannelData(1).set(r);
      src.buffer = b;
      src.loop = true;
      src.connect(g);
      src.start(c.currentTime, (BEDS.indexOf(bed) * LOOP) / BEDS.length);
    }, quiet);
    return g;
  }

  private prepare(c: BaseAudioContext, kind: SpotKind): void {
    this.asked.add(kind);
    void Promise.all(Array.from({ length: SPOT_TAKES }, (_, take) => this.make({ spot: kind, take }))).then((made) => {
      this.spots.set(
        kind,
        made.map(([x]) => {
          const b = c.createBuffer(1, x.length, RATE);
          b.getChannelData(0).set(x);
          return b;
        }),
      );
    }, quiet);
  }

  private spot(c: BaseAudioContext, buffer: AudioBuffer, kind: SpotKind, s: Spot, [x, y, z]: V3): void {
    const src = c.createBufferSource(),
      g = c.createGain(),
      p = c.createPanner();
    src.buffer = buffer;
    // The equal-power panner gives one channel cos 45° in each ear ahead: √2 lifts it back, as Sfx.panner does.
    g.gain.value = Math.SQRT2 * SPOT_LEVEL[kind] * Math.min(1, 20 / s.metres);
    p.panningModel = "equalpower";
    p.rolloffFactor = 0;
    const rise = kind === "gull" || kind === "bird" ? 8 : 0;
    [p.positionX.value, p.positionY.value, p.positionZ.value] = [
      x + Math.sin(s.bearing) * s.metres,
      y + rise,
      z + Math.cos(s.bearing) * s.metres,
    ];
    src.connect(g).connect(p).connect(this.muffle!);
    src.start(c.currentTime);
  }
}
