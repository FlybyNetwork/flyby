import type { Box, Stance } from "./types.ts";
import * as fm from "./fmath.ts";

// Numbers the Rust rules own that the client draws, animates and plays sounds by. Typed here for the client's own
// use only; rules/js/numbers.test.ts holds each to the wasm.

/** Seconds per rules tick. */
export const TICK = 1 / 64;
/** Eye height above the feet, settled in each stance. */
export const EYE: Record<Stance, number> = { stand: 1.62, crouch: 1.21 };
/** Top ground speeds, m/s; `side` and `back` are shares, not speeds. */
export const SPEED = {
  sprint: 5.8,
  jog: 4.0,
  walk: 2.1,
  crouch: 1.9,
  /** A standing walk or jog straight sideways tops out at this share of forward; crouch, air and sprint are not cut. */
  side: 0.8,
  /** Straight backwards tops out at this share of forward, in every stance and in the air. */
  back: 0.8,
};
export const MAX_HEALTH = 100,
  PLATE_HP = 20;
/** The clip each climb or vault kind (a player block's slot 20) plays. */
export const TRAVERSAL_CLIPS = [
  "Mantle_Step_16_Up",
  "Mantle_Climb_32_Up",
  "Mantle_Climb_64_Up",
  "Mantle_Step_16_Over",
  "Mantle_Step_32_Over",
  "Mantle_Boost_64_Over",
];
/** Whether each climb kind goes over (else up onto): its clip's name says which. */
export const TRAVERSAL_OVER = TRAVERSAL_CLIPS.map((c) => c.endsWith("_Over"));
/** A kind that goes over ends at this speed along its facing, m/s (the jog's 0.8); one up onto ends still. */
export const VAULT_EXIT_SPEED = SPEED.jog * 0.8;

/** The lean swings the eye about a pivot this far below it, by up to this tilt (radians); the eye keeps these margins
 *  off a box's sides and top, and its swing slides along a box it meets up to EYE_SLIDES times. */
const LEAN_PIVOT = 1.0,
  LEAN_TILT = 0.34,
  EYE_MARGIN = 0.15,
  EYE_HEAD_MARGIN = 0.1,
  EYE_SLIDES = 3;

/** A flat level swimmer's eye is this high over its feet and this far ahead, and its head tips into a dive about the
 *  point SWIM_SHOULDER over the feet and SWIM_NECK_AHEAD ahead (movement.rs SWIM_EYE_LEVEL, SWIM_EYE_AHEAD, SWIM_NECK_AHEAD). */
const SWIM_SHOULDER = 1.3,
  SWIM_EYE_LEVEL = 1.48,
  SWIM_EYE_AHEAD = 0.33,
  SWIM_NECK_AHEAD = 0.23;

/** How far a swimmer's eye is under and ahead of the upright eye: movement.rs swim_eye, the same bits. */
function swimEye(eye: number, flat: number, pitch: number): [number, number] {
  const head = flat * Math.max(0, -pitch),
    up = SWIM_EYE_LEVEL - SWIM_SHOULDER,
    ahead = SWIM_EYE_AHEAD - SWIM_NECK_AHEAD,
    sh = fm.sin(head),
    ch = 1 - fm.cos(head);
  return [(eye - SWIM_EYE_LEVEL) * flat + up * ch + ahead * sh, SWIM_EYE_AHEAD * flat + up * sh - ahead * ch];
}

/** The height of the eye for feet at `y`: player.rs eye_height, the same bits. Under the sea, the rules spend breath (under_water). */
export function eyeHeight(y: number, eye: number, lean: number, flat: number, pitch: number): number {
  return y + eye - (1 - fm.cos(lean * LEAN_TILT)) * LEAN_PIVOT - swimEye(eye, flat, pitch)[0];
}

/** The first-person eye for feet at x, y, z, eye height `eye`, lean -1..1, view yaw, swim posture `flat` 0..1 and the
 *  flat body's pitch: player.rs eye_point, the same bits, shot-only boxes unmet as its w.near leaves them. `crates` are
 *  the landed loot crates, which the rules stand after the world's boxes (NetClient.crateBoxes). */
export function eyePoint(
  x: number,
  y: number,
  z: number,
  eye: number,
  lean: number,
  yaw: number,
  flat: number,
  pitch: number,
  boxes: readonly Box[],
  crates: readonly Box[] = [],
): [number, number, number] {
  const tilt = lean * LEAN_TILT,
    s = fm.sin(yaw),
    c = fm.cos(yaw),
    fore = swimEye(eye, flat, pitch)[1];
  const eyeY = eyeHeight(y, eye, lean, flat, pitch),
    side = fm.sin(tilt) * LEAN_PIVOT;
  const sx = c * side - s * fore,
    sz = -s * side - c * fore;
  let px = x,
    pz = z,
    vx = sx,
    vz = sz,
    left = 1,
    k = 0;
  const met: number[] = [];
  while (k < EYE_SLIDES && (vx !== 0 || vz !== 0)) {
    const dx = vx * left,
      dz = vz * left,
      ex = px + dx,
      ez = pz + dz;
    const x0 = Math.min(px, ex) - EYE_MARGIN,
      x1 = Math.max(px, ex) + EYE_MARGIN,
      z0 = Math.min(pz, ez) - EYE_MARGIN,
      z1 = Math.max(pz, ez) + EYE_MARGIN;
    let hit: [number, number, number] | null = null;
    for (const i of nearBoxes(boxes, x0, x1, z0, z1)) hit = sooner(hit, px, pz, dx, dz, eyeY, boxes[i]);
    // Few and changing: asked in turn, as filing them again at each change would cost more.
    for (const b of crates)
      if (b.max[0] >= x0 && b.min[0] <= x1 && b.max[2] >= z0 && b.min[2] <= z1)
        hit = sooner(hit, px, pz, dx, dz, eyeY, b);
    if (!hit) {
      px = ex;
      pz = ez;
      break;
    }
    const [t, nx, nz] = hit;
    px = px + t * dx;
    pz = pz + t * dz;
    left = left * (1 - t);
    met[2 * k] = nx;
    met[2 * k + 1] = nz;
    k++;
    vx = 0;
    vz = 0;
    for (let i = k - 1; i >= 0; i--) {
      const into = sx * met[2 * i] + sz * met[2 * i + 1],
        cx = sx - into * met[2 * i],
        cz = sz - into * met[2 * i + 1];
      const graze = -EYE_GRAZE * Math.sqrt(cx * cx + cz * cz);
      let ok = true;
      for (let j = 0; j < k; j++) if (j !== i && cx * met[2 * j] + cz * met[2 * j + 1] < graze) ok = false;
      if (ok) {
        vx = cx;
        vz = cz;
        break;
      }
    }
  }
  if (k === 0) return [x + c * side - s * fore, eyeY, z - s * side - c * fore];
  return [px, eyeY, pz];
}

/** Boxes filed by NEAR_CELL m cells of their x, z spans, per box list (rebuilt when a box is added, removed, moved
 *  or its shot flag flips: the range moves and flags boxes in place), so eyePoint meets only the few near its swing; a
 *  box over WIDE_CELLS cells is always asked. Shot-only boxes are left out. */
const NEAR_CELL = 8,
  WIDE_CELLS = 16;
interface Filed {
  spans: Float64Array;
  ox: number;
  oz: number;
  nx: number;
  nz: number;
  cells: number[][];
  wide: number[];
}
const FILED = new WeakMap<readonly Box[], Filed>();
const near: number[] = [];

/** Whether `boxes` still has the x, z spans (NaN first for a shot-only box) the filing read. */
const filedSame = (f: Filed, boxes: readonly Box[]) =>
  f.spans.length === 4 * boxes.length &&
  boxes.every((b, i) => {
    const s = f.spans,
      k = 4 * i;
    return (
      (b.shot ? Number.isNaN(s[k]) : s[k] === b.min[0]) &&
      s[k + 1] === b.max[0] &&
      s[k + 2] === b.min[2] &&
      s[k + 3] === b.max[2]
    );
  });

function filed(boxes: readonly Box[]): Filed {
  const had = FILED.get(boxes);
  if (had && filedSame(had, boxes)) return had;
  let ox = Infinity,
    oz = Infinity,
    mx = -Infinity,
    mz = -Infinity;
  for (const b of boxes)
    if (!b.shot) {
      ox = Math.min(ox, b.min[0]);
      oz = Math.min(oz, b.min[2]);
      mx = Math.max(mx, b.max[0]);
      mz = Math.max(mz, b.max[2]);
    }
  if (!(ox <= mx)) {
    ox = oz = mx = mz = 0;
  }
  const nx = Math.floor((mx - ox) / NEAR_CELL) + 1,
    nz = Math.floor((mz - oz) / NEAR_CELL) + 1;
  const f: Filed = {
    spans: new Float64Array(4 * boxes.length),
    ox,
    oz,
    nx,
    nz,
    cells: Array.from({ length: nx * nz }, () => []),
    wide: [],
  };
  boxes.forEach((b, i) => f.spans.set([b.shot ? NaN : b.min[0], b.max[0], b.min[2], b.max[2]], 4 * i));
  boxes.forEach((b, i) => {
    if (b.shot) return;
    const [i0, i1, j0, j1] = cellSpan(f, b.min[0], b.max[0], b.min[2], b.max[2]);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > WIDE_CELLS) {
      f.wide.push(i);
      return;
    }
    for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) f.cells[j * nx + k].push(i);
  });
  FILED.set(boxes, f);
  return f;
}

function cellSpan(f: Filed, x0: number, x1: number, z0: number, z1: number): [number, number, number, number] {
  const at = (v: number, o: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor((v - o) / NEAR_CELL)));
  return [at(x0, f.ox, f.nx), at(x1, f.ox, f.nx), at(z0, f.oz, f.nz), at(z1, f.oz, f.nz)];
}

/** The boxes whose x, z span may meet the rectangle, ascending as w.near gives them (ties go to the lower index); shot-only
 *  ones left out. The list is reused by the next call. */
function nearBoxes(boxes: readonly Box[], x0: number, x1: number, z0: number, z1: number): readonly number[] {
  const f = filed(boxes),
    [i0, i1, j0, j1] = cellSpan(f, x0, x1, z0, z1);
  near.length = 0;
  for (const i of f.wide) near.push(i);
  for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) for (const i of f.cells[j * f.nx + k]) near.push(i);
  near.sort((a, b) => a - b);
  let n = 0;
  for (let i = 0; i < near.length; i++) if (i === 0 || near[i] !== near[n - 1]) near[n++] = near[i];
  near.length = n;
  return near;
}

const EYE_GRAZE = 1e-9;

/** `hit`, or where the move meets box `b` when the eye is within its height and meets it sooner. */
function sooner(
  hit: [number, number, number] | null,
  px: number,
  pz: number,
  dx: number,
  dz: number,
  eyeY: number,
  b: Box,
): [number, number, number] | null {
  if (!(eyeY > b.min[1] && eyeY < b.max[1] + EYE_HEAD_MARGIN)) return hit;
  const h = eyeMeets(px, pz, dx, dz, b);
  return h && (!hit || h[0] < hit[0]) ? h : hit;
}

/** player.rs eye_meets: where the move first goes into the points within EYE_MARGIN of the box's x, z footprint, and
 *  the outward normal there; at 0 when it starts on or within them heading further in. */
function eyeMeets(px: number, pz: number, dx: number, dz: number, b: Box): [number, number, number] | null {
  const x0 = b.min[0],
    x1 = b.max[0],
    z0 = b.min[2],
    z1 = b.max[2],
    r = EYE_MARGIN,
    graze = EYE_GRAZE * Math.sqrt(dx * dx + dz * dz);
  const gx = px < x0 ? px - x0 : px > x1 ? px - x1 : 0,
    gz = pz < z0 ? pz - z0 : pz > z1 ? pz - z1 : 0,
    g = gx * gx + gz * gz;
  if (g <= r * r) {
    if (g === 0) return null;
    const l = Math.sqrt(g),
      nx = gx / l,
      nz = gz / l;
    return dx * nx + dz * nz < -graze ? [0, nx, nz] : null;
  }
  let best: [number, number, number] | null = null;
  const keep = (h: [number, number, number] | null) => {
    if (h && dx * h[1] + dz * h[2] < -graze && (!best || h[0] < best[0])) best = h;
  };
  keep(slabMeets(px, pz, dx, dz, x0 - r, x1 + r, z0, z1, 0));
  keep(slabMeets(px, pz, dx, dz, x0, x1, z0 - r, z1 + r, 1));
  for (let j = 0; j < 4; j++) {
    const cx = j & 1 ? x1 : x0,
      cz = j & 2 ? z1 : z0;
    const fx = px - cx,
      fz = pz - cz,
      a = dx * dx + dz * dz,
      h = fx * dx + fz * dz,
      q = fx * fx + fz * fz - r * r,
      d = h * h - a * q;
    if (q <= 0 || h >= 0 || d < 0) continue;
    const t = (-h - Math.sqrt(d)) / a;
    if (t >= 0 && t <= 1) keep([t, (px + t * dx - cx) / r, (pz + t * dz - cz) / r]);
  }
  return best;
}

/** player.rs slab_meets: where the move first enters the open rectangle through a side across axis `across` (0 x,
 *  1 z), and that side's outward normal. */
function slabMeets(
  px: number,
  pz: number,
  dx: number,
  dz: number,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  across: number,
): [number, number, number] | null {
  let near = -Infinity,
    far = Infinity,
    nx = 0,
    nz = 0,
    by = 2;
  for (let j = 0; j < 2; j++) {
    const p = j ? pz : px,
      d = j ? dz : dx,
      lo = j ? z0 : x0,
      hi = j ? z1 : x1;
    if (d === 0) {
      if (!(p > lo && p < hi)) return null;
      continue;
    }
    const a = (lo - p) / d,
      b = (hi - p) / d,
      t0 = a < b ? a : b,
      t1 = a < b ? b : a;
    // -0 as player.rs's negated axis gives it.
    const ax = j ? 0 : 1,
      az = j ? 1 : 0;
    if (t0 > near) {
      near = t0;
      by = j;
      nx = d > 0 ? -ax : ax;
      nz = d > 0 ? -az : az;
    }
    if (t1 < far) far = t1;
  }
  return by === across && near >= 0 && near < far && near <= 1 ? [near, nx, nz] : null;
}
