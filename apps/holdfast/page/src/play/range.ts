// Everything a shot shows and sounds like: bullets in flight, flash, spent case, holes, sparks, dust, splash, blood and
// the hit marker.
import * as THREE from "three/webgpu";
import type { Box, Capsule, World } from "../sim/types.ts";
import { TICK } from "../sim/numbers.ts";
import { CLASSES, type WeaponDef } from "../sim/weapons.ts";
import { BULLET_AGE, BULLET_LEN, BULLET_LIFE, live, loadWorld } from "../../rules/js/host.ts";
import { MATERIALS, type Material } from "../sim/material.ts";
import { MeshBVH } from "three-mesh-bvh";
import { terrainSlope } from "../sim/terrain.ts";
import { SEA } from "../sim/island.ts";
import { streamWater } from "../world/surface.ts";

/** What a bullet leaves no hole in. */
export const UNMARKED: number[] = [
  MATERIALS.indexOf("glass"),
  MATERIALS.indexOf("foliage"),
  MATERIALS.indexOf("fabric"),
];
/** How a hole looks by what it is in, a row of the hole atlas: 0 concrete (stone, plaster), 1 wood, 2 metal, 3 dirt
 *  (earth), 4 brick, 5 asphalt (a drawn road on stone, ontoDrawn's), 6 lead splashed on plate, which nothing here takes,
 *  7 a dent, which half the marks in metal are, 8 a gouge, a glancing round's in metal. */
export const HOLE_LOOK = MATERIALS.map((m) =>
  m === "wood" ? 1 : m === "sheet_metal" || m === "plate_metal" ? 2 : m === "earth" ? 3 : m === "brick" ? 4 : 0,
);
export const DENT = 7,
  GOUGE = 8;
export const HOLE_ROWS = 9;
/** A mark shows where its opacity is HOLE_SEEN or more; HOLE_REACH[look][variant] is how far its cut-out reaches from
 *  its middle there, of the quad's width, as measured on the atlas. */
const HOLE_SEEN = 0.02,
  HOLE_REACH = [
    [0.47, 0.52, 0.36, 0.35],
    [0.47, 0.35, 0.31, 0.37],
    [0.43, 0.43, 0.41, 0.43],
    [0.2, 0.18, 0.22, 0.21],
    [0.33, 0.3, 0.3, 0.32],
    [0.26, 0.25, 0.25, 0.31],
    [0.26, 0.21, 0.23, 0.28],
    [0.42, 0.42, 0.42, 0.41],
    [0.55, 0.48, 0.51, 0.52],
  ];
/** The same for metal's marks where they are half drawn or more: their body, without the haze round it. */
const BODY_REACH: Record<number, number[]> = {
  2: [0.3, 0.29, 0.32, 0.32],
  7: [0.34, 0.32, 0.35, 0.32],
  8: [0.42, 0.45, 0.41, 0.48],
};
/** Marks of one look closer than this, m, are told apart (markOf); turns closer than MARK_TURN, rad, count as the same. */
const NEAR_MARK = 0.12,
  MARK_TURN = 0.6;
const apart = (a: number, b: number) => {
  const d = Math.abs(a - b) % (Math.PI * 2);
  return Math.min(d, Math.PI * 2 - d);
};
const sameMark = (
  near: readonly { variant: number; turn: number }[],
  variant: number,
  turn: number,
  turnToo: boolean,
) => {
  for (const m of near) if (m.variant === variant && (!turnToo || apart(m.turn, turn) < MARK_TURN)) return true;
  return false;
};
/** A hole's seed, variant (0 to 3) and turn (rad), from its place and then stepped off the variants and turns of the
 *  marks of its look `near` it, so a burst into a hand's width of wall leaves no two marks alike. Written into `out`.
 *  A `glancing` mark lies along its path, so its turn is 0 or a half turn. */
export const markOf = (
  at: THREE.Vector3,
  near: readonly { variant: number; turn: number }[],
  out: { seed: number; variant: number; turn: number },
  glancing = false,
) => {
  const h = Math.sin(at.x * 12.9898 + at.y * 78.233 + at.z * 37.719) * 43758.5453,
    seed = h - Math.floor(h),
    v = seed * 7.31;
  let variant = Math.floor((v - Math.floor(v)) * 4),
    turn = glancing ? (seed < 0.5 ? 0 : Math.PI) : seed * Math.PI * 2;
  for (let k = 0; k < 4 && sameMark(near, variant, turn, false); k++) variant = (variant + 1) % 4;
  // Every variant taken: the golden angle on until no mark of this variant is turned within MARK_TURN of it; a glancing
  // one, each variant both ways in turn.
  for (let k = 0; k < 8 && sameMark(near, variant, turn, true); k++) {
    turn = (turn + (glancing ? Math.PI : 2.4)) % (Math.PI * 2);
    if (glancing && k % 2) variant = (variant + 1) % 4;
  }
  out.seed = seed;
  out.variant = variant;
  out.turn = turn;
  return out;
};
import type { SimExports } from "../../rules/js/sim-wasm.ts";
import type { Sfx } from "../audio/sfx.ts";
import type { Confirm } from "../audio/cues.ts";
import {
  abs,
  atan,
  Break,
  cameraPosition,
  cameraProjectionMatrixInverse,
  clamp,
  cos,
  dFdx,
  dFdy,
  exp,
  float,
  floor,
  Fn,
  fract,
  getViewPosition,
  If,
  instancedBufferAttribute,
  int,
  length,
  Loop,
  max,
  min,
  mix,
  mod,
  normalize,
  normalMap,
  positionLocal,
  positionView,
  positionWorld,
  pow,
  screenUV,
  select,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { drawOver, FLASH, FLASH_RANGE, FLASH_S, strikeDepth } from "../render/engine.ts";
import type { N } from "../render/noise.ts";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { STREAK_NEAR } from "./streak.ts";
import { isTree, placeAt, type Kind } from "./scatter.ts";
import { CROSS_PARTS } from "./crosshair.ts";
import { hue } from "./palette.ts";
import { blotMap } from "./bloodBlot.ts";
import { CASE_LONG, CASE_WIDE, spentCase, type CasePort } from "./spentCase.ts";
import { STEP, unit } from "../core/random.ts";
import { FLAGS } from "../net/protocol.ts";

// Bullet slots in this wasm instance, used in turn. Only live bullets are stepped, so a slot costs memory alone.
const SLOTS = 2048;

/** The squared distance between the segments a to b and p to q. */
function apart2(a: readonly number[], b: readonly number[], p: readonly number[], q: readonly number[]): number {
  const d1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
    d2 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]],
    r = [a[0] - p[0], a[1] - p[1], a[2] - p[2]];
  const dot = (u: number[], v: number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const A = dot(d1, d1),
    E = dot(d2, d2),
    F = dot(d2, r),
    C = dot(d1, r),
    B = dot(d1, d2),
    den = A * E - B * B;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  let s = den > 1e-12 ? clamp((B * F - C * E) / den) : 0;
  const t = clamp(E > 1e-12 ? (B * s + F) / E : 0);
  s = clamp(A > 1e-12 ? (B * t - C) / A : 0);
  const g = [0, 1, 2].map((k) => r[k] + d1[k] * s - d2[k] * t);
  return dot(g, g);
}

const NONE: readonly never[] = [];
// Each `bodyOnly` list as a mask over the box indices, made on its first use: a fresh set of the world's few thousand
// passed boxes at every look was most of a look's cost.
const passedMasks = new WeakMap<readonly number[], Uint8Array>();
export const passedMask = (bodyOnly: readonly number[]): Uint8Array => {
  let mask = passedMasks.get(bodyOnly);
  if (!mask) {
    mask = new Uint8Array(bodyOnly.reduce((m, j) => Math.max(m, j + 1), 0));
    for (const j of bodyOnly) mask[j] = 1;
    passedMasks.set(bodyOnly, mask);
  }
  return mask;
};
/** Whether the segment a to b passes through a box or a capsule, as sight does in the rules (sense::clear): the boxes
 * in `bodyOnly` are passed, and so is a capsule either end is inside or on. */
export function blocked(
  boxes: readonly Box[],
  a: readonly number[],
  b: readonly number[],
  ground?: (x: number, z: number) => number,
  capsules: readonly Capsule[] = NONE,
  bodyOnly: readonly number[] = NONE,
): boolean {
  for (const c of capsules) {
    const r2 = c.r * c.r;
    if (apart2(a, b, c.a, c.b) <= r2 && !(apart2(a, a, c.a, c.b) <= r2) && !(apart2(b, b, c.a, c.b) <= r2)) return true;
  }
  // The ground between, looked at every metre.
  const n = ground ? Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])) : 0;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (a[1] + (b[1] - a[1]) * t < ground!(a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t)) return true;
  }
  const passed = passedMask(bodyOnly);
  each: for (let j = 0; j < boxes.length; j++) {
    if (passed[j]) continue;
    const box = boxes[j];
    let near = 0,
      far = 1;
    for (let k = 0; k < 3; k++) {
      const d = b[k] - a[k];
      if (d === 0) {
        if (a[k] < box.min[k] || a[k] > box.max[k]) continue each;
        continue;
      }
      const t0 = (box.min[k] - a[k]) / d,
        t1 = (box.max[k] - a[k]) / d;
      near = Math.max(near, Math.min(t0, t1));
      far = Math.min(far, Math.max(t0, t1));
      if (near > far) continue each;
    }
    return true;
  }
  return false;
}
const CELL = 4;
/** The boxes filed in CELL m squares of x and z (one over more than 64 squares is looked at from everywhere), those in
 *  `skip` left out. `step`: the first box the step a to b enters, as the fraction of the step at which it enters, 1 for
 *  none, and that face's outward normal in `normal`; a box `a` is inside is passed. `inside`: whether `p` is in one. */
export function boxStep(
  boxes: readonly Box[],
  skip: readonly number[] = [],
): {
  step: (a: THREE.Vector3, b: THREE.Vector3, normal: THREE.Vector3) => number;
  inside: (p: THREE.Vector3) => boolean;
} {
  const cells = new Map<number, Box[]>(),
    wide: Box[] = [],
    passed = new Set(skip);
  const key = (i: number, j: number) => (i + 32768) * 65536 + j + 32768,
    cell = (x: number) => Math.floor(x / CELL);
  boxes.forEach((b, n) => {
    if (passed.has(n)) return;
    const i0 = cell(b.min[0]),
      i1 = cell(b.max[0]),
      j0 = cell(b.min[2]),
      j1 = cell(b.max[2]);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 64) {
      wide.push(b);
      return;
    }
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++) {
        const l = cells.get(key(i, j));
        if (l) l.push(b);
        else cells.set(key(i, j), [b]);
      }
  });
  const pa = [0, 0, 0],
    d = [0, 0, 0];
  let best = 1,
    axis = -1;
  const test = (list: readonly Box[] | undefined) => {
    if (list)
      each: for (const box of list) {
        let near = -Infinity,
          far = Infinity,
          k0 = -1;
        for (let k = 0; k < 3; k++) {
          if (d[k] === 0) {
            if (pa[k] < box.min[k] || pa[k] > box.max[k]) continue each;
            continue;
          }
          const t0 = (box.min[k] - pa[k]) / d[k],
            t1 = (box.max[k] - pa[k]) / d[k];
          if (Math.min(t0, t1) > near) {
            near = Math.min(t0, t1);
            k0 = k;
          }
          far = Math.min(far, Math.max(t0, t1));
        }
        if (k0 < 0 || near < 0 || near > far || near >= best) continue;
        best = near;
        axis = k0;
      }
  };
  const holds = (p: THREE.Vector3) => (box: Box) =>
    p.x > box.min[0] &&
    p.x < box.max[0] &&
    p.y > box.min[1] &&
    p.y < box.max[1] &&
    p.z > box.min[2] &&
    p.z < box.max[2];
  return {
    step: (a, b, normal) => {
      a.toArray(pa);
      d[0] = b.x - a.x;
      d[1] = b.y - a.y;
      d[2] = b.z - a.z;
      best = 1;
      axis = -1;
      test(wide);
      for (let i = cell(Math.min(a.x, b.x)), i1 = cell(Math.max(a.x, b.x)); i <= i1; i++)
        for (let j = cell(Math.min(a.z, b.z)), j1 = cell(Math.max(a.z, b.z)); j <= j1; j++) test(cells.get(key(i, j)));
      if (axis >= 0) normal.set(0, 0, 0).setComponent(axis, d[axis] > 0 ? -1 : 1);
      return best;
    },
    inside: (p) => wide.some(holds(p)) || !!cells.get(key(cell(p.x), cell(p.z)))?.some(holds(p)),
  };
}

// Holes: the player's own keep a pool of their own, so a fight round them cannot take theirs: three hundred rounds at
// MARKS_A_ROUND each, what a rifle round into a container leaves (a round can make up to 9, two a pass through and one
// where it stops, but few pass through four things). Everyone else's share the rest; a full pool reuses its own oldest.
const MARKS_A_ROUND = 3;
const OWN_HOLES = 3 * 100 * MARKS_A_ROUND,
  HOLES = 320;
// A hole's quad across, m, a rifle round's. Metal's marks differ less.
const HOLE_SIZE = 0.32,
  HOLE_SPREAD = 0.25,
  METAL_SPREAD = 0.13;
// A round this much along metal or more (the sine of its angle to the face) gouges it; one within TORN_NEAR m of another
// metal mark tears what that one stretched, three times in four.
const GOUGE_UNDER = 0.6,
  TORN_NEAR = 0.03;
// Metal's face may stand METAL_FLAT m proud of a mark's plane under its body's rim, or fall METAL_FALL behind: further out
// hides it, cut straight at a rib, further back it hangs. One that meets a fold is slid off it, at most METAL_SLIDE m.
const METAL_FLAT = 0.003,
  METAL_FALL = 0.006,
  METAL_SLIDE = 0.018;
// No mark in metal is narrower than METAL_LEAST m: where none so wide lies flat, one that wide may cross a fold, behind a
// rib standing up to 3 cm proud or FOLD_FALL off the face past it.
const METAL_LEAST = 0.03,
  FOLD_FALL = 0.012;
// How holes are drawn, a row a look (HOLE_LOOK), lit in the scene: parallax height (of the decal's width) and the face's
// level in it, march steps, shadow, occlusion, colour, second colour and strength, edge falloff, normal strength,
// roughness, metalness, opacity strength and the radial gradient's radius (of the decal's width). `pit`: how sharply the
// colour and metalness go dark with depth (a torn-through hole, not only shadowed); `size`, of HOLE_SIZE. Metal's mask (2,
// DENT and GOUGE) holds the colour itself. `cave`: how dark a mark's downward side goes; `sky`: how much of the sky's
// light its bare metal takes, so it drops with the paint round it in shade.
const MARKS: {
  bump: number;
  ref: number;
  steps: number;
  shadow: number;
  ao: number;
  color: number[];
  second: number[];
  strength: number;
  edge: number;
  normal: number;
  rough: number;
  metal: number;
  opacity: number;
  radial: number;
  pit: number;
  size: number;
  cave?: number;
  sky?: number;
}[] = [
  {
    bump: 0.06,
    ref: 0.8,
    steps: 48,
    shadow: 1.8,
    ao: 0.9,
    color: [0.13, 0.125, 0.12],
    second: [0.55, 0.54, 0.52],
    strength: 1.8,
    edge: 1.2,
    normal: 1.8,
    rough: 0.92,
    metal: 0,
    opacity: 5,
    radial: 1,
    pit: 0,
    size: 1,
  },
  {
    bump: 0.03,
    ref: 0.8,
    steps: 48,
    shadow: 1.8,
    ao: 0.9,
    color: [0.74, 0.5, 0.28],
    second: [1, 0.97, 0.92],
    strength: 0.85,
    edge: 0.35,
    normal: 4,
    rough: 0.95,
    metal: 0,
    opacity: 1.1,
    radial: 1,
    pit: 4,
    size: 1,
  },
  {
    bump: 0.3,
    ref: 0.8,
    steps: 32,
    shadow: 1,
    ao: 1,
    color: [1, 0.98, 0.95],
    second: [1, 1, 1],
    strength: 1,
    edge: 40,
    normal: 1,
    rough: 0.55,
    metal: 0,
    opacity: 1,
    radial: 1000,
    pit: 0,
    size: 0.2,
    cave: 0.85,
    sky: 0.55,
  },
  {
    bump: 0.09,
    ref: 0.8,
    steps: 48,
    shadow: 0,
    ao: 0.45,
    color: [0.28, 0.2, 0.13],
    second: [1, 0.98, 0.95],
    strength: 1,
    edge: 0.55,
    normal: 10,
    rough: 1,
    metal: 0,
    opacity: 3,
    radial: 0.6,
    pit: 3,
    size: 1,
  },
  {
    bump: 0.055,
    ref: 0.8,
    steps: 40,
    shadow: 1.8,
    ao: 2.6,
    color: [0.32, 0.12, 0.08],
    second: [0.42, 0.37, 0.35],
    strength: 1,
    edge: 5,
    normal: 2.2,
    rough: 0.92,
    metal: 0,
    opacity: 3,
    radial: 1,
    pit: 2,
    size: 0.75,
  },
  {
    bump: 0.045,
    ref: 0.9,
    steps: 48,
    shadow: 1.8,
    ao: 0.55,
    color: [0.06, 0.06, 0.058],
    second: [1, 1, 1],
    strength: 0.55,
    edge: 0.25,
    normal: 10,
    rough: 1,
    metal: 0,
    opacity: 5,
    radial: 1,
    pit: 6,
    size: 1,
  },
  {
    bump: 0.005,
    ref: 0.9,
    steps: 8,
    shadow: 1.8,
    ao: 0.55,
    color: [0.8, 0.8, 0.82],
    second: [1, 1, 1],
    strength: 1,
    edge: 0.55,
    normal: 1,
    rough: 0.45,
    metal: 0.3,
    opacity: 2.8,
    radial: 1,
    pit: 0,
    size: 0.6,
  },
  {
    bump: 0.3,
    ref: 0.8,
    steps: 32,
    shadow: 1,
    ao: 1,
    color: [1, 0.98, 0.95],
    second: [1, 1, 1],
    strength: 1,
    edge: 40,
    normal: 1,
    rough: 0.55,
    metal: 0,
    opacity: 1,
    radial: 1000,
    pit: 0,
    size: 0.2,
    cave: 0.85,
    sky: 0.55,
  },
  {
    bump: 0.3,
    ref: 0.8,
    steps: 32,
    shadow: 1,
    ao: 1,
    color: [1, 0.95, 0.88],
    second: [1, 1, 1],
    strength: 1,
    edge: 40,
    normal: 1,
    rough: 0.55,
    metal: 0,
    opacity: 1,
    radial: 1000,
    pit: 0,
    size: 0.2,
    cave: 0.85,
    sky: 0.55,
  },
];
// A metal strike's sparks and flakes are held between shares of the picture's height, the least share only out to where
// that is so many metres tall: beyond, a piece keeps its size in the world and shrinks on screen, or it would cover a body
// there. A spark is SPARK_ACROSS m wide and fades to its edges, so it reads as about two thirds of these.
const SPARK_ACROSS = 0.006,
  SPARK_TRAIL = 0.03,
  SPARK_WIDE = [0.002, 0.004, 37],
  SPARK_LONG = [0.016, 0.09, 18];
// A flake looks no bigger than where the picture is FLAKE_NEAR m tall (0.75 m from the hip), so big ones stay few.
const FLAKE_LEAST = [0.005, 12],
  FLAKE_NEAR = 1.1;
// Smoke is never grown for its distance, and past SOOT_CLEAR m it thins to SOOT_THIN of its strength: a body behind a
// sprayed wall's edge is seen through a whole magazine's.
const SOOT_WIDE = 0.32,
  SOOT_CLEAR = 6,
  SOOT_THIN = 0.25;
// Inside this distance from the eye the player's own gun, and what leaves it, is drawn shrunk toward the eye, m.
const SHRUNK_IN = 0.7;
// How long the mark of a round a shield stopped is shown, s: a shape to read, so longer than the hit marker.
const BLOCK_S = 0.4;
/** Whose shot is the player's own (Range.fire). */
export const OWN = "own";

/** A bullet in flight: its rules slot, whose it is, whether it leaves holes, and where it last came out of something. */
interface Flying {
  slot: number;
  who: string;
  marks: boolean;
  past: THREE.Vector3;
  passed: boolean;
}

export interface Range {
  /** A bullet leaves the eye along `dir`, its flash and case the gun at `muzzle`. `who`: whose shot, OWN for the player's
   *  (drawn in the first-person layer, followed by muzzleNow) or a key for another player's (drawn in the world, at its
   *  muzzle, at full size). `eject`: the gun's port, where the case leaves; none, no case. `body`, for a shot seen from its
   *  shooter's eye: where it meets a body, which bleeds there and stops it, with no sound of its own (the hit marker's is
   *  heard). `arrive`: the seconds the round takes to get to `body` (the death cam's fatal round): it bleeds and is marked
   *  as a kill when it arrives. `marks` false: a shot replayed (the death cam's), which leaves no holes. `moving`: the
   *  shooter's velocity, m/s, which the case carries. `barrel`: the `muzzle` node of the gun on another player's body,
   *  which their flash follows while that body is drawn alive. */
  fire(
    eye: THREE.Vector3,
    dir: THREE.Vector3,
    muzzle: THREE.Vector3,
    def: WeaponDef,
    who?: string,
    eject?: CasePort | null,
    body?: THREE.Vector3 | null,
    arrive?: number,
    marks?: boolean,
    moving?: THREE.Vector3,
    barrel?: THREE.Object3D | null,
  ): void;
  /** A spent case thrown from a gun aimed along `dir` (`eject` and `moving` as fire's). */
  eject(dir: THREE.Vector3, eject: CasePort | null, moving?: THREE.Vector3): void;
  /** One sim tick: bullets fly and strike. `due`: the rules' moment it ends, so a strike is heard after its shot. */
  tick(dt: number, due?: number): void;
  /** Where the player's muzzle is this frame and the way it points, once the gun is posed: a shot is fired in the sim's
   *  tick, from where the gun was drawn last; its flash, and its light just past the muzzle along `dir`, follow the gun
   *  drawn now for as long as they show. */
  muzzleNow(at: THREE.Vector3, dir: THREE.Vector3): void;
  /** Drops other players' flashes drawn, cases in flight and a hit or blocked mark still up: the view's clock has jumped (into or out of a replay) and they belong to the other one. */
  clearStreaks(): void;
  /** One frame: everything shown moves on. `aim`, 0 to 1, fades the crosshair out as the sights come up. */
  update(dt: number, camera: THREE.Camera, aim?: number, sights?: number): void;
  /** Blood at `at` on a body a round along `dir` struck, for a hit the match server reported. */
  bleed(at: THREE.Vector3, dir: THREE.Vector3, damage: number): void;
  /** The hit marker and its sound, for a hit the match server reported; red when it killed. `confirm`: what a head or a
   *  kill adds over the sound. */
  marked(kill: boolean, confirm?: Confirm | null): void;
  /** The mark of a round a shield stopped: a shield round the crosshair, no hit marker and no hit sound. */
  blocked(): void;
  /** Every hole shown, where it sits, the way it faces, whether it is the player's own, its look (HOLE_LOOK) and variant,
   *  its size along `along` (the round's path over the face, when drawn out) and across, m. */
  holes(): {
    at: THREE.Vector3;
    n: THREE.Vector3;
    own: boolean;
    look: number;
    variant: number;
    long: number;
    wide: number;
    along: THREE.Vector3;
  }[];
  /** Every strike particle in flight, what it is, where and how fast it goes, whether it has been drawn, and the pool's size. */
  parts(): {
    what: "dust" | "spark" | "chip" | "blood" | "water";
    at: THREE.Vector3;
    v: THREE.Vector3;
    drawn: boolean;
  }[] & { pool: number; draws: THREE.InstancedMesh };
  /** Online: how far the ray p + u·s runs before it enters a body drawn this frame other than `who`'s, up to max. */
  bodies: ((p: readonly number[], u: readonly number[], max: number, who: string) => number) | null;
}

/** The top of the water at (x, z), the sea's or a stream's; -Infinity with none. */
export const waterTop = (terrain: World["terrain"], x: number, z: number) =>
  terrain ? Math.max(terrain.grid ? SEA : -Infinity, streamWater(terrain, x, z) ?? -Infinity) : -Infinity;

export function createRange(
  scene: THREE.Scene,
  world: World,
  sfx: Sfx,
  sim: SimExports,
  holeAtlas: THREE.Texture,
  smokeAtlas: THREE.Texture,
  groundFx: THREE.Texture,
): Range {
  const floorAt = (x: number, z: number) => world.ground?.(x, z) ?? world.floor;
  // The rules strike the land on a level face (ballistics.rs): its true slope, for what lies on it or is thrown off it.
  const groundNormal = (x: number, z: number, out: THREE.Vector3) => {
    const [dx, dz] = terrainSlope(floorAt, x, z);
    return out.set(-dx, 1, -dz).normalize();
  };
  // Under the sea or a stream: the water hides what strikes there, the bed or a box. The rules spend a round in the sea
  // (ballistics.rs WATER_STOP) but know no stream, whose water a round still flies through.
  const underWater = (p: THREE.Vector3) => p.y < waterTop(world.terrain, p.x, p.z);
  // Splashed by the rules' report, where and when the round met its surface.
  const inSea = (p: THREE.Vector3) => !!world.terrain?.grid && p.y < SEA;
  // The ticks run, s; the end of the tick a bullet `when` s into its flight strikes on, s into its flight.
  let clock = 0;
  const strikeTick = (when: number) => Math.max(0, Math.ceil(when / TICK - 1e-9)) * TICK;
  // Fatal rounds on their way to a body: where, and when they get there (clock), to bleed and be marked then.
  const landings: { due: number; at: THREE.Vector3; n: THREE.Vector3; along: THREE.Vector3 }[] = [];
  // The sights as last given: the own muzzle burst is not shown while they are up.
  let sightsUp = 0;

  // Holes: one quad an instance, laid on the surface drawn where a bullet struck, the oldest in its pool reused. A
  // hidden one is scaled to nothing. Each carries its look and a seed for its shape, size and turn.
  const holeLook = new THREE.InstancedBufferAttribute(new Float32Array((OWN_HOLES + HOLES) * 3), 3);
  // Its look, its variant and the frame it is first drawn in, by `holeFrame`.
  const holeFrame = uniform(0);
  // Each hole's frame in the world, for the parallax: its quad's x axis and how much narrower it is than long, below 0 for
  // a mark drawn mirrored across its length; its face.
  const holeAlong = new THREE.InstancedBufferAttribute(new Float32Array((OWN_HOLES + HOLES) * 4), 4);
  const holeFace = new THREE.InstancedBufferAttribute(new Float32Array((OWN_HOLES + HOLES) * 3), 3);
  // A lit decal marched into the atlas's height. The mark is a cell of `holeAtlas`: a row a look, its variant's column in the
  // left half, its normal map the same cell in the right.
  holeAtlas.colorSpace = THREE.NoColorSpace;
  holeAtlas.anisotropy = 4;
  const atlasImage = holeAtlas.image as { width: number; height: number } | null;
  if (atlasImage && atlasImage.width * HOLE_ROWS !== atlasImage.height * 8)
    throw new Error(`textures/holes.webp is ${atlasImage.width}x${atlasImage.height}, not 8 by ${HOLE_ROWS} cells`);
  const holeMat = () => {
    const look = instancedBufferAttribute(holeLook, "vec3") as unknown as ReturnType<typeof vec3>,
      kind = look.x;
    const frame = instancedBufferAttribute(holeAlong, "vec4") as unknown as ReturnType<typeof vec4>,
      along = frame.xyz;
    const face = instancedBufferAttribute(holeFace, "vec3") as unknown as ReturnType<typeof vec3>,
      flip = frame.w.sign(),
      across = face.cross(along).mul(flip);
    const quad = vec2(uv().x, uv().y.sub(0.5).mul(flip).add(0.5));
    // The entry of MARKS for this mark's look, chosen in the shader.
    const byLook = <T>(looks: readonly T[], f: (m: T) => N) =>
      looks.slice(1).reduce<N>((v, m, i) => kind.greaterThan(i + 0.5).select(f(m), v), f(looks[0]));
    // Inset from the cell's border, so no filtered level reads the next cell.
    const base = vec2(look.y, look.x.negate().add(HOLE_ROWS - 1));
    const toCell = (p: N) => clamp(p, 0, 1).mul(0.94).add(0.03).add(base).div(vec2(8, HOLE_ROWS));
    const p = byLook(MARKS, (m) => vec4(m.bump, m.ref, m.steps, m.edge)),
      q = byLook(MARKS, (m) => vec4(m.shadow, m.ao, m.strength, m.normal));
    const r = byLook(MARKS, (m) => vec4(m.rough, m.metal, m.opacity, m.radial));
    // An exponential falloff over the whole decal.
    const radial = pow(clamp(length(uv().sub(0.5)).div(r.w).oneMinus(), 0, 1), 2.33);
    // Read in the march with the quad's own gradients: a loop that stops early may not filter by itself.
    const c0 = toCell(quad),
      gx = dFdx(c0),
      gy = dFdy(c0),
      at = (u: N) => texture(holeAtlas, toCell(u)).grad(gx, gy);
    // The height is in the quad's units: uv moved per unit of height, the quad narrower than long.
    const toEye = cameraPosition.sub(positionWorld).normalize(),
      ahead = max(toEye.dot(face), 0.15);
    const slope = vec2(toEye.dot(along).mul(frame.w.abs()), toEye.dot(across)).div(ahead).mul(p.x);
    const found = Fn(() => {
      // From the top of the height down; the face itself (height `ref`) sits where the quad is.
      const dh = float(1).div(p.z),
        h = float(1).toVar(),
        u = quad.add(slope.mul(p.y.oneMinus())).toVar();
      const lastU = u.toVar(),
        lastGap = float(1).toVar(),
        bottom = quad.sub(slope.mul(p.y)),
        hit = vec3(bottom.x, bottom.y, 0).toVar();
      Loop({ start: int(0), end: int(p.z), type: "int", condition: "<" }, () => {
        const gap = h.sub(at(u).g);
        If(gap.lessThanEqual(0), () => {
          const t = lastGap.div(lastGap.sub(gap).max(1e-4));
          const met = mix(lastU, u, t);
          hit.assign(vec3(met.x, met.y, h.add(dh.mul(t.oneMinus()))));
          Break();
        });
        lastU.assign(u);
        lastGap.assign(gap);
        h.subAssign(dh);
        u.subAssign(slope.mul(dh));
      });
      return hit;
    })() as unknown as ReturnType<typeof vec3>;
    const mark = at(found.xy),
      edge = pow(mark.a.oneMinus(), p.w);
    const depth = clamp(found.z.div(p.y), 0, 1),
      aoOf = pow(depth, q.y),
      lit = pow(
        depth.max(1e-4),
        byLook(MARKS, (m) => float(m.pit)),
      );
    const tilted = texture(holeAtlas, toCell(found.xy).add(vec2(0.5, 0))).grad(gx, gy).rgb,
      tilt = tilted.xy.mul(2).sub(1),
      upward = tilt.x.mul(along.y).add(tilt.y.mul(across.y));
    const cave = byLook(MARKS, (m) => vec2(m.cave ?? 0, m.sky ?? 1));
    // Not blended into the scene's other targets (three blends the colour alone): what it writes there replaces the
    // surface's normal, colour and motion, so where its cut-out is empty it writes nothing, and where it is not, its own.
    const mat = new THREE.MeshStandardNodeMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      alphaTest: HOLE_SEEN,
    });
    const color = byLook(MARKS, (m) => vec4(vec3(...m.color), 1)).xyz,
      second = byLook(MARKS, (m) => vec4(vec3(...m.second), 1)).xyz;
    mat.colorNode = clamp(
      color.mul(max(q.x, mark.r.mul(q.y)).mul(q.z).mul(mark.r)).mul(mix(second, vec3(edge.mul(mark.r).mul(q.y)), edge)),
      0,
      1,
    )
      .mul(lit)
      .mul(mix(float(1), smoothstep(-0.65, 0.1, upward), cave.x.mul(mix(float(1), 0.5, depth))));
    mat.opacityNode = clamp(mark.a.mul(r.z).mul(radial).mul(radial.mul(mark.a.oneMinus()).add(1)), 0, 1);
    // The sky's light shut out of the break: its steep sides otherwise catch the sky's reflection at a grazing angle.
    mat.aoNode = aoOf.mul(cave.y);
    // Dirt's and asphalt's 12 (and wood's 5) turn the break's sides edge-on to the eye here: capped at 3.
    mat.normalNode = normalMap(vec3(tilted.x, tilt.y.mul(flip).add(1).div(2), tilted.z), vec2(q.w.min(3)));
    mat.roughnessNode = r.x;
    mat.metalnessNode = r.y.mul(lit);
    return mat;
  };
  const holeMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), holeMat(), OWN_HOLES + HOLES);
  for (const [name, a] of [
    ["holeLook", holeLook],
    ["holeAlong", holeAlong],
    ["holeFace", holeFace],
  ] as const)
    holeMesh.geometry.setAttribute(name, a);
  holeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // Before every other see-through thing: they are in front of the surfaces holes lie on.
  holeMesh.renderOrder = -1;
  holeMesh.userData.drawnNew = step(
    (instancedBufferAttribute(holeLook, "vec3") as unknown as ReturnType<typeof vec3>).z,
    holeFrame.sub(0.5),
  ).sub(1);
  Object.assign(holeMesh, { frustumCulled: false, receiveShadow: true });
  const holeKept = Array.from({ length: OWN_HOLES + HOLES }, () => ({
    at: new THREE.Vector3(),
    n: new THREE.Vector3(),
    on: false,
    own: false,
    look: 0,
    variant: 0,
    turn: 0,
    long: 0,
    wide: 0,
    along: new THREE.Vector3(),
  }));
  const nearMarks: { variant: number; turn: number }[] = [],
    picked = { seed: 0, variant: 0, turn: 0 };
  const holeM = new THREE.Matrix4(),
    holeQ = new THREE.Quaternion(),
    holeS = new THREE.Vector3(),
    holeZ = new THREE.Vector3(0, 0, 1),
    holeSpin = new THREE.Quaternion();
  const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < OWN_HOLES + HOLES; i++) holeMesh.setMatrixAt(i, hidden);
  let nextOwnHole = 0,
    nextHole = 0;
  // What a bullet strikes is the rules' box; what shows is the drawn world round it, which stands proud of the box or
  // sinks into it by cm (ribs, battens, a hull's curve, a trunk inside its square box). Only the fixed world is marked
  // (drawShared's and mergeStatic's meshes, the scatter's trunks and rocks), its trees built here, while loading:
  // indirect, so the shared buffer they view is left as drawn.
  const drawn: THREE.Mesh[] = [],
    trees = new Map<THREE.BufferGeometry, MeshBVH>();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.userData.fixed) drawn.push(m);
  });
  for (const m of drawn) if (!trees.has(m.geometry)) trees.set(m.geometry, new MeshBVH(m.geometry, { indirect: true }));
  for (const m of drawn) if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
  // The scatter's (userData.placed): its near shape at every placement, whichever level the viewer draws, so a mark
  // sits on a tree or rock however far off it is; looked up by x, and searched `sunk` × scale further back for a rock.
  const places = new Map<
    THREE.Mesh,
    { at: Float64Array; xs: Float64Array; order: Uint32Array; out: number; sunk: number; kind?: Kind }
  >();
  for (const m of drawn) {
    if (!m.userData.placed) continue;
    const { at, sunk, kind } = m.userData.placed as { at: Float64Array; sunk: number; kind?: Kind },
      n = at.length / 7,
      order = new Uint32Array(n).map((_, i) => i).sort((i, j) => at[i * 7] - at[j * 7]);
    let big = 0;
    for (let j = 5; j < at.length; j += 7) big = Math.max(big, at[j]);
    const bs = m.geometry.boundingSphere!;
    places.set(m, {
      at,
      order,
      xs: Float64Array.from(order, (i) => at[i * 7]),
      out: (bs.center.length() + bs.radius) * big,
      sunk: sunk * big,
      kind,
    });
  }
  const local = new THREE.Ray(),
    toLocal = new THREE.Matrix4(),
    sphere = new THREE.Sphere(),
    placed = new THREE.Matrix4();
  const from = new THREE.Vector3(),
    to = new THREE.Vector3(),
    near = new THREE.Vector3(),
    off = new THREE.Vector3();
  const drawnHit = { at: new THREE.Vector3(), n: new THREE.Vector3(), look: -1 },
    nm = new THREE.Matrix3();
  // The first index of sorted `xs` at or past `x`.
  const firstAt = (xs: Float64Array, x: number) => {
    let lo = 0,
      hi = xs.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (xs[m] < x) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  // The drawn surface facing back along `dir` nearest `at` on the line from `back` m behind it (and a rock's `sunk`, up
  // to `most` m) to `ahead` m past it, into `drawnHit`; false if there is none.
  type Place = typeof places extends Map<THREE.Mesh, infer P> ? P : never;
  let best = Infinity,
    nearN = -1;
  const many = (m: THREE.Mesh) => ((m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1);
  // Instance j of drawn mesh m (p its scatter placements), where it stands, into `placed`.
  const placeOf = (m: THREE.Mesh, p: Place | undefined, j: number) => {
    if (p) {
      placeAt(placed.elements, 0, p.at, p.order[j] * 7);
      placed.premultiply(m.matrixWorld);
    } else if ((m as THREE.InstancedMesh).isInstancedMesh)
      placed.multiplyMatrices(m.matrixWorld, (m as THREE.InstancedMesh).getMatrixAt(j, toLocal));
    else placed.copy(m.matrixWorld);
  };
  // ontoDrawn's search of one drawn instance standing at `placed` (`inv` its inverse when known), bounded by `bounds`.
  const meet = (
    m: THREE.Mesh,
    p: Place | undefined,
    placed: THREE.Matrix4,
    inv: THREE.Matrix4 | null,
    bounds: THREE.Sphere,
    at: THREE.Vector3,
    dir: THREE.Vector3,
    back: number,
    ahead: number,
    most: number,
  ) => {
    const behind = Math.min(back + (p?.sunk ?? 0), most);
    // Looking back from `at`, the faces that face back along `dir` are the ray's back faces.
    const side = Array.isArray(m.material) ? THREE.FrontSide : m.material.side,
      flipped = side === THREE.DoubleSide ? side : side === THREE.FrontSide ? THREE.BackSide : THREE.FrontSide;
    from.copy(at).addScaledVector(dir, -behind);
    to.copy(at).addScaledVector(dir, ahead);
    // The segment's nearest point to the sphere's centre.
    near.subVectors(bounds.center, from);
    if (
      near.distanceToSquared(off.copy(dir).multiplyScalar(THREE.MathUtils.clamp(near.dot(dir), 0, behind + ahead))) >
      bounds.radius ** 2
    )
      return;
    const toL = inv ?? toLocal.copy(placed).invert();
    // From `at` both ways: the first met each way is the nearest that way.
    for (let way = 0; way < 2; way++) {
      if ((way ? behind : ahead) <= 0) continue;
      local.origin.copy(at).applyMatrix4(toL);
      local.direction
        .copy(way ? from : to)
        .applyMatrix4(toL)
        .sub(local.origin);
      const far = local.direction.length();
      local.direction.divideScalar(far);
      const hit = trees.get(m.geometry)!.raycastFirst(local, way ? flipped : side, 0, far);
      if (!hit?.face) continue;
      const t = Math.abs(hit.point.applyMatrix4(placed).sub(at).dot(dir));
      if (t >= best) continue;
      best = t;
      drawnHit.at.copy(at).add(hit.point);
      drawnHit.n.copy(hit.face.normal).applyMatrix3(nm.getNormalMatrix(placed)).normalize();
      // codeYard names each view by what it is drawn in: a plank deck on a steel trailer is wood to look at, a paved
      // floor on the land stone.
      drawnHit.look = m.name.endsWith(":wood")
        ? 1
        : m.name.endsWith(":asphalt")
          ? 5
          : m.name.endsWith(":floor") || m.name.endsWith(":ground")
            ? 0
            : -1;
      if (drawnHit.n.dot(dir) > 0) drawnHit.n.negate();
    }
  };
  const nearby: {
      m: THREE.Mesh;
      p: Place | undefined;
      placed: THREE.Matrix4;
      inv: THREE.Matrix4;
      bounds: THREE.Sphere;
    }[] = [],
    ball = new THREE.Sphere();
  // A hole's rim is searched for at up to 64 points a size: until `nearN` is -1 again, ontoDrawn searches only the drawn
  // instances with a triangle within `r` of `at` (no ray within that reach meets another), in the order it would.
  const gather = (at: THREE.Vector3, r: number) => {
    nearN = 0;
    for (const m of drawn) {
      const p = places.get(m),
        lo = p ? firstAt(p.xs, at.x - r - p.out) : 0,
        hi = p ? firstAt(p.xs, at.x + r + p.out) : many(m);
      for (let j = lo; j < hi; j++) {
        placeOf(m, p, j);
        sphere.copy(m.geometry.boundingSphere!).applyMatrix4(placed);
        if (sphere.center.distanceTo(at) > sphere.radius + r) continue;
        const e = placed.elements;
        ball.center.copy(at).applyMatrix4(toLocal.copy(placed).invert());
        ball.radius =
          r /
          Math.sqrt(
            Math.min(
              e[0] ** 2 + e[1] ** 2 + e[2] ** 2,
              e[4] ** 2 + e[5] ** 2 + e[6] ** 2,
              e[8] ** 2 + e[9] ** 2 + e[10] ** 2,
            ),
          );
        if (!trees.get(m.geometry)!.intersectsSphere(ball)) continue;
        const c = (nearby[nearN] ??= {
          m,
          p,
          placed: new THREE.Matrix4(),
          inv: new THREE.Matrix4(),
          bounds: new THREE.Sphere(),
        });
        c.m = m;
        c.p = p;
        c.placed.copy(placed);
        c.inv.copy(toLocal);
        c.bounds.copy(sphere);
        nearN++;
      }
    }
  };
  const ontoDrawn = (at: THREE.Vector3, dir: THREE.Vector3, back: number, ahead: number, most = Infinity): boolean => {
    best = Infinity;
    for (let i = 0; i < nearN; i++) {
      const c = nearby[i];
      meet(c.m, c.p, c.placed, c.inv, c.bounds, at, dir, back, ahead, most);
    }
    if (nearN < 0)
      for (const m of drawn) {
        const p = places.get(m),
          behind = Math.min(back + (p?.sunk ?? 0), most);
        from.copy(at).addScaledVector(dir, -behind);
        to.copy(at).addScaledVector(dir, ahead);
        const lo = p ? firstAt(p.xs, Math.min(from.x, to.x) - p.out) : 0,
          hi = p ? firstAt(p.xs, Math.max(from.x, to.x) + p.out) : many(m);
        for (let j = lo; j < hi; j++) {
          placeOf(m, p, j);
          meet(
            m,
            p,
            placed,
            null,
            sphere.copy(m.geometry.boundingSphere!).applyMatrix4(placed),
            at,
            dir,
            back,
            ahead,
            most,
          );
        }
      }
    return best < Infinity;
  };
  // Whether box i is a scattered rock's: centred on its placement. A tree's boxes are body-only; no round strikes them.
  const scattered = (i: number) => {
    const b = world.boxes[i],
      x = (b.min[0] + b.max[0]) / 2,
      z = (b.min[2] + b.max[2]) / 2;
    for (const p of places.values()) {
      if (p.kind !== undefined && isTree({ kind: p.kind })) continue;
      for (let j = firstAt(p.xs, x - 0.01); j < p.xs.length && p.xs[j] < x + 0.01; j++)
        if (Math.abs(p.at[p.order[j] * 7 + 2] - z) < 0.01) return true;
    }
    return false;
  };
  // Blood on the ground: a few pictures of it (bloodBlot.ts), lit as the ground is, the oldest reused. A standard material
  // as the ground's: three gives a Lambert one no light from the sky's picture, so it is black in shade. Little of its sheen: that greys the red.
  const bloods = [0, 1, 2].map(
    (seed) =>
      new THREE.MeshPhysicalMaterial({
        map: blotMap(seed),
        roughness: 0.6,
        specularIntensity: 0.2,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
      }),
  );
  const blot = new THREE.PlaneGeometry(0.7, 0.7);
  const splats = Array.from({ length: 40 }, (_, i) => {
    const mesh = new THREE.Mesh(blot, bloods[i % bloods.length]);
    mesh.visible = false;
    mesh.receiveShadow = true;
    mesh.name = "blood";
    scene.add(mesh);
    return mesh;
  });
  let nextSplat = 0;
  const splatN = new THREE.Vector3(),
    splatAt = new THREE.Vector3(),
    splatSpin = new THREE.Quaternion(),
    Z = new THREE.Vector3(0, 0, 1);
  // Strike particles: a quad each, every kind in one instanced draw, the oldest reused. Faced to the camera each frame,
  // a spark drawn out along its flight, a ring laid flat on the water. Drawn by the engine's strike pass over the shaded
  // picture, unlit: each takes the light of where it was thrown, in sun or shade, a spark glowing.
  const PARTS = 512,
    PUFF = 0,
    CHIP = 1,
    SPARK = 2,
    RING = 3,
    DROP = 4,
    MIST = 5,
    SPRAY = 6,
    COLUMN = 7,
    FOAM = 8,
    FLAKE = 9,
    SOOT = 10;
  // Each: how much it shows; its shape plus a random share under 1; the share of its life gone; how much it is grown for
  // its distance, a metal strike's (a spark's, and from FLAKE on) instead how tall the picture is where it is, m.
  const partLook = new THREE.InstancedBufferAttribute(new Float32Array(PARTS * 4), 4);
  // A flake's and smoke's origin: three applies the instance matrix before positionNode, so a size corrected there is
  // corrected about this, or the particle moves. A spark's is its tail to its head.
  const partOrigin = new THREE.InstancedBufferAttribute(new Float32Array(PARTS * 3), 3);
  const partMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  {
    const look = instancedBufferAttribute(partLook, "vec4") as unknown as ReturnType<typeof vec4>,
      fade = look.x,
      shape = floor(look.y),
      seed = fract(look.y),
      at = uv().sub(0.5),
      r = length(at).mul(2);
    const origin = instancedBufferAttribute(partOrigin, "vec3") as unknown as ReturnType<typeof vec3>;
    // A spark is sized about its tail, so one grown for its distance keeps out of the wall but at a slant.
    const tall = look.w,
      held = (x: N, lo: number, hi: N | number, far: number): N => max(min(x, tall.mul(hi)), min(tall, far).mul(lo));
    const long = max(length(origin), 1e-6),
      way = origin.div(long),
      head = positionLocal.add(origin.mul(uv().x.oneMinus()));
    const across = normalize(cameraPosition.sub(head).cross(way)).mul(
      held(float(SPARK_ACROSS), SPARK_WIDE[0], SPARK_WIDE[1], SPARK_WIDE[2]).sub(SPARK_ACROSS),
    );
    const streak = positionLocal
      .add(way.mul(held(long, SPARK_LONG[0], SPARK_LONG[1], SPARK_LONG[2]).sub(long)).mul(uv().x))
      .add(across.mul(uv().y.sub(0.5)));
    const flake = shape.equal(FLAKE),
      soot = shape.equal(SOOT);
    // From its middle to a corner is half its size times the root of two.
    const size = max(length(positionLocal.sub(origin)).mul(Math.SQRT2), 1e-6);
    const wide: N = select(
      flake,
      held(size, FLAKE_LEAST[0], size.div(FLAKE_NEAR), FLAKE_LEAST[1]),
      min(size, tall.mul(SOOT_WIDE)),
    );
    const fitted = positionLocal.sub(origin).mul(wide.div(size)).add(origin);
    partMat.positionNode = select(shape.equal(SPARK), streak, select(flake.or(soot), fitted, positionLocal));
    // A puff is a picture of smoke turned its own way, passing from one frame of the sheet to
    // the next over its life, so it churns; neighbours start on different frames.
    const turn = seed.mul(2 * Math.PI),
      c = cos(turn),
      s = sin(turn);
    const q: N = vec2(at.x.mul(c).sub(at.y.mul(s)), at.x.mul(s).add(at.y.mul(c)))
      .add(0.5)
      .clamp(0.01, 0.99);
    const frame: N = seed.mul(16).add(look.z.mul(3)),
      cell = (f: N): N => {
        const i: N = mod(f, 16);
        return vec2(mod(i, 4), floor(i.div(4)).negate().add(3))
          .add(q)
          .div(4);
      };
    const smoke: N = mix(
      texture(smokeAtlas, cell(floor(frame))),
      texture(smokeAtlas, cell(floor(frame).add(1))),
      fract(frame),
    );
    // `groundFx` is a sheet of 8 cells by 6: a splash's mist is its smoke (columns 0 to 3) and a water spray its
    // splash (4 to 7), each played over its life; a drop one of its four streaks (row 4); a far
    // splash's column one of its two jets (row 5), upright, rising and falling back.
    const fx = (col: N, row: N, p: N): N =>
      texture(groundFx, vec2(col.add(p.x), row.negate().add(5).add(p.y)).div(vec2(8, 6)));
    const spray = shape.equal(SPRAY),
      tilt = seed.sub(0.5).mul(Math.PI / 2),
      tc = cos(tilt),
      ts = sin(tilt);
    // Metal's smoke is the same smoke seen close, its middle filling the quad: turned, it differs from one hit to the next.
    const p: N = select(
      soot,
      q.sub(0.5).mul(0.62).add(vec2(0.385, 0.365)),
      select(
        spray,
        vec2(at.x.mul(tc).sub(at.y.mul(ts)), at.x.mul(ts).add(at.y.mul(tc)))
          .add(0.5)
          .clamp(0.01, 0.99),
        q,
      ),
    );
    const f: N = select(soot, look.z.mul(9).add(6), select(spray, look.z.mul(15), look.z.mul(14).add(1))),
      first: N = select(spray, 4, 0),
      page = (i: N): N => fx(mod(i, 4).add(first), floor(i.div(4)), p);
    const book: N = mix(page(floor(f)), page(floor(f).add(1).min(15)), fract(f));
    // A ring and froth are broken by a smoke frame laid over them; a drop is a streak along its flight (u along it, the sheet's down).
    const bit: N = select(
      shape.equal(DROP),
      fx(floor(seed.mul(4)), float(4), vec2(uv().y, uv().x).clamp(0.01, 0.99)),
      fx(float(1), float(2), q),
    );
    const jet: N = fx(floor(seed.mul(2)), float(5), uv().clamp(0.01, 0.99));
    const ring = smoothstep(0.6, 0.8, r)
        .mul(smoothstep(1, 0.88, r))
        .mul(bit.a.mul(3).clamp(0.15, 1)),
      disc = smoothstep(1, 0.7, r);
    // A flake of paint: five uneven chipped sides, narrowed and widened as it tumbles.
    const tumble = look.z.mul(seed.mul(9).add(5)).add(turn),
      facing = cos(tumble),
      bitAt: N = vec2(q.x.sub(0.5), q.y.sub(0.5).div(facing.abs().mul(0.65).add(0.35))).mul(2);
    const side = (a: number, off: number): N => bitAt.dot(vec2(Math.cos(a), Math.sin(a))).div(off);
    const jagged = smoothstep(
      1,
      0.85,
      max(max(max(side(0.2, 0.9), side(1.5, 0.45)), max(side(2.7, 0.8), side(4, 0.5))), side(5.2, 0.65)).mul(
        sin(atan(at.y, at.x).mul(7).add(turn.mul(3)))
          .mul(0.08)
          .add(1),
      ),
    );
    // Hidden by the held gun, whose depth as drawn is nearer than any strike, and by what lies in front; faded into what
    // lies just behind: a puff over 0.3 m, so the ground cuts none straight; a mist over 0.2 m;
    // a spray over 5 cm, rising off the water; metal's smoke, which hangs by the face, over 12 cm; a chip or spark all but at once.
    const behind: N = getViewPosition(screenUV, strikeDepth.sample(screenUV).r, cameraProjectionMatrixInverse).z,
      misty = shape.equal(MIST);
    // Metal's are let through 6 cm of it, its smoke 12: a container's rib beside the hit stands proud.
    const soft = positionView.z
      .sub(behind)
      .add(select(soot, 0.12, select(shape.equal(SPARK).or(flake), 0.06, 0)))
      .div(
        select(
          shape.equal(PUFF),
          0.3,
          select(misty.or(soot), select(soot, 0.12, 0.2), select(spray.or(shape.equal(COLUMN)), 0.05, 0.02)),
        ),
      )
      .clamp(0, 1);
    // A spray grown for its distance is made as much stronger: its thin strands average away in the sheet's far levels.
    partMat.opacityNode = select(
      shape.equal(PUFF),
      smoke.a,
      select(
        soot,
        book.a
          .mul(2)
          .clamp(0, 1)
          .mul(smoothstep(1, 0.35, r)),
        select(
          misty.or(spray),
          book.a.mul(select(spray, look.w.mul(look.w).mul(look.w), 1)).mul(1.3),
          select(
            shape.equal(RING),
            ring,
            select(
              shape.equal(DROP),
              bit.a.mul(1.5),
              select(
                shape.equal(COLUMN),
                jet.a.mul(1.8),
                select(
                  shape.equal(FOAM),
                  smoothstep(1, 0.45, r).mul(bit.a.mul(2.5).clamp(0, 1)),
                  select(shape.equal(SPARK), smoothstep(1, 0.2, r), select(flake, jagged, disc)),
                ),
              ),
            ),
          ),
        ),
      ),
    )
      .mul(fade)
      .mul(soft)
      .min(1);
    partMat.colorNode = select(
      shape.equal(SPARK),
      vec3(8, 4.96, 2),
      select(
        shape.equal(PUFF),
        vec3(mix(0.7, 1.05, smoke.r)),
        select(
          misty.or(soot),
          vec3(mix(0.8, 1.05, book.r.div(book.a.max(0.02)).min(1))),
          select(flake, vec3(facing.mul(facing).mul(2).add(0.5)), vec3(1)),
        ),
      ),
    );
  }
  const partMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), partMat, PARTS);
  partMesh.geometry.setAttribute("partLook", partLook);
  partMesh.geometry.setAttribute("partOrigin", partOrigin);
  partMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  partMesh.frustumCulled = false;
  partMesh.layers.set(FLASH);
  const unseen = new THREE.Matrix4().makeScale(0, 0, 0),
    tint = new THREE.Color(0xffffff);
  for (let i = 0; i < PARTS; i++) {
    partMesh.setMatrixAt(i, unseen);
    partMesh.setColorAt(i, tint);
    partLook.setW(i, 1);
  }
  const strikes = scene.getObjectByName("strikes") ?? scene;
  strikes.add(partMesh);
  type Part = {
    what: "dust" | "spark" | "chip" | "blood" | "water";
    at: THREE.Vector3;
    v: THREE.Vector3;
    n: THREE.Vector3;
    age: number;
    span: number;
    from: number;
    to: number;
    drag: number;
    fall: number;
    shape: number;
    peak: number;
    grown: number;
    trail: number;
  };
  const parts: Part[] = Array.from({ length: PARTS }, () => ({
    what: "dust",
    at: new THREE.Vector3(),
    v: new THREE.Vector3(),
    n: new THREE.Vector3(),
    age: 0,
    span: 0,
    from: 0,
    to: 0,
    drag: 0,
    fall: 0,
    shape: PUFF,
    peak: 1,
    grown: 0,
    trail: 0,
  }));
  // `grow`: how much the parts thrown next are grown for their distance (0: by their own distance each frame).
  let nextPart = 0,
    partsLive = 0,
    lit = 1,
    grow = 0;
  // The light where a strike throws its particles, set before it throws them: the sun's when the sun reaches the face.
  const SUNLIT = 1.7,
    SHADE = 0.55,
    sunWay = new THREE.Vector3(),
    sunFrom = [0, 0, 0],
    sunTo = [0, 0, 0];
  let sun: THREE.Object3D | undefined;
  const lightAt = (at: THREE.Vector3, n: THREE.Vector3) => {
    sun ??= scene.getObjectByProperty("isSunLight", true);
    if (!sun) return 1;
    sunWay.copy(sun.position).normalize();
    if (sunWay.dot(n) <= 0) return SHADE;
    for (let k = 0; k < 3; k++)
      sunTo[k] = (sunFrom[k] = at.getComponent(k) + n.getComponent(k) * 0.05) + sunWay.getComponent(k) * 120;
    return blocked(world.boxes, sunFrom, sunTo, world.ground, undefined, world.bodyOnly) ? SHADE : SUNLIT;
  };
  // `from` and `to`: its size across at first and last, m; `fall`: m/s² down (a puff's negative: it drifts up).
  const emit = (
    what: Part["what"],
    at: THREE.Vector3,
    v: THREE.Vector3,
    shape: number,
    colour: number,
    from: number,
    to: number,
    span: number,
    drag: number,
    fall: number,
    peak = 1,
  ) => {
    // A free slot, else the drawn one furthest through its life; one never drawn only when every slot holds one, so no
    // strike goes unseen.
    let i = -1,
      worn = 0;
    for (let n = 0, k = nextPart; n < PARTS; n++, k = (k + 1) % PARTS) {
      const q = parts[k];
      if (q.span <= 0) {
        i = k;
        break;
      }
      if (q.age > 0 && q.age / q.span > worn) {
        worn = q.age / q.span;
        i = k;
      }
    }
    if (i < 0) i = nextPart;
    nextPart = (i + 1) % PARTS;
    const p = parts[i];
    p.what = what;
    p.age = 0;
    p.span = span;
    p.from = from;
    p.to = to;
    p.drag = drag;
    p.fall = fall;
    p.shape = shape;
    p.peak = peak;
    p.grown = grow;
    p.at.copy(at);
    p.v.copy(v);
    partMesh.setColorAt(i, shape === SPARK ? tint.set(colour) : tint.set(colour).multiplyScalar(lit));
    partMesh.instanceColor!.needsUpdate = true;
    partLook.setY(i, shape + 0.99 * rnd());
    partsLive++;
    return p;
  };
  // What a strike throws off each material: puffs of dust (colour, size first and last, m, life, s) and chips (colour,
  // size, count); metal's is its own (clang). Earth's puff the widest, so a hit in the dirt reads at 30 m.
  type Throw = {
    puffs: number;
    puff: number;
    from: number;
    to: number;
    life: number;
    chips: number;
    chip: number;
    bit: number;
  };
  const stony = (puff: number, chip: number, puffs = 3): Throw => ({
    puffs,
    puff,
    from: 0.12,
    to: 0.6,
    life: 0.42,
    chips: 6,
    chip,
    bit: 0.022,
  });
  const THROWS: Record<Exclude<Material, "sheet_metal" | "plate_metal">, Throw> = {
    concrete: stony(0xd8d4cc, 0x8a867e),
    stone: stony(0xd0ccc4, 0x7c766c),
    brick: stony(0xecc8b0, 0xc06a48, 4),
    plaster: stony(0xf0ece4, 0xb8b0a0),
    glass: stony(0xd8dee2, 0xe8f0f4, 1),
    wood: { puffs: 2, puff: 0xe4d4b4, from: 0.1, to: 0.42, life: 0.3, chips: 10, chip: 0xd8b07a, bit: 0.03 },
    earth: { puffs: 3, puff: 0xbcac90, from: 0.2, to: 1, life: 0.36, chips: 6, chip: 0x3e3020, bit: 0.03 },
    foliage: { puffs: 2, puff: 0xc8c0a8, from: 0.15, to: 0.8, life: 0.33, chips: 8, chip: 0x4a5a2a, bit: 0.026 },
    fabric: { puffs: 2, puff: 0xc8c0b0, from: 0.06, to: 0.3, life: 0.3, chips: 0, chip: 0, bit: 0 },
  };
  // Scratch for the per-tick and per-frame work: one set per caller, none kept past the call.
  const jitter = new THREE.Vector3(),
    ahead = new THREE.Vector3(),
    UP = new THREE.Vector3(0, 1, 0);
  const eyeXyz = [0, 0, 0],
    wayXyz = [0, 0, 0];
  const before = new THREE.Vector3(),
    end = new THREE.Vector3(),
    tail = new THREE.Vector3(),
    normal = new THREE.Vector3(),
    onto = new THREE.Vector3();
  const camQ = new THREE.Quaternion(),
    partQ = new THREE.Quaternion(),
    partM = new THREE.Matrix4(),
    partS = new THREE.Vector3(),
    partX = new THREE.Vector3(),
    partY = new THREE.Vector3(),
    partZ = new THREE.Vector3(),
    partAt = new THREE.Vector3();
  // The main camera's view height a metre off.
  let viewSpan = 1.4;
  // Seeded, so a stepped strip repeats.
  const strikeAt = new THREE.Vector3(),
    viewAt = new THREE.Vector3(),
    fling = new THREE.Vector3(),
    faceX = new THREE.Vector3(),
    faceY = new THREE.Vector3();
  let rolled = 0x9e3779b9;
  const rnd = () => unit((rolled = (rolled + STEP) | 0));
  const spread = (k: number, lift = 0) => jitter.set((rnd() - 0.5) * k, (rnd() - 0.5) * k + lift, (rnd() - 0.5) * k);
  // Off the face `n` (faceX and faceY across it) at `a` round it, `off` of its speed straight out.
  const away = (n: THREE.Vector3, a: number, off: number, speed: number) => {
    const side = Math.sqrt(1 - off * off);
    return fling
      .copy(n)
      .multiplyScalar(off)
      .addScaledVector(faceX, Math.cos(a) * side)
      .addScaledVector(faceY, Math.sin(a) * side)
      .multiplyScalar(speed);
  };
  // What a round throws off metal at `at` facing `n`: two or three sparks, black flakes of paint, and thin dark smoke that
  // gathers about the hits under a burst. Drawn from the place struck and all that was thrown before, so no two strikes
  // match, the first included; a page stepped the same way repeats exactly, but the death cam's shot throws another.
  const clang = (at: THREE.Vector3, n: THREE.Vector3) => {
    lit = lightAt(at, n);
    rolled ^=
      Math.imul(Math.round(at.x * 1e4), 0x9e3779b1) ^
      Math.imul(Math.round(at.y * 1e4), 0x85ebca6b) ^
      Math.imul(Math.round(at.z * 1e4), 0xc2b2ae35);
    faceX
      .set(Math.abs(n.y) > 0.9 ? 1 : 0, Math.abs(n.y) > 0.9 ? 0 : 1, 0)
      .cross(n)
      .normalize();
    faceY.crossVectors(n, faceX);
    // Out from the wall and up only, by a few centimetres: it stays about its hit.
    fling.copy(n).multiplyScalar(0.12).y += 0.12;
    emit(
      "dust",
      strikeAt.copy(at).addScaledVector(n, 0.03),
      fling,
      SOOT,
      0x2a2724,
      0.24,
      0.4 + 0.05 * rnd(),
      0.7 + 0.3 * rnd(),
      3,
      -0.2,
      0.55,
    );
    for (let i = 3 + Math.floor(3 * rnd()); i > 0; i--) {
      // Few are big.
      const size = 0.013 + 0.04 * rnd() ** 2;
      away(n, 2 * Math.PI * rnd(), 0.2 + 0.3 * rnd(), 0.6 + 2 * rnd()).y += 0.6;
      emit("chip", at, fling, FLAKE, 0x16130f, size, size, 0.45 + 0.35 * rnd(), 0.5, 9.8);
    }
    // The first goes fast and wide, up between a crosshair's arms and clear of the sight below; each other well round from the last.
    let a = Math.PI * (rnd() < 0.5 ? 0.25 : 0.75) + 0.6 * (rnd() - 0.5);
    for (let i = 2 + Math.floor(2 * rnd()), k = 0; k < i; k++, a += 1 + 1.6 * rnd())
      emit(
        "spark",
        at,
        k ? away(n, a, 0.4 + 0.45 * rnd(), 2.5 + 3.5 * rnd()) : away(n, a, 0.4 + 0.2 * rnd(), 4.5 + 1.5 * rnd()),
        SPARK,
        0xffd8a0,
        SPARK_ACROSS,
        SPARK_ACROSS,
        0.085 + 0.055 * rnd(),
        5,
        4,
      ).trail = SPARK_TRAIL * (0.4 + 0.6 * rnd());
  };
  // Dust and chips thrown off a face of `material` at `at` facing `n`.
  const burst = (at: THREE.Vector3, n: THREE.Vector3, material: number) => {
    const m = MATERIALS[material];
    if (m === "sheet_metal" || m === "plate_metal") {
      clang(at, n);
      return;
    }
    const t = THROWS[m] ?? THROWS.concrete;
    lit = lightAt(at, n);
    // Near, a puff is smaller and quicker, so what it was thrown off shows again within a tenth of a second at 5 m.
    const near = Math.min(1, Math.max(0.35, viewAt.distanceTo(at) / 20)),
      small = 0.5 + 0.5 * near;
    // A puff starts sitting on the face, not centred in it: seen along the ground from afar, half of one would be under it.
    strikeAt.copy(at).addScaledVector(n, 0.04 + t.from * small * 0.5);
    // One heading for the strike's puffs, each a little off it, so they grow as one cloud rather than several.
    const out = 1.5 + 2 * rnd(),
      { x: ox, y: oy, z: oz } = spread(1.2, 0.3);
    for (let i = 0; i < t.puffs; i++) {
      const s = 0.8 + 0.4 * rnd();
      emit(
        "dust",
        strikeAt,
        fling
          .copy(n)
          .multiplyScalar(out * (0.8 + 0.4 * rnd()))
          .add(spread(0.4))
          .add(jitter.set(ox, oy, oz)),
        PUFF,
        t.puff,
        t.from * s * small,
        t.to * s * small,
        t.life * near * (0.85 + 0.3 * rnd()),
        6,
        -0.6,
      );
    }
    for (let i = 0; i < t.chips; i++)
      emit(
        "dust",
        at,
        fling
          .copy(n)
          .multiplyScalar(2 + 4 * rnd())
          .add(spread(3.5, 1)),
        CHIP,
        t.chip,
        t.bit * (0.6 + 0.8 * rnd()),
        0,
        0.3 + 0.2 * rnd(),
        0.5,
        9.8,
      );
  };
  // A splash where a round going along `dir` and stopped at `at` under the water broke its surface: a column thrown up
  // and falling back, a crown of spray and drops round it, froth on the water and a ring spreading from it.
  const splash = (at: THREE.Vector3, dir: THREE.Vector3) => {
    // Back along its line to the surface; only a level or rising round, which cannot have come down through it, is not.
    const top = waterTop(world.terrain, at.x, at.z),
      s = dir.y < 0 ? (top - at.y) / dir.y : 0;
    strikeAt.copy(at).addScaledVector(dir, s).setY(top);
    lit = lightAt(strikeAt, UP);
    // Near, smaller and quicker, as a strike's puff, so what lies past it shows again soon.
    const d = viewAt.distanceTo(strikeAt),
      near = Math.min(1, Math.max(0.35, d / 20)),
      small = 0.5 + 0.5 * near;
    // Where the near splash would stand under a fortieth of the picture's height its strands average away to a grey blob:
    // a far splash is a bold column of jets and a wide ring tipped to the eye, sized to read on screen.
    if (0.5 / (d * viewSpan) < 0.025) {
      const tall = 1.2;
      grow = Math.max(1, (0.05 * d * viewSpan) / tall);
      for (let i = 0; i < 2; i++) {
        const h = tall * (i ? 0.6 : 1.2) * (0.85 + 0.3 * rnd());
        emit(
          "water",
          strikeAt,
          fling.set(0, 0, 0),
          COLUMN,
          0xf4f6f8,
          (i ? 0.55 : 0.42) * tall,
          h,
          (i ? 0.45 : 0.6) + 0.1 * rnd(),
          0,
          0,
          1,
        );
      }
      emit(
        "water",
        strikeAt.setY(top + 0.01),
        fling.set(0, 0, 0),
        FOAM,
        0xf4f6f8,
        0.3 * tall,
        0.9 * tall,
        1.1,
        0,
        0,
        0.9,
      ).n.copy(UP);
      // The ring narrows with distance: `tall` grows with it to hold the column's size on screen, a ring wider than it reads as a smear.
      emit(
        "water",
        strikeAt.setY(top + 0.01),
        fling.set(0, 0, 0),
        RING,
        0xeef4f4,
        0.3 * tall,
        Math.min(1.8, 0.6 + 60 / d) * tall,
        1,
        0,
        0,
        1.5,
      ).n.copy(UP);
      grow = 0;
      return;
    }
    const high = (0.7 + 0.6 * rnd()) * small,
      wide = (0.35 + 0.2 * near) * small;
    emit("water", strikeAt, fling.set(0, 0, 0), COLUMN, 0xf4f6f8, wide, high, 0.45 + 0.15 * rnd(), 0, 0, 1);
    if (rnd() < 0.5)
      emit(
        "water",
        fling
          .copy(strikeAt)
          .add(spread(0.25 * small))
          .setY(top),
        jitter.set(0, 0, 0),
        COLUMN,
        0xf4f6f8,
        0.7 * wide,
        0.55 * high,
        0.35 + 0.1 * rnd(),
        0,
        0,
        0.8,
      );
    // The crown: sheets of spray thrown out all round at 35 to 55° off upright. Without drag, so each is gone as it falls back.
    const crown = 6 + Math.floor(4 * rnd()),
      turn = 2 * Math.PI * rnd();
    for (let i = 0; i < crown; i++) {
      const a = turn + ((i + 0.6 * rnd()) * 2 * Math.PI) / crown,
        out = (0.9 + 0.9 * rnd()) * small,
        up = (1.6 + rnd()) * small,
        g = 4.9 + 4.9 * rnd();
      emit(
        "water",
        strikeAt,
        fling.set(Math.cos(a) * out, up, Math.sin(a) * out),
        SPRAY,
        0xeef2f4,
        0.12 * small,
        (0.45 + 0.25 * rnd()) * small,
        Math.min((0.4 + 0.25 * rnd()) * (0.6 + 0.4 * near), (2 * up) / g),
        0,
        g,
        1,
      );
    }
    // Drops: every other one up the column, the rest flung out with the crown.
    for (let i = 0; i < 18; i++) {
      const a = 2 * Math.PI * rnd(),
        out = i % 2 ? 1 + 1.5 * rnd() : 0.25 * rnd(),
        up = i % 2 ? 1.8 + 1.4 * rnd() : 2.2 + 2.4 * rnd() ** 2;
      emit(
        "water",
        strikeAt,
        fling.set(Math.cos(a) * out, up, Math.sin(a) * out),
        DROP,
        0xf2f6f8,
        0.04 + 0.03 * rnd(),
        0,
        (2 * up) / 9.8,
        0,
        9.8,
      );
    }
    // The mist short and low, so nothing of the splash drifts up over the crosshair after the spray has fallen.
    for (let i = 0; i < 2; i++) {
      const up = spread(0.4, 0.3 + 0.3 * rnd());
      emit("water", strikeAt, up, MIST, 0xe8ecee, 0.12 * small, 0.4 * small, 0.35 + 0.15 * rnd(), 4, 2, 0.2);
    }
    emit(
      "water",
      strikeAt.setY(top + 0.01),
      fling.set(0, 0, 0),
      FOAM,
      0xf4f6f8,
      0.15 * small,
      0.6 * small,
      0.9,
      0,
      0,
      0.85,
    ).n.copy(UP);
    emit(
      "water",
      strikeAt.setY(top + 0.01),
      fling.set(0, 0, 0),
      RING,
      0xeef4f4,
      0.1,
      1.3 * small,
      0.8,
      0,
      0,
      0.8,
    ).n.copy(UP);
  };
  // Blood off a struck body at `at` (surface normal `n`), and a splash on the ground behind it along `along`, the
  // bullet's level path: further back and wider the harder the hit.
  const bleed = (at: THREE.Vector3, n: THREE.Vector3, along: THREE.Vector3, damage: number) => {
    lit = lightAt(at, n);
    if (!underWater(at))
      for (let i = 0; i < 9; i++)
        emit(
          "blood",
          at,
          fling
            .copy(n)
            .multiplyScalar(1 + rnd())
            .add(spread(1.5, 0.3)),
          CHIP,
          0x7a0a0a,
          0.02 + 0.01 * rnd(),
          0,
          0.45,
          0.5,
          9.8,
        );
    const back = 0.5 + Math.random() * 1.2;
    const sx = at.x + along.x * back + (Math.random() - 0.5) * 0.4,
      sz = at.z + along.z * back + (Math.random() - 0.5) * 0.4;
    if (underWater(splatAt.set(sx, floorAt(sx, sz), sz))) return;
    const splat = splats[nextSplat++ % splats.length];
    groundNormal(sx, sz, splatN);
    splat.position.set(sx, floorAt(sx, sz), sz).addScaledVector(splatN, 0.012 + (nextSplat % 7) * 0.0004);
    splat.quaternion.setFromUnitVectors(Z, splatN).multiply(splatSpin.setFromAxisAngle(Z, Math.random() * Math.PI));
    splat.scale.set(0.5 + Math.random() * 0.9 + damage * 0.01, 0.4 + Math.random() * 0.6, 1);
    splat.visible = true;
  };
  // A spot facing down the shot from just past the muzzle: it lights the world ahead and nothing behind it, so the
  // shooter's own gun, hands and body (a hand's width from it in first person) stay as the sun leaves them.
  // Always in the scene, dark between shots: showing or hiding a light changes the light set,
  // and every lit object in view is then rebuilt by the renderer (about 180 ms a shot measured).
  const flash = new THREE.SpotLight(0xffc880, 0, 9, 1.3, 0.6, 2),
    FLASH_OUT = 0.1,
    FLASH_LIGHT = 3;
  // Lit by a shot since the last frame: it is drawn at full light once before it fades, however long that frame.
  let flashFresh = false;
  scene.add(flash, flash.target);
  const aimFlash = (at: THREE.Vector3, dir: THREE.Vector3) => {
    flash.position.copy(at).addScaledVector(dir, FLASH_OUT);
    flash.target.position.copy(flash.position).add(dir);
  };

  // Screen furniture: crosshair, hit marker, blocked mark.
  const ui = document.createElement("div");
  ui.style.cssText = "position:fixed;inset:0;pointer-events:none;color:#f2f4f6";
  // The aim fades the lines alone: the hit marker shares their centre and must show through the sights. The lines'
  // look is the settings' (settingsMenu paints it).
  ui.innerHTML = `<div id="hf-cross" style="position:absolute;left:50%;top:50%;width:0;height:0"><span id="hf-lines" style="position:absolute;left:0;top:0">
    ${"<i></i>".repeat(CROSS_PARTS)}</span>
    <b id="hf-mark" style="position:absolute;left:-12px;top:-12px;width:24px;height:24px;opacity:0;background:
      linear-gradient(45deg,transparent 46%,currentColor 46% 54%,transparent 54%),linear-gradient(-45deg,transparent 46%,currentColor 46% 54%,transparent 54%);
      -webkit-mask:radial-gradient(circle,transparent 5px,#000 6px);mask:radial-gradient(circle,transparent 5px,#000 6px)"></b>
    <svg id="hf-block" viewBox="-16 -18 32 36" style="position:absolute;left:-16px;top:-18px;width:32px;height:36px;opacity:0;fill:none;stroke-width:2.5;stroke-linejoin:round;filter:drop-shadow(0 0 1px #000)"><path d="M0-15 12-11V0C12 7 7 12 0 15-7 12-12 7-12 0V-11Z"/></svg></div>`;
  document.body.append(ui);
  const cross = ui.querySelector<HTMLElement>("#hf-lines")!.style,
    mark = ui.querySelector<HTMLElement>("#hf-mark")!,
    stopped = ui.querySelector<SVGElement>("#hf-block")!;
  let markLife = 0,
    blockLife = 0;
  // What the page last showed: an unchanged value is not written again (each write makes a string).
  const shown = { mark: NaN, block: NaN };

  // The flash at the muzzle, one draw: a soft star across the shot for head-on, three crossed blades along it for side-on.
  // A small white-hot core going orange to its tips, which fade out at uneven lengths that change with each shot's seed.
  // Its own falloff is its glow: the bloom never sees it, so every preset softens it alike.
  const seed = uniform(0).onObjectUpdate(({ object }) => (object as THREE.Object3D).userData.seed as number);
  const hash = (n: THREE.Node<"float">) => fract(sin(n.mul(12.9898)).mul(43758.5453));
  const core = vec3(15, 10.5, 5.5),
    edge = vec3(4, 1.4, 0.3);
  // The player's own seen in first person (userData.hot) is whiter: where it is hot its colour goes to grey of the same
  // brightness, so its size on screen stays put and only the tips, where heat is near 0, keep their orange.
  const hot = uniform(0).onObjectUpdate(({ object }) => ((object as THREE.Object3D).userData.hot as number) ?? 0);
  const head = (() => {
    const p = uv().mul(2).sub(1),
      r = length(p);
    const seg = atan(p.y, p.x)
        .mul(5 / (2 * Math.PI))
        .add(seed.mul(5)),
      ray = floor(seg.add(0.5));
    const reach = hash(ray.add(seed.mul(17)))
      .mul(0.5)
      .add(0.45);
    const side = abs(seg.sub(ray))
      .mul((2 * Math.PI) / 5)
      .mul(r)
      .div(0.05);
    const core = exp(r.mul(r).div(-0.05));
    return {
      light: core.add(
        exp(side.mul(side).negate())
          .mul(pow(clamp(r.div(reach).oneMinus(), 0, 1), 2))
          .mul(0.9),
      ),
      heat: core,
    };
  })();
  const blade = (() => {
    const bx = uv().x.sub(2),
      k = floor(bx.div(2)),
      x = bx.sub(k.mul(2)).mul(2).sub(1),
      v = uv().y;
    const s = clamp(
      v.div(
        hash(k.mul(3.1).add(seed.mul(11)))
          .mul(0.5)
          .add(0.5),
      ),
      0,
      1,
    );
    const across = exp(x.mul(x).negate().div(s.mul(-0.75).add(1).mul(0.22).add(0.04)));
    return {
      light: smoothstep(0, 0.06, v).mul(pow(s.oneMinus(), 1.5)).mul(across).mul(0.8),
      heat: exp(v.mul(v).div(-0.03)).mul(across),
    };
  })();
  const isBlade = uv().x.greaterThan(1.5);
  const fire = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  const heat = clamp(select(isBlade, blade.heat, head.heat), 0, 1),
    fireHue = mix(edge, core, heat);
  const whiter = mix(
    fireHue,
    vec3(fireHue.dot(vec3(0.2126, 0.7152, 0.0722))),
    clamp(heat.mul(4), 0, 1).mul(hot).mul(0.85),
  );
  fire.colorNode = whiter.mul(select(isBlade, blade.light, head.light)).div(FLASH_RANGE);
  // The engine's flash scene when there is one (tests have none): its pass draws only while one of these is alive.
  const flashes = scene.getObjectByName("flashes") ?? scene;
  // Blade i's u runs from 2 + 2i, so the shader tells the parts apart and gives each blade its own length.
  const blades = [0, 1, 2].map((i) => {
    const b = new THREE.PlaneGeometry(0.05, 0.28)
        .translate(0, 0.13, 0)
        .rotateX(Math.PI / 2)
        .rotateZ((i * Math.PI) / 3),
      u = b.attributes.uv;
    for (let j = 0; j < u.count; j++) u.setX(j, u.getX(j) + 2 + 2 * i);
    return b;
  });
  const burstGeo = mergeGeometries([...blades, new THREE.PlaneGeometry(0.18, 0.18)]);
  const makeBurst = (name: string) => {
    const g = new THREE.Group();
    const m = new THREE.Mesh(burstGeo, fire);
    // Drawn by the engine's flash pass after the anti-aliasing, not with the scene.
    m.layers.set(FLASH);
    g.add(m);
    g.name = name;
    flashes.add(g);
    return g;
  };
  const FLASH_NEAR = 4.5;
  const burstAt = makeBurst("flash:own");
  burstAt.visible = false;
  // Other players' flashes, reused oldest first: one lasts FLASH_S, so six shooters can fire inside one flash's life and
  // all show (a seventh cuts the oldest short). Always in the scene and visible: one not in use is parked, under the
  // ground at zero scale (a visibility change rebuilds pipelines).
  // `barrel`: the muzzle one follows, none once let go; `dir`, `far` and `size`: its shot's way, how much it is grown for its
  // distance and its size before that; `looked`: where its muzzle was when last looked at for cover.
  const theirs = Array.from({ length: 6 }, () => ({
    g: makeBurst("flash:other"),
    life: 0,
    barrel: null as THREE.Object3D | null,
    dir: new THREE.Vector3(),
    far: 1,
    size: 1,
    looked: new THREE.Vector3(),
  }));
  let nextTheirs = 0;
  let burstLife = 0;
  // A flash not yet drawn outlives its first frame however long that frame was: at 20 frames a second it would be spent unseen.
  const spend = (life: number, dt: number) => (life === FLASH_S ? Math.max(life - dt, 1e-4) : life - dt);
  const ears = new THREE.Vector3();
  const covered = (at: THREE.Vector3) =>
    blocked(world.boxes, ears.toArray(eyeXyz), at.toArray(wayXyz), world.ground, world.capsules, world.bodyOnly);
  // Another's flash, its muzzle at `at`: it stands as far ahead of it as it is grown, or a far gun's coarser model hid it on low.
  const placeTheirs = (t: (typeof theirs)[number], at: THREE.Vector3) => {
    t.g.position.copy(at).addScaledVector(t.dir, 0.04 * (t.far - 1));
    t.g.scale.setScalar(t.size * t.far);
  };
  // Whether the gun `barrel` is on is still in hand: drawn, on a body in the scene and alive (onlinePlay.ts sceneBodies' pose).
  const inHand = (barrel: THREE.Object3D) => {
    let o = barrel;
    for (; o.parent && o.parent !== scene; o = o.parent) if (!o.visible) return false;
    return o.parent === scene && o.visible && !(o.userData.pose?.flags & FLAGS.dead);
  };
  // A look for cover goes through every box of the world: one each COVER_STEP m the muzzle moves, not each frame.
  const COVER_STEP = 0.25,
    barrelAt = new THREE.Vector3();
  const followTheirs = (t: (typeof theirs)[number]) => {
    if (!t.barrel) return;
    if (!inHand(t.barrel)) {
      t.barrel = null;
      return;
    }
    t.barrel.getWorldPosition(barrelAt);
    if (t.far > 1 && barrelAt.distanceTo(t.looked) > COVER_STEP) {
      t.looked.copy(barrelAt);
      if (covered(barrelAt)) t.far = 1;
    }
    placeTheirs(t, barrelAt);
  };
  // Spent cases: thrown out to the right, tumbling, bouncing once or twice, the oldest reused.
  const brass = new THREE.MeshStandardMaterial({ color: 0xe0ba70, roughness: 0.2, metalness: 1, vertexColors: true });
  const rifleCase = spentCase("rifle"),
    pistolCase = spentCase("pistol");
  const cases = Array.from({ length: 24 }, (_, i) => {
    // Some of each, so the warm-up sends both.
    const mesh: THREE.Mesh = new THREE.Mesh(i % 2 ? pistolCase : rifleCase, brass);
    drawOver(mesh, false);
    mesh.name = "case";
    mesh.visible = false;
    scene.add(mesh);
    // `radius`: its own at full size, m. `lying`: the seconds left of its turn onto its side, 0 once it lies, none while it
    // tumbles; `flat` is the pose it turns to.
    return {
      mesh,
      v: new THREE.Vector3(),
      spin: new THREE.Vector3(),
      life: 0,
      k: 1,
      long: 1,
      wide: 1,
      radius: 0,
      lying: null as number | null,
      flat: new THREE.Quaternion(),
    };
  });
  const scaleCase = (c: (typeof cases)[number], k: number) => {
    c.k = k;
    c.mesh.scale.set(c.wide * k, c.long * k, c.wide * k);
  };
  let nextCase = 0;
  // What a case strikes: the world's boxes, but those only bodies meet, then the ground.
  const caseIn = boxStep(world.boxes, world.bodyOnly),
    caseStep = caseIn.step,
    caseWas = new THREE.Vector3(),
    caseFace = new THREE.Vector3(),
    caseSlope = new THREE.Vector3();
  // Over its last bounce a case turns the shortest way onto its side on the face it struck, which `n` faces from, and keeps
  // its heading; LIE_S at the least, or one that never bounced would snap over.
  const LIE_S = 0.08,
    CASE_BOUNCES = 0.6,
    caseLong = new THREE.Vector3(),
    caseFlat = new THREE.Vector3(),
    caseTurn = new THREE.Quaternion();
  const lieDown = (c: (typeof cases)[number], n: THREE.Vector3) => {
    caseLong.copy(UP).applyQuaternion(c.mesh.quaternion);
    caseFlat.copy(caseLong).projectOnPlane(n);
    if (caseFlat.lengthSq() < 1e-6) caseFlat.set(1, 0, 0).projectOnPlane(n);
    c.flat.setFromUnitVectors(caseLong, caseFlat.normalize()).multiply(c.mesh.quaternion);
    c.lying = Math.max(LIE_S, (2 * c.v.y) / 9.8);
  };
  // Turned off the face it struck, keeping a third of its speed; too slow to bounce, it lies on a floor and slides along a
  // wall or ceiling. `lies`: the way a floor's true slope faces, where that is not `n`.
  const bounce = (c: (typeof cases)[number], n: THREE.Vector3, lies = n) => {
    const into = c.v.dot(n),
      floor = n.y > 0.5;
    if (into >= 0) return;
    if (into < -CASE_BOUNCES) {
      c.v.addScaledVector(n, -2 * into).multiplyScalar(0.35);
      c.spin.multiplyScalar(0.5);
      if (floor && c.v.y <= CASE_BOUNCES) lieDown(c, lies);
      else c.lying = null;
    } else if (floor) {
      c.v.set(0, 0, 0);
      c.spin.set(0, 0, 0);
      if (c.lying === null) lieDown(c, lies);
    } else c.v.addScaledVector(n, -into);
  };
  const PARKED = -1000;
  // Every effect piece drawn under the ground for the first frames, the strike particles in place: shaders, pipelines and
  // each piece's render object are made then, not on the shots that first use them.
  scene.add(holeMesh);
  const pooled = () => [...splats, ...cases.map((c) => c.mesh)];
  for (const m of pooled()) Object.assign(m, { visible: true, frustumCulled: false }).position.y = PARKED;
  for (const m of [...burstAt.children, ...theirs.flatMap((t) => t.g.children)]) m.frustumCulled = false;
  Object.assign(burstAt, { visible: true }).position.y = PARKED;
  const park = (g: THREE.Object3D) => {
    g.position.y = PARKED;
    g.scale.setScalar(0);
  };
  const letGo = (t: (typeof theirs)[number]) => {
    t.life = 0;
    t.barrel = null;
    park(t.g);
  };
  theirs.forEach(letGo);
  // A piece a real effect has used meanwhile has left PARKED: the warm-up no longer touches it.
  const parked = (m: THREE.Object3D) => m.position.y === PARKED;
  let warming = 4;
  // A hole where a bullet going along `dir` met something of `material` at `at` (the rules' surface, facing `n`), laid on
  // the drawn surface nearest it (within 25 cm of a box, a few cm of the ground; 'drawn' is already on it), else where
  // the rules have it on hidden earth boxes, which stand in for land drawn by the hills. None on any other box with
  // nothing drawn near, whose face can run past what is drawn (a wall's end), nor beside a tree or rock ('tree').
  const spot = new THREE.Vector3(),
    face = new THREE.Vector3(),
    along = new THREE.Vector3(),
    across = new THREE.Vector3(),
    basis = new THREE.Matrix4(),
    rimAt = new THREE.Vector3(),
    down = new THREE.Vector3();
  // Whether a mark `s` across lies on the drawn surface: its rim, where its cut-out reaches (fit's, of its width; drawn
  // out along its length by its stretch): at eight points, each near its own plane (a corrugated sheet's ribs are within
  // it; a plank's brace, standing a few cm proud of the boards, is not); at 64, the drawn surface turned its way nearest
  // its plane lies within 3 cm of it, whatever stands further out. Eight let a rim hang past an edge between two.
  const RIM = Array.from({ length: 128 }, (_, k) => (k % 2 ? Math.sin : Math.cos)(((k >> 1) * Math.PI) / 32)),
    fit = { stretch: 1, off: 0, behind: 0, reach: 0, haze: 0, metal: false };
  // The points in the order tried, which changes only the cost: the eight first, then the one that failed the last size.
  const TRIED = Array.from({ length: 64 }, (_, i) =>
    i < 8 ? i * 16 : (((i - 8) / 7) | 0) * 16 + 2 * (((i - 8) % 7) + 1),
  );
  let failed = -1;
  // The haze round a metal mark's body may cross a fold but not hang past an edge: 16 points,
  // far enough out that the straight lines between them clear it, or all 64 once a try has failed, from where it failed.
  let onHaze = false;
  const hazeLies = (s: number, first: number) => {
    const clear = first < 0 ? 1.02 : 1;
    onHaze = true;
    for (let i = 0; i < 128; i += first < 0 ? 8 : 2) {
      const k = (i + Math.max(first, 0)) % 128;
      failed = k;
      rimAt
        .copy(spot)
        .addScaledVector(along, RIM[k] * s * fit.stretch * fit.haze * clear)
        .addScaledVector(across, RIM[k + 1] * s * fit.haze * clear);
      if (!ontoDrawn(rimAt, down.copy(face).negate(), 0.03, 0.03, 0.03) || drawnHit.n.dot(face) <= 0.5) return false;
    }
    onHaze = false;
    return true;
  };
  const fits = (s: number) => {
    // Whichever of the two rims the last try failed on is tried first: only the cost changes.
    const first = failed,
      hazeFirst = fit.metal && first >= 0 && onHaze;
    if (hazeFirst && !hazeLies(s, first)) return false;
    onHaze = false;
    for (let i = -1; i < 64; i++) {
      const k = i < 0 ? first : TRIED[i];
      if (k < 0 || (i >= 0 && (k === first || (fit.metal && k % 4)))) continue;
      failed = k;
      rimAt
        .copy(spot)
        .addScaledVector(along, RIM[k] * s * fit.stretch * fit.reach)
        .addScaledVector(across, RIM[k + 1] * s * fit.reach);
      if (k % 16 && !fit.metal) {
        if (!ontoDrawn(rimAt, down.copy(face).negate(), 0.03, 0.03, 0.03) || drawnHit.n.dot(face) <= 0.5) return false;
        continue;
      }
      // Met from 4 cm out, so a brace standing over the rim is what is met. `off` holds what stands proud of the face; a
      // surface turning away from it (a trunk's next facet) may fall up to 2 cm behind. Metal's whole rim is held to its face.
      rimAt.addScaledVector(face, 0.04);
      if (!ontoDrawn(rimAt, down.copy(face).negate(), 0, 0.08, 0) || drawnHit.n.dot(face) <= 0.5) return false;
      const behind = rimAt.sub(drawnHit.at).dot(face) - 0.04;
      if (behind <= -fit.off || behind >= fit.behind) return false;
    }
    if (fit.metal && !hazeFirst && !hazeLies(s, first)) return false;
    return true;
  };
  // As it fits, a metal mark slid away from whatever edge its rim meets: a face a mark wide still takes it whole.
  const slidFrom = new THREE.Vector3();
  const lay = (s: number) => {
    if (fits(s)) return true;
    if (!fit.metal) return false;
    slidFrom.copy(spot);
    for (let k = 0; k < 6; k++) {
      spot.addScaledVector(along, -RIM[failed] * 0.004).addScaledVector(across, -RIM[failed + 1] * 0.004);
      // Back where it started: between two edges, with no room either way.
      const slid = spot.distanceTo(slidFrom);
      if (slid > METAL_SLIDE || slid < 0.001) break;
      if (fits(s)) return true;
    }
    spot.copy(slidFrom);
    return false;
  };
  // Which mark a round leaves in metal at `spot`.
  const metalLook = (slant: number) => {
    if (slant < GOUGE_UNDER) return GOUGE;
    const pick = Math.sin(spot.x * 57.31 + spot.y * 91.73 + spot.z * 73.13) * 24634.6345;
    const again = holeKept.some(
      (k) => k.on && (k.look === 2 || k.look === DENT) && k.at.distanceToSquared(spot) < TORN_NEAR * TORN_NEAR,
    );
    return frac(pick) < (again ? 0.25 : 0.5) ? DENT : 2;
  };
  // The mark being laid. `turn` is markOf's: a gouge's deep end is always the far one, so its half turn mirrors it.
  const laying = { look: 0, variant: 0, turn: 0, mirrored: false, stretch: 1, size: 0 };
  const dress = (look: number, slant: number, dir: THREE.Vector3) => {
    // From the strike's own place, so the same shot leaves the same hole every run, and unlike the marks of its look round it.
    nearMarks.length = 0;
    for (const k of holeKept)
      if (k.on && k.look === look && k.at.distanceToSquared(spot) < NEAR_MARK * NEAR_MARK) nearMarks.push(k);
    // A glancing round skids: the mark drawn out along its path over the face, up to 1.8 times; square on, turned at random.
    // Earth is thrown up, not scored: a long smear of it reads as a shape lying on the grass.
    const metal = look === 2 || look === DENT || look === GOUGE,
      skid =
        look === GOUGE
          ? Math.min(2.1, 1 / slant)
          : Math.min(look === 3 ? 1.3 : metal ? 1.25 : 1.8, 1 / Math.max(slant, 0.4));
    along.copy(dir).addScaledVector(face, -dir.dot(face));
    const glancing = skid > 1.15 && along.lengthSq() > 1e-8,
      { seed, variant, turn } = markOf(spot, nearMarks, picked, glancing);
    holeSpin.setFromAxisAngle(holeZ, look === GOUGE ? 0 : turn);
    if (glancing)
      holeQ
        .setFromRotationMatrix(basis.makeBasis(along.normalize(), across.crossVectors(face, along), face))
        .multiply(holeSpin);
    else holeQ.setFromUnitVectors(holeZ, face).multiply(holeSpin);
    along.set(1, 0, 0).applyQuaternion(holeQ);
    across.crossVectors(face, along);
    const spread = metal ? METAL_SPREAD : HOLE_SPREAD;
    laying.look = look;
    laying.variant = variant;
    laying.turn = turn;
    laying.mirrored = look === GOUGE && turn > 0;
    // Brick breaks out unevenly: a crater drawn out up to 1.4 times along its turn, so no two read as the same disc.
    fit.stretch = laying.stretch = skid * (look === 4 && !glancing ? 1 + 0.4 * frac(seed * 3.31) : 1);
    laying.size = HOLE_SIZE * MARKS[look].size * (1 - spread + 2 * spread * frac(seed * 7.13));
    fit.metal = metal;
    fit.off = metal ? METAL_FLAT : look === 1 ? 0.006 : 0.02;
    fit.behind = metal ? METAL_FALL : 0.02;
    fit.haze = HOLE_REACH[look][variant];
    fit.reach = metal ? BODY_REACH[look][variant] : fit.haze;
  };
  // A metal mark at its size, else a gouge cut short, then smaller, else a round mark, down to METAL_LEAST; else the least across a fold.
  const layMetal = (dir: THREE.Vector3) => {
    const shrunk = () => {
      while (laying.size > METAL_LEAST) {
        laying.size = Math.max(METAL_LEAST, laying.size * 0.75);
        if (lay(laying.size)) return true;
      }
      return false;
    };
    if (lay(laying.size)) return true;
    if (laying.look === GOUGE) {
      fit.stretch = laying.stretch = Math.min(1.3, laying.stretch);
      if (lay(laying.size) || shrunk()) return true;
      dress(metalLook(1), 1, dir);
      failed = -1;
    }
    if (shrunk()) return true;
    fit.off = 0.03;
    fit.behind = FOLD_FALL;
    return lay(laying.size);
  };
  const hole = (
    at: THREE.Vector3,
    n: THREE.Vector3,
    dir: THREE.Vector3,
    material: number,
    b: Flying,
    on: "box" | "tree" | "drawn" | "ground",
    box?: Box,
  ) => {
    if (UNMARKED.includes(material) || !b.marks) return;
    let drawnLook = on === "drawn" ? drawnHit.look : -1,
      laid = on === "drawn";
    spot.copy(at);
    face.copy(n);
    // Not on what the round has passed through on its way.
    const reach = on === "ground" ? 0.05 : 0.25,
      most = b.passed ? Math.max(0, at.dot(dir) - b.past.dot(dir) - 0.001) : Infinity;
    // A grazing path reaches only a few cm behind the rules' face, short of a drawn face set further back: there it is
    // looked for square to the face.
    if (
      on !== "drawn" &&
      (ontoDrawn(at, dir, reach, reach, most) ||
        (on === "box" && ontoDrawn(at, down.copy(n).negate(), 0.05, reach, most)))
    ) {
      drawnLook = drawnHit.look;
      spot.copy(drawnHit.at);
      face.copy(drawnHit.n);
      laid = true;
      // The side of a groove or rib, met edge-on: the face struck is the one the rules' box has, just behind it.
      if (face.dot(n) < 0.5 && ontoDrawn(spot, down.copy(n).negate(), 0.05, 0.05) && drawnHit.n.dot(n) > 0.9) {
        drawnLook = drawnHit.look;
        spot.copy(drawnHit.at);
        face.copy(drawnHit.n);
      }
    } else if (on === "tree" || (on === "box" && box?.mat !== "earth")) return;
    const named = HOLE_LOOK[material] ?? 0,
      slant = Math.abs(dir.dot(face));
    const look =
      drawnLook === 1 || drawnLook === 5 || (drawnLook === 0 && named === 3)
        ? drawnLook
        : named === 2
          ? metalLook(slant)
          : named;
    dress(look, slant, dir);
    // Near an edge or across a groove or post, shrunk until its rim lies on the drawn surface; none where even the
    // smallest would hang past an edge (round a crate's corner).
    if (laid) {
      // Every rim point's search lies within 4 cm of the face, over a rim no wider than the first size's.
      gather(spot, laying.size * laying.stretch * fit.haze + 0.05 + (fit.metal ? METAL_SLIDE : 0));
      failed = -1;
      let lies = false;
      try {
        if (fit.metal) lies = layMetal(dir);
        else for (let k = 0; k < 7 && !(lies = fits(laying.size)); k++) laying.size *= 0.75;
      } finally {
        nearN = -1;
      }
      if (!lies) return;
    }
    const i = b.who === OWN ? nextOwnHole++ % OWN_HOLES : OWN_HOLES + (nextHole++ % HOLES),
      kept = holeKept[i];
    kept.at.copy(spot).addScaledVector(face, 0.002);
    kept.n.copy(face);
    kept.on = true;
    kept.own = b.who === OWN;
    holeMesh.setMatrixAt(
      i,
      holeM.compose(kept.at, holeQ, holeS.set(laying.size * laying.stretch, laying.size, laying.size)),
    );
    kept.look = laying.look;
    kept.variant = laying.variant;
    kept.turn = laying.turn;
    kept.long = laying.size * laying.stretch;
    kept.wide = laying.size;
    kept.along.copy(along);
    holeLook.setXYZ(i, laying.look, laying.variant, holeFrame.value + 1);
    holeAlong.setXYZW(i, along.x, along.y, along.z, (laying.mirrored ? -1 : 1) / laying.stretch);
    holeFace.setXYZ(i, face.x, face.y, face.z);
    holeMesh.instanceMatrix.needsUpdate = holeLook.needsUpdate = holeAlong.needsUpdate = holeFace.needsUpdate = true;
  };
  const frac = (x: number) => x - Math.floor(x);
  // A strike's search run on the loading screen, onto the top of a drawn mesh, its answers thrown away: the first shot
  // otherwise paid for the first runs of the drawn surface's search, a rim's fit and the sun's sight line in one frame.
  const top = drawn.find((m) => !m.userData.placed && !(m as THREE.InstancedMesh).isInstancedMesh);
  if (top)
    for (let k = 0; k < 4; k++) {
      sphere.copy(top.geometry.boundingSphere!).applyMatrix4(top.matrixWorld);
      spot.copy(sphere.center).y += sphere.radius;
      if (ontoDrawn(spot, down.set(0, -1, 0), 0, 2 * sphere.radius)) {
        spot.copy(drawnHit.at);
        face.copy(drawnHit.n);
        along.set(1, 0, 0).applyQuaternion(holeQ.setFromUnitVectors(holeZ, face));
        across.crossVectors(face, along);
        Object.assign(fit, { stretch: 1, off: 0.02, behind: 0.02, reach: HOLE_REACH[0][0] });
        gather(spot, 0.1);
        failed = -1;
        try {
          fits(0.05);
        } finally {
          nearN = -1;
        }
      }
      blocked(
        world.boxes,
        spot.toArray(sunFrom),
        rimAt
          .copy(spot)
          .setY(spot.y + 120)
          .toArray(sunTo),
        world.ground,
        undefined,
        world.bodyOnly,
      );
    }
  // A hole and a puff where a bullet strikes something of `material`, facing `n`; under water only a splash on its surface.
  const pock = (at: THREE.Vector3, n: THREE.Vector3, dir: THREE.Vector3, material: number, b: Flying, box: number) => {
    if (underWater(at)) {
      if (!inSea(at)) splash(at, dir);
      return;
    }
    hole(
      at,
      n,
      dir,
      material,
      b,
      box <= -3 || (box >= 0 && scattered(box)) ? "tree" : box < 0 ? "ground" : "box",
      world.boxes[box],
    );
    burst(at, n, material);
  };
  const io = live(
    sim,
    () => sim.hf_io(),
    () => 45,
  );
  // A record a slot, reused.
  const flying: Flying[] = Array.from({ length: SLOTS }, () => ({
    slot: 0,
    who: OWN,
    marks: true,
    past: new THREE.Vector3(),
    passed: false,
  }));
  const bullets: (typeof flying)[number][] = [];
  const at = sim.hf_bullets(SLOTS),
    B = live(
      sim,
      () => at,
      () => SLOTS * BULLET_LEN,
    );
  if (!at) throw new Error("range: no memory for bullets");
  let nextSlot = 0;
  if (loadWorld(sim, world) !== world.boxes.length) throw new Error("range: the world load was refused");

  // No port: no case (a gun not drawn). One that would start inside a wall (a gun poking into it) is not thrown.
  const throwCase = (dir: THREE.Vector3, port: CasePort | null | undefined, moving?: THREE.Vector3) => {
    if (!port || caseIn.inside(port.at)) return;
    const k = port.scale,
      { size } = port.row,
      c = cases[nextCase++ % cases.length],
      shape = size ? rifleCase : pistolCase;
    c.mesh.geometry = shape;
    c.long = size ? size[0] / CASE_LONG : 1;
    c.wide = size ? size[1] / CASE_WIDE : 1;
    c.radius = shape.boundingBox!.max.x * c.wide;
    scaleCase(c, k);
    drawOver(c.mesh, k < 1);
    c.mesh.position.copy(port.at);
    // As it lay in the chamber.
    c.mesh.quaternion.setFromUnitVectors(UP, port.barrel);
    c.lying = null;
    c.v
      .copy(port.dir)
      .multiplyScalar((3 + Math.random()) * k)
      .addScaledVector(dir, (Math.random() - 0.5) * 0.4 * k);
    if (moving) c.v.add(moving);
    c.spin.set(Math.random() * 30 - 15, Math.random() * 30 - 15, Math.random() * 30 - 15);
    c.life = 2.5;
    c.mesh.visible = true;
  };
  const api: Range = {
    holes: () => holeKept.flatMap(({ on, ...h }) => (on ? [h] : [])),
    parts: () =>
      Object.assign(
        parts.flatMap(({ what, at, v, span, age }) => (span > 0 ? [{ what, at, v, drawn: age > 0 }] : [])),
        { pool: parts.length, draws: partMesh },
      ),
    bodies: null,
    bleed(at, dir, damage) {
      bleed(at, normal.copy(dir).negate(), ahead.copy(dir).setY(0).normalize(), damage);
    },
    fire(eye, dir, muzzle, def, who = OWN, eject, body, arrive = 0, marks = true, moving, barrel = null) {
      const own = who === OWN;
      if (body) {
        if (arrive > 0)
          landings.push({
            due: clock + strikeTick(arrive),
            at: body.clone(),
            n: dir.clone().negate(),
            along: dir.clone().setY(0).normalize(),
          });
        else api.bleed(body, dir, 20);
      } else {
        const slot = nextSlot++ % SLOTS;
        sim.hf_shoot(slot, eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, CLASSES.indexOf(def.class));
        const b = flying[slot],
          was = bullets.indexOf(b);
        // A slot still in flight is the oldest bullet: it is dropped.
        if (was >= 0) {
          bullets[was] = bullets[bullets.length - 1];
          bullets.pop();
        }
        b.slot = slot;
        b.who = who;
        b.marks = marks;
        b.passed = false;
        bullets.push(b);
      }
      // The player's own gun is drawn shrunk toward the eye: what leaves it is shrunk to match. Another's is in the world.
      const k = own ? Math.min(1, muzzle.distanceTo(eye) / SHRUNK_IN) : 1;
      // Another's shot lights nothing: unblended on low it lit the body several times what the blended presets showed, and
      // on those it lingered as a ghost.
      if (own) {
        aimFlash(muzzle, dir);
        flash.intensity = FLASH_LIGHT;
        flashFresh = true;
      }
      const t = own ? null : theirs[nextTheirs++ % theirs.length],
        b = t ? t.g : burstAt;
      b.position.copy(muzzle);
      b.lookAt(ahead.copy(muzzle).add(dir));
      b.rotateZ(Math.random() * Math.PI);
      b.children[0].userData.seed = Math.random();
      // Whiter only from the eye: seen from behind it is drawn as others see it.
      if (own) b.children[0].userData.hot = muzzle.distanceTo(ears) < STREAK_NEAR ? 1 : 0;
      const size = 0.7 * k * (0.85 + Math.random() * 0.3);
      if (t) {
        // Another's keeps the size it has at FLASH_NEAR m from there out, so a far shot still shows on every preset. A muzzle
        // behind cover keeps its true size and place, or the flash showed past the cover.
        t.far = covered(muzzle) ? 1 : Math.max(1, muzzle.distanceTo(ears) / FLASH_NEAR);
        t.size = size;
        t.barrel = barrel;
        t.dir.copy(dir);
        t.looked.copy(muzzle);
        placeTheirs(t, muzzle);
      } else b.scale.setScalar(size);
      // Aimed, the player's own flash is not drawn (its light still is): it showed through the sight's glass, over the dot.
      if (t) t.life = FLASH_S;
      else if (sightsUp <= 0.5) {
        burstAt.visible = true;
        burstLife = FLASH_S;
      }
      if (flashes !== scene) flashes.visible = true;
      throwCase(dir, eject, moving);
    },
    eject: throwCase,
    clearStreaks() {
      // A case in flight belongs to the clock left behind; one at rest stays where it lies.
      for (const c of cases)
        if (c.v.lengthSq() > 0) {
          c.life = 0;
          c.mesh.visible = false;
          c.v.set(0, 0, 0);
        }
      theirs.forEach(letGo);
      landings.length = 0;
      markLife = blockLife = 0;
    },
    muzzleNow(at, dir) {
      if (burstLife > 0) burstAt.position.copy(at);
      if (flash.intensity > 0) aimFlash(at, dir);
    },
    tick(dt, due) {
      clock += dt;
      for (let i = landings.length - 1; i >= 0; i--) {
        const l = landings[i];
        if (clock < l.due - 1e-9) continue;
        bleed(l.at, l.n, l.along, 20);
        api.marked(true);
        landings.splice(i, 1);
      }
      for (let i = bullets.length - 1; i >= 0; i--) {
        const b = bullets[i],
          k = b.slot * BULLET_LEN;
        before.fromArray(B(), k);
        const hit = sim.hf_advance(b.slot, dt) === 1,
          r = io();
        if (hit) end.set(r[0], r[1], r[2]);
        else end.fromArray(B(), k);
        // The tick's step meets the bodies as drawn now, as the match server meets them as they were then: the bullet stops
        // in the first.
        const run = before.distanceTo(end);
        let met = Infinity;
        if (api.bodies && run > 0) {
          before.toArray(eyeXyz);
          onto.subVectors(end, before).divideScalar(run).toArray(wayXyz);
          met = api.bodies(eyeXyz, wayXyz, run, b.who);
        }
        // What it passed through on the way, up to a body it met.
        for (let p = 0; p < r[11]; p++) {
          const o = 12 + 7 * p,
            dir = onto.copy(end).sub(before).normalize();
          // A hole each side where the drawn surface is found along the line; none where it is not, as the face is unknown.
          if (tail.set(r[o], r[o + 1], r[o + 2]).distanceTo(before) < met && !underWater(tail)) {
            burst(tail, normal.copy(dir).negate(), r[o + 6]);
            if (ontoDrawn(tail, dir, 0.25, 0.25)) hole(drawnHit.at, drawnHit.n, dir, r[o + 6], b, "drawn");
          }
          if (tail.set(r[o + 3], r[o + 4], r[o + 5]).distanceTo(before) < met) {
            const dry = !underWater(tail);
            if (dry) burst(tail, dir, r[o + 6]);
            if (dry && ontoDrawn(tail, normal.copy(dir).negate(), 0.25, 0.25))
              hole(drawnHit.at, drawnHit.n, dir, r[o + 6], b, "drawn");
            b.past.copy(tail);
            b.passed = true;
          }
        }
        if (r[40] === 1 && tail.set(r[41], r[42], r[43]).distanceTo(before) < met)
          splash(tail, onto.subVectors(end, before).normalize());
        if (hit && met >= run) {
          normal.set(r[3], r[4], r[5]);
          // Only the player's own live strike is tied to its shot's moment; another's, or one replayed, is heard after its distance from now.
          if (!underWater(end))
            sfx.impact(end.distanceTo(ears), [end.x, end.y, end.z], b.who === OWN && b.marks ? due : undefined, b.who);
          if (r[8] === -1) groundNormal(end.x, end.z, normal);
          pock(end, normal, onto.copy(end).sub(before).normalize(), r[9], b, r[8]);
        }
        if (met < run || B()[k + BULLET_AGE] > BULLET_LIFE) {
          bullets[i] = bullets[bullets.length - 1];
          bullets.pop();
        }
      }
    },
    update(dt, camera, aim = 0, sights = aim) {
      sightsUp = sights;
      ears.copy(camera.position);
      if (warming && --warming === 0) {
        for (const m of [...pooled(), ...burstAt.children, ...theirs.flatMap((t) => t.g.children)])
          m.frustumCulled = true;
        for (const m of pooled()) if (parked(m)) m.visible = false;
        if (parked(burstAt)) burstAt.visible = false;
      }
      const crossShown = String(Math.round(10 * THREE.MathUtils.clamp(1 - aim * 2, 0, 1)) / 10);
      if (cross.opacity !== crossShown) cross.opacity = crossShown;
      viewAt.copy(camera.position);
      if (camera instanceof THREE.PerspectiveCamera)
        viewSpan = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / camera.zoom;
      if (partsLive) {
        camera.getWorldQuaternion(camQ);
        partsLive = 0;
        for (let i = 0; i < PARTS; i++) {
          const p = parts[i];
          if (p.span <= 0) continue;
          // A fresh one is drawn once however long its first frame. It flies only that age, a spark no more than its streak's
          // length, or a long first frame draws the streak clear of the face it came off.
          let step = p.age > 0 ? dt : Math.min(dt, p.span * 0.5);
          const fresh = p.age === 0;
          p.age += step;
          if (fresh && p.shape === SPARK) step = Math.min(step, p.trail);
          // Its shape goes too: a spark is sized in the shader, whatever its matrix.
          if (p.age >= p.span) {
            p.span = 0;
            partMesh.setMatrixAt(i, unseen);
            partLook.setY(i, PUFF);
            continue;
          }
          partsLive++;
          p.v.multiplyScalar(Math.exp(-p.drag * step)).y -= p.fall * step;
          p.at.addScaledVector(p.v, step);
          // Far off, all but a metal strike's, held by the shader, keep a size on screen that reads past the crosshair's gap (2 degrees), up to three times
          // their own, and no more, so a strike at 40 m does not cover a body beside it; a mist, chips and drops barely grow.
          const far =
            p.grown ||
            (p.shape === SPARK || p.shape >= FLAKE || p.shape === COLUMN
              ? 1
              : Math.min(
                  3,
                  Math.max(
                    1,
                    (camera.position.distanceTo(p.at) *
                      (p.shape === CHIP || p.shape === DROP || p.shape === MIST ? 0.004 : 0.035)) /
                      Math.max(p.from, p.to),
                  ),
                ));
          const t = p.age / p.span,
            size = far * (p.from + (p.to - p.from) * (1 - (1 - t) ** 2));
          if (p.shape === SPARK || p.shape === DROP) {
            // Drawn out behind its head, across the line of sight: a drop by two frames' flight, a spark by as much of its
            // trail as it has flown and the eye sees.
            const toward = partZ.subVectors(camera.position, p.at),
              speed = p.v.length();
            toward.normalize();
            partX.copy(p.v).addScaledVector(toward, -p.v.dot(toward));
            const long =
              p.shape === SPARK
                ? Math.max(1e-4, partX.length() * Math.min(p.trail, p.age))
                : Math.max(size, speed * 0.033);
            if (partX.lengthSq() < 1e-8) partX.set(1, 0, 0).applyQuaternion(camQ);
            partX.normalize();
            partY.crossVectors(toward, partX);
            partM
              .makeBasis(partX.multiplyScalar(long), partY.multiplyScalar(size), toward)
              .setPosition(partAt.copy(p.at).addScaledVector(partX, -0.5));
          } else if (p.shape === COLUMN) {
            // Thrown water: its top rises and falls back over the column's life, its width held.
            const high = Math.max(0.02, far * p.to * 4 * t * (1 - t));
            partM.compose(partAt.copy(p.at).setY(p.at.y + high / 2), camQ, partS.set(far * p.from, high, 1));
          } else if ((p.shape === RING && p.what === "water") || p.shape === FOAM) {
            // Seen low over the water a flat ring is a line: it is tipped toward the eye, its near edge kept on the water.
            const toward = partZ.subVectors(camera.position, p.at).normalize(),
              tip = Math.max(0, 0.45 - toward.y) * 1.5;
            partX.set(toward.x, 0, toward.z).normalize().multiplyScalar(tip).add(UP).normalize();
            partM.compose(
              partAt.copy(p.at).setY(p.at.y + (size / 2) * Math.sqrt(1 - partX.y * partX.y)),
              partQ.setFromUnitVectors(Z, partX),
              partS.setScalar(size),
            );
          } else partM.compose(p.at, p.shape === RING ? partQ.setFromUnitVectors(Z, p.n) : camQ, partS.setScalar(size));
          partMesh.setMatrixAt(i, partM);
          if (p.shape === SPARK) partOrigin.setXYZ(i, partX.x, partX.y, partX.z);
          else partOrigin.setXYZ(i, partM.elements[12], partM.elements[13], partM.elements[14]);
          partLook
            .setZ(i, t)
            .setW(i, p.shape === SPARK || p.shape >= FLAKE ? camera.position.distanceTo(p.at) * viewSpan : far);
          partLook.setX(
            i,
            p.peak *
              (p.shape === PUFF
                ? Math.min(1, t / 0.05) * (1 - t) ** 2
                : p.shape === MIST
                  ? Math.min(1, t / 0.08) * (1 - t)
                  : p.shape === FOAM
                    ? Math.min(1, t / 0.05) * (1 - t) ** 1.5
                    : p.shape === SPRAY
                      ? 1 - t
                      : p.shape === RING
                        ? (1 - t) ** 1.2
                        : p.shape === COLUMN
                          ? Math.min(1, t / 0.04, (1 - t) / 0.3)
                          : p.shape === SOOT
                            ? Math.min(1, t / 0.06) *
                              (1 - t) ** 1.5 *
                              Math.min(1, Math.max(SOOT_THIN, SOOT_CLEAR / camera.position.distanceTo(p.at)))
                            : p.shape === CHIP || p.shape === FLAKE || p.shape === SPARK
                              ? Math.min(1, (1 - t) / 0.3)
                              : p.shape === DROP
                                ? Math.min(1, t / 0.15, (1 - t) / 0.3)
                                : 1),
          );
        }
        partMesh.instanceMatrix.needsUpdate = partLook.needsUpdate = partOrigin.needsUpdate = true;
      }
      partMesh.visible = partsLive > 0 || warming > 0;
      if (strikes !== scene) strikes.visible = partMesh.visible;
      if (flashFresh) flashFresh = false;
      else if (flash.intensity > 0 && (flash.intensity *= Math.exp(-dt * 60)) < 0.05) flash.intensity = 0;
      if (burstLife > 0 && (burstLife = spend(burstLife, dt)) <= 0) burstAt.visible = false;
      let alive = burstLife > 0 || warming > 0;
      for (let i = 0; i < theirs.length; i++) {
        const t = theirs[i];
        if (t.life > 0 && (t.life = spend(t.life, dt)) <= 0) letGo(t);
        if (t.life > 0) {
          alive = true;
          followTheirs(t);
        }
      }
      if (flashes !== scene) flashes.visible = alive;
      for (let i = 0; i < cases.length; i++) {
        const c = cases[i];
        if (c.life <= 0) continue;
        // One at rest lies where it is.
        if ((c.life -= dt) <= 0) c.mesh.visible = false;
        const p = c.mesh.position;
        // The player's, thrown shrunk with the gun, grows as it leaves the eye where it is now (a moving
        // shooter carries the case along): full size by SHRUNK_IN m off, or once at rest, so none lies on the ground shrunk.
        if (c.k < 1)
          scaleCase(c, c.v.lengthSq() ? Math.max(c.k, Math.min(1, p.distanceTo(camera.position) / SHRUNK_IN)) : 1);
        // By the gun it is ordered with the gun, over the world; grown, it is in the world.
        drawOver(c.mesh, c.k < 1);
        if (c.lying) {
          c.mesh.quaternion.slerp(c.flat, Math.min(1, dt / c.lying));
          c.lying = Math.max(0, c.lying - dt);
        }
        if (!c.v.x && !c.v.y && !c.v.z) continue;
        caseWas.copy(p);
        c.v.y -= 9.8 * dt;
        p.addScaledVector(c.v, dt);
        const spin = c.spin.length();
        if (c.lying === null && spin)
          c.mesh.quaternion.premultiply(caseTurn.setFromAxisAngle(caseLong.copy(c.spin).divideScalar(spin), spin * dt));
        // Stopped where its step first enters a box, its own radius off the face.
        const at = caseStep(caseWas, p, caseFace);
        if (at < 1) {
          p.lerpVectors(caseWas, p, at).addScaledVector(caseFace, c.radius);
          bounce(c, caseFace);
          continue;
        }
        const floor = floorAt(p.x, p.z) + c.radius;
        if (p.y < floor) {
          p.y = floor;
          bounce(c, UP, groundNormal(p.x, p.z, caseSlope));
        }
      }
      markLife -= dt;
      const markShown = Math.max(0, Math.min(1, markLife / 0.1));
      if (markShown !== shown.mark) mark.style.opacity = String((shown.mark = markShown));
      // Under a hit marker it waits its turn: a hit is never hidden by a block.
      blockLife = Math.max(0, blockLife - dt);
      const blockShown = markLife > 0 ? 0 : Math.min(1, blockLife / 0.1);
      if (blockShown !== shown.block) stopped.style.opacity = String((shown.block = blockShown));
      holeFrame.value++;
    },
    marked(kill, confirm) {
      mark.style.color = kill ? hue("kill") : "#fff";
      markLife = 0.18;
      sfx.thud(0);
      if (confirm) sfx.confirmed(confirm);
    },
    blocked() {
      stopped.style.stroke = hue("dmgPlate");
      blockLife = BLOCK_S;
    },
  };
  return api;
}
