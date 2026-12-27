// What stands on the hills: boulders and outcrops, woods and loose trees, and grass and low plants near the eye. Placed
// once from a seed (every machine and every capture the same), drawn instanced, one draw per mesh and material.
import * as THREE from "three/webgpu";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { checkFarSunCrowns } from "../render/farSun.ts";
import {
  attribute,
  cameraPosition,
  context,
  dFdx,
  dFdy,
  dot,
  float,
  length,
  log2,
  fract,
  max,
  mix,
  normalize,
  positionGeometry,
  positionLocal,
  positionWorld,
  pow,
  renderGroup,
  screenCoordinate,
  select,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import { frameClock, gust, wind, type N } from "../render/noise.ts";
import type { Box, Capsule } from "../sim/types.ts";
import * as fm from "../sim/fmath.ts";
import { terrainHeight, terrainSlope, type TerrainSpec } from "../sim/terrain.ts";
import { PATHS, segment, TOWN } from "./hills.ts";
import { SEA } from "../sim/island.ts";
import { random } from "../core/random.ts";
import { DOCK_AT } from "../sim/dock.ts";

export type Kind = "rock_a" | "rock_b" | "outcrop" | "broad" | "oak" | "fir" | "cypress";
/** One placed rock or tree: `y` is where its base stands, already set into the ground. */
export interface Thing {
  kind: Kind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
}

/** Footprint radius and height at scale 1, in metres, matching public/models/scatter.glb. */
const SIZE: Record<Kind, [radius: number, height: number]> = {
  rock_a: [0.75, 1],
  rock_b: [0.95, 0.87],
  outcrop: [2.1, 3.6],
  broad: [0.3, 11.3],
  oak: [0.55, 13.8],
  fir: [0.2, 11],
  cypress: [0.25, 9],
};
const ROCKS: Kind[] = ["rock_a", "rock_b", "outcrop"];
/** Past this, rocks are drawn in their far version and cast no shadow. */
const NEAR = 60;
/** The side of a ground-cover cell, metres. */
export const COVER_CELL = 8;
/** What a rebuild of the ground cover looks at round a point: grass in the cells its reach touches, ferns and shrubs in the cells theirs does. `each` is given a cell's packed entries and how far their kind draws. */
export function coverNear(
  grass: Map<number, Float64Array>,
  plants: Map<number, Float64Array>,
  x: number,
  z: number,
  reach: number,
  plantReach: number,
  each: (entries: Float64Array, far: number) => void,
): void {
  for (const [cells, far] of [
    [grass, reach],
    [plants, plantReach],
  ] as const) {
    const span = Math.ceil(far / COVER_CELL),
      ox = Math.floor(x / COVER_CELL),
      oz = Math.floor(z / COVER_CELL);
    for (let cx = ox - span; cx <= ox + span; cx++)
      for (let cz = oz - span; cz <= oz + span; cz++) {
        const e = cells.get(cx * 4096 + cz);
        if (e) each(e, far);
      }
  }
}

/** How far the camera moves before the ground cover is placed again, and how far a tuft takes to grow in, metres. */
export const COVER_STEP = 2,
  COVER_GROW = 3;
/** Each tuft is placed while it is this much short of where it begins to show, so none is added or taken away at a visible size. */
const COVER_EARLY = COVER_STEP + 0.5;
/** Where a tuft with this seed is gone: thinner with distance, so the cover beyond `far * 0.35` thins out by seed. */
function coverCut(seed: number, far: number): number {
  const near = far * 0.35,
    keep = seed / 0.8;
  // The inverse of smoothstep: the fade at which this seed's tuft would be thinned away.
  return keep >= 1 ? far : near + (far - near) * (0.5 - Math.sin(Math.asin(1 - 2 * keep) / 3));
}
/** The packed entries of a cover cell list (kind, x, y, z, yaw, scale, cut), the seed turned into its cut for `far`;
 *  `share` of them kept, picked evenly by seed whatever their distance. */
export function packCover(cells: Map<number, number[][]>, far: number, share = 1): Map<number, Float64Array> {
  return new Map(
    [...cells].map(([key, list]) => [
      key,
      Float64Array.from(
        list
          .filter((e) => share >= 1 || fract1(e[6] * 9973.1) < share)
          .flatMap(([type, x, y, z, yaw, scale, seed]) => [type, x, y, z, yaw, scale, coverCut(seed, far)]),
      ),
    ]),
  );
}
/** Where ferns and shrubs turn into their far meshes (kinds 4 and 5), on every preset, through a dithered
 *  cross-fade PLANT_FADE wide; each is placed as both while the camera could stand where it is in the fade. */
export const PLANT_FAR = 35,
  PLANT_FADE = 3;
const BOTH = PLANT_FADE / 2 + COVER_EARLY;
/** Places the ground cover round (px, pz): a full-size matrix per tuft in `matrices[kind]` and its origin and cut in
 *  `grows[kind]`, for the card to size it by distance. `counts` is set to each kind's count. A fern or shrub further
 *  than `farFrom` is placed as its far mesh too, and further still as that alone. */
export function fillCover(
  grass: Map<number, Float64Array>,
  plants: Map<number, Float64Array>,
  px: number,
  pz: number,
  reach: number,
  plantReach: number,
  sizes: Float64Array,
  matrices: Float32Array[],
  grows: Float32Array[],
  counts: Int32Array,
  cap: number,
  farFrom = Infinity,
): void {
  counts.fill(0);
  coverNear(grass, plants, px, pz, reach + COVER_GROW + COVER_EARLY, plantReach + COVER_GROW + COVER_EARLY, (e) => {
    for (let j = 0; j < e.length; j += 7) {
      const kind = e[j],
        x = e[j + 1],
        z = e[j + 3],
        cut = e[j + 6],
        d = Math.hypot(x - px, z - pz);
      if (d > cut + COVER_GROW + COVER_EARLY) continue;
      for (let type = kind; type <= kind + 2; type += 2) {
        if ((kind < 2 ? type > kind : type === kind ? d > farFrom + BOTH : d < farFrom - BOTH) || counts[type] >= cap)
          continue;
        const s = e[j + 5] * sizes[type],
          c = Math.cos(e[j + 4]) * s,
          sn = Math.sin(e[j + 4]) * s;
        const into = matrices[type],
          n = counts[type]++,
          o = n * 16,
          g = grows[type];
        into[o] = c;
        into[o + 1] = 0;
        into[o + 2] = -sn;
        into[o + 3] = 0;
        into[o + 4] = 0;
        into[o + 5] = s;
        into[o + 6] = 0;
        into[o + 7] = 0;
        into[o + 8] = sn;
        into[o + 9] = 0;
        into[o + 10] = c;
        into[o + 11] = 0;
        into[o + 12] = x;
        into[o + 13] = e[j + 2];
        into[o + 14] = z;
        into[o + 15] = 1;
        g[n * 4] = x;
        g[n * 4 + 1] = e[j + 2];
        g[n * 4 + 2] = z;
        g[n * 4 + 3] = cut;
      }
    }
  });
}
/** coverShown on the card, from the camera each frame: the placed tuft (or `offset` from its origin) scaled about its own origin. */
function coverNode(far: number, offset = positionLocal.sub(attribute("grow", "vec4").xyz)) {
  const at = attribute("grow", "vec4"),
    d = length(at.xz.sub(cameraPosition.xz));
  const k = float(1)
    .sub(smoothstep(far * 0.35, far, d).mul(0.6))
    .mul(float(1).sub(smoothstep(at.w, at.w.add(COVER_GROW), d)));
  // Bent downwind by the gusts, up to 7 cm at a tuft's top; the square of the height keeps the root where it grows.
  const bend: N = offset.y.mul(k).div(0.45).clamp(0, 1).pow(2).mul(gust(at.xz)).mul(0.07);
  return at.xyz.add(offset.mul(k)).add(vec3(wind.x, 0, wind.y).mul(bend));
}
/** A screen noise in [0, 1): a dithered cross-fade keeps a pixel on one side of it and the other level the rest. */
const ditherNoise = () => fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))));
/** Which pixels a fern or shrub keeps, by its distance: the mesh nearer than PLANT_FAR, its far mesh beyond, each pixel drawn by one. */
function plantKeep(far: boolean) {
  const fade = length(attribute("grow", "vec4").xz.sub(cameraPosition.xz))
    .sub(PLANT_FAR)
    .div(PLANT_FADE)
    .add(0.5)
    .clamp(0, 1);
  return far ? ditherNoise().lessThan(fade) : ditherNoise().greaterThanEqual(fade);
}

const TREES = ["broad", "oak", "fir", "cypress"] as const;
type TreeKind = (typeof TREES)[number];
export const isTree = <T extends { kind: Kind }>(t: T): t is T & { kind: TreeKind } =>
  (TREES as readonly Kind[]).includes(t.kind);
/** Where each tree level ends (full, reduced, impostor: never, as the haze leaves far woods in sight); a tree passing one swaps levels by a dithered cross-fade over
 * SWAP_TIME seconds, wherever the camera then stops, and only once past the line by SWAP_SLACK metres either way: more
 * than half the swing a turn gives the third-person camera on its 3 m arm, so looking round swaps nothing. A swap turned
 * back before its time is up runs back from where it had reached. */
export const TREE_LEVELS = [40, 120, Infinity],
  SWAP_TIME = 0.35,
  SWAP_SLACK = 3.5;
/** The reduced level's mean colour over the impostor's at the handover, per channel, in linear light. */
const IMPOSTOR_TINT = vec3(0.72, 0.75, 0.45);
/** How far grass draws, and ferns and shrubs three times as far: the same on every preset, as a body hides in and behind them. */
export const COVER_REACH = 32.5;
/** The share of grass tufts a preset draws. A preset changes only how thick it fills in. */
const GRASS_SHARE: Record<string, number> = { low: 0.4, medium: 0.7, high: 1, ultra: 1 };
/** Custom and unknown presets fill in as medium, the default: the settings keep no preset chosen before custom. */
export const coverFor = (preset: string) => ({
  reach: COVER_REACH,
  plantReach: COVER_REACH * 3,
  grassShare: GRASS_SHARE[preset] ?? GRASS_SHARE.medium,
});

/** Where everything stands. Pure arithmetic on the terrain, so the ground mesh can mark rock and tree bases too.
 *  `clear` (min x, max x, min z, max z) is kept free of island trees. */
export function placeScatter(spec: TerrainSpec, clear?: [number, number, number, number]): Thing[] {
  const r = random(7),
    out: Thing[] = [];
  const ground = (x: number, z: number) => terrainHeight(spec, x, z);
  const steep = (x: number, z: number) => fm.hypot(...terrainSlope(ground, x, z));
  const s = spec.stream!;
  const streamX = (z: number) => s.x + s.wander * fm.sin((z / s.wavelength) * 2 * Math.PI);
  const pathDist = (x: number, z: number) =>
    Math.min(...PATHS.flatMap((l) => l.slice(1).map((p, k) => segment(x, z, l[k], p))));
  const inside = (x: number, z: number) => x > spec.minX && x < spec.maxX && z > spec.minZ && z < spec.maxZ;
  const busy = (x: number, z: number, room: number) =>
    (spec.pads ?? []).some((p) => fm.hypot(x - p.x, z - p.z) < p.radius + 6 + room) ||
    (inside(x, z) && (pathDist(x, z) < 2.2 + room || Math.abs(x - streamX(z)) < s.width * 0.9 + room)) ||
    TOWN.some(([, tx, tz]) => fm.hypot(x - tx, z - tz) < 4 + room) ||
    // The hilltop landing stays open ground.
    fm.hypot(x - 95, z + 22) < 7 + room ||
    out.some((t) => fm.hypot(t.x - x, t.z - z) < room + SIZE[t.kind][0] * t.scale + 1);
  const put = (kind: Kind, x: number, z: number, scale: number, yaw = r() * Math.PI * 2) => {
    const [rad, height] = SIZE[kind];
    // Set into the ground at its lowest edge, deeper for rocks so no underside shows on a slope.
    let y = Infinity;
    for (let a = 0; a < 6; a++) y = Math.min(y, ground(x + fm.cos(a) * rad * scale, z + fm.sin(a) * rad * scale));
    y = Math.min(y, ground(x, z)) - (ROCKS.includes(kind) ? 0.18 * height * scale : 0.15);
    out.push({ kind, x, y, z, yaw, scale });
  };

  // Rocks along both banks of the stream, some boulders and a few outcrops in the gully.
  for (let z = spec.minZ + 10; z < spec.maxZ - 10; z += 3.2) {
    if (r() < 0.3) continue;
    const side = r() < 0.5 ? -1 : 1,
      x = streamX(z) + side * s.width * (1.15 + r() * 1.5),
      roll = r();
    const kind: Kind = roll < 0.12 ? "outcrop" : roll < 0.56 ? "rock_a" : "rock_b";
    const scale = kind === "outcrop" ? 0.45 + r() * 0.3 : 0.55 + r() * 1.1;
    if (!busy(x, z, 0.2)) put(kind, x, z, scale);
  }
  // The knoll: outcrops where it is steep, facing downhill, boulders between.
  const knoll = spec.hills[2];
  for (let i = 0; i < 140; i++) {
    const a = r() * Math.PI * 2,
      d = 3 + r() * knoll.radius * 1.4,
      x = knoll.x + fm.cos(a) * d,
      z = knoll.z + fm.sin(a) * d;
    const st = steep(x, z);
    if (st < 0.4 || !inside(x, z) || busy(x, z, 0.5)) continue;
    const big = st > 0.6 && r() < 0.6;
    put(
      big ? "outcrop" : r() < 0.5 ? "rock_a" : "rock_b",
      x,
      z,
      big ? 0.6 + r() * 0.6 : 0.6 + r() * 1.2,
      fm.atan2(...terrainSlope(ground, x, z)) + r() - 0.5,
    );
  }
  // Boulders scattered on the other slopes.
  for (let i = 0; i < 500; i++) {
    const x = spec.minX + 10 + r() * (spec.maxX - spec.minX - 20),
      z = spec.minZ + 10 + r() * (spec.maxZ - spec.minZ - 20);
    if (r() > 0.25 || steep(x, z) < 0.22 || busy(x, z, 0.5)) continue;
    put(r() < 0.5 ? "rock_a" : "rock_b", x, z, 0.4 + r() * 1.1);
  }
  // Trees, kept clear of the town, paths, stream and rocks. `fir` is the chance of a fir; a broadleaf is the small-leaved
  // tree, or one time in `oak` the big spreading one.
  const tree = (x: number, z: number, fir: number, oak = 0.3) => {
    if (busy(x, z, 2.2)) return;
    if (r() < fir) put("fir", x, z, 0.8 + r() * 0.45);
    else if (r() < oak) put("oak", x, z, 0.65 + r() * 0.35);
    else put("broad", x, z, 0.75 + r() * 0.35);
  };
  const wood = (
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    step: number,
    density: (x: number, z: number) => number,
    fir: (x: number, z: number) => number,
  ) => {
    for (let x = x0; x < x1; x += step)
      for (let z = z0; z < z1; z += step) {
        const px = x + (r() - 0.5) * step * 0.9,
          pz = z + (r() - 0.5) * step * 0.9;
        if (r() < density(px, pz)) tree(px, pz, fir(px, pz));
      }
  };
  const fall = (cx: number, cz: number, rad: number) => (x: number, z: number) => {
    const q = fm.hypot(x - cx, z - cz) / rad;
    return 0.9 * (1 - q * q);
  };
  // Mixed woods: broadleaf at the heart, firs gathering at the edge.
  const rim = (cx: number, cz: number, rad: number) => (x: number, z: number) =>
    0.1 + 0.75 * THREE.MathUtils.smoothstep(fm.hypot(x - cx, z - cz) / rad, 0.5, 0.9);
  // Clumps and clearings in the woods beyond, so the far edge reads as forest, not a hedge.
  const clump = (x: number, z: number) =>
    THREE.MathUtils.smoothstep(
      fm.sin(x * 0.031) * fm.sin(z * 0.037 + 1) + fm.sin(x * 0.011 + z * 0.013) * 0.6 + 0.35,
      0,
      0.7,
    ) * 0.8;
  wood(44, 118, 24, 88, 5.5, fall(76, 58, 42), rim(76, 58, 42));
  wood(150, 218, 50, 88, 6, fall(184, 74, 34), rim(184, 74, 34));
  wood(
    44,
    218,
    -88,
    88,
    16,
    (x, z) => (steep(x, z) < 0.6 ? 0.14 : 0),
    () => 0.2,
  );
  wood(226, 340, -180, 180, 8.5, clump, () => 0.45);
  wood(44, 226, 96, 180, 8.5, clump, () => 0.45);
  wood(44, 226, -180, -96, 8.5, clump, () => 0.45);
  // Broadleaf lines along the paths and both banks of the stream, with gaps.
  for (const line of PATHS)
    for (let k = 1; k < line.length; k++) {
      const [ax, az] = line[k - 1],
        [bx, bz] = line[k],
        len = fm.hypot(bx - ax, bz - az);
      for (let d = 3; d < len; d += 8 + r() * 4) {
        const side = r() < 0.5 ? -1 : 1,
          off = 4.5 + r() * 1.5;
        if (r() < 0.4)
          tree(
            ax + ((bx - ax) * d) / len - ((bz - az) / len) * off * side,
            az + ((bz - az) * d) / len + ((bx - ax) / len) * off * side,
            0,
            0.15,
          );
      }
    }
  for (let z = spec.minZ + 8; z < spec.maxZ - 8; z += 9 + r() * 5) {
    if (r() < 0.45) tree(streamX(z) + (r() < 0.5 ? -1 : 1) * (s.width * 1.6 + 2.5 + r() * 2), z, 0.1, 0.35);
  }
  // The town's cypresses, where the town plan stands them.
  for (const [name, x, z] of TOWN) if (name === "cypress") put("cypress", x, z, 0.9 + r() * 0.3, r() * Math.PI * 2);
  // Woods on the island beyond the hills and the yard, off the shore and the steeps.
  const g = spec.grid,
    island = (x: number, z: number) => terrainHeight(spec, x, z);
  if (g)
    for (let i = 0; i < 16000; i++) {
      // Every sample takes the same six numbers whether or not a tree stands: ground changed in one place moves no tree elsewhere.
      const x = g.minX + r() * (g.nx - 1) * g.cell,
        z = g.minZ + r() * (g.nz - 1) * g.cell,
        y = island(x, z),
        grows = r(),
        fir = r() < 0.45,
        yaw = r() * Math.PI * 2,
        scale = 0.9 + r() * 0.5;
      if (
        (x > spec.minX - 6 && x < spec.maxX + 6 && z > spec.minZ - 6 && z < spec.maxZ + 6) ||
        (Math.abs(x) < 70 && z > -230 && z < 70)
      )
        continue;
      if (y < SEA + 3 || fm.hypot(...terrainSlope(island, x, z)) > 0.6) continue;
      if (clear && x > clear[0] && x < clear[1] && z > clear[2] && z < clear[3]) continue;
      if (grows < clump(x * 0.55, z * 0.55) * 1.15)
        out.push({ kind: fir ? "fir" : "broad", x, y: y - 0.4, z, yaw, scale });
    }
  // Single trees standing about the town and on the open slope west of the hilltop.
  for (const [x, z] of [
    [78, -39],
    [128, 24],
    [127, -25],
    [184, -18],
    [183, 31],
    [158, 40],
  ])
    tree(x, z, 0, 0.5);
  return out;
}

const fract1 = (v: number) => v - Math.floor(v);
/** A fixed number in [0, 1) for a place on the ground. */
const posHash = (x: number, z: number) => fract1(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453);

/** Lit as a rounded crown, not as two flat cards. */
function roundNormals(geo: THREE.BufferGeometry): void {
  const p = geo.getAttribute("position"),
    nrm = geo.getAttribute("normal"),
    v = new THREE.Vector3();
  geo.computeBoundingBox();
  const mid = geo.boundingBox!.max.y * 0.55;
  for (let i = 0; i < p.count; i++) {
    v.set(p.getX(i), (p.getY(i) - mid) * 0.5 + 0.6, p.getZ(i)).normalize();
    nrm.setXYZ(i, v.x, v.y, v.z);
  }
}

/** A blade tuft: tapered, curving blades coloured dark at the root, lit as if facing up so it sits with the ground. */
function tuft(seed: number, tip: THREE.Color): THREE.BufferGeometry {
  const r = random(seed),
    pos: number[] = [],
    nrm: number[] = [],
    col: number[] = [],
    index: number[] = [];
  const root = new THREE.Color(0.07, 0.07, 0.025);
  for (let b = 0; b < 16; b++) {
    const a = r() * Math.PI * 2,
      d = r() * 0.12,
      h = 0.12 + r() * 0.26,
      lean = (0.2 + r() * 0.45) * h,
      w = 0.006 + r() * 0.007;
    const ox = Math.cos(a) * d,
      oz = Math.sin(a) * d,
      dx = Math.cos(a),
      dz = Math.sin(a),
      first = pos.length / 3;
    const shade = tip.clone().multiplyScalar(0.75 + r() * 0.45);
    for (const t of [0, 0.4, 0.75, 1]) {
      const cx = ox + dx * lean * t * t,
        cz = oz + dz * lean * t * t,
        y = h * t * (1 - 0.15 * t * t),
        hw = w * (1 - t);
      const c = root.clone().lerp(shade, Math.min(1, t * 1.3));
      for (const side of t === 1 ? [0] : [-1, 1]) {
        pos.push(cx - dz * hw * side, y, cz + dx * hw * side);
        nrm.push(dx * 0.25, 0.95, dz * 0.25);
        col.push(c.r, c.g, c.b);
      }
    }
    index.push(
      first,
      first + 1,
      first + 2,
      first + 1,
      first + 3,
      first + 2,
      first + 2,
      first + 3,
      first + 4,
      first + 3,
      first + 5,
      first + 4,
      first + 4,
      first + 5,
      first + 6,
    );
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(index);
  return g;
}

/** The instance matrix of placement `j` of `at` (x, y, z, cos(yaw) * scale, sin(yaw) * scale, scale, seed) into `into` at `o`. */
export function placeAt(into: Float32Array | number[], o: number, at: Float64Array, j: number): void {
  into[o] = at[j + 3];
  into[o + 1] = 0;
  into[o + 2] = -at[j + 4];
  into[o + 3] = 0;
  into[o + 4] = 0;
  into[o + 5] = at[j + 5];
  into[o + 6] = 0;
  into[o + 7] = 0;
  into[o + 8] = at[j + 4];
  into[o + 9] = 0;
  into[o + 10] = at[j + 3];
  into[o + 11] = 0;
  into[o + 12] = at[j];
  into[o + 13] = at[j + 1];
  into[o + 14] = at[j + 2];
  into[o + 15] = 1;
}

/** Each tree's shapes at scale 1 about its origin, sized by hand to the drawn wood.
 *  `stems`: capsules from a to b of radius r, which stop bullets and looks.
 *  `bodies`: runs of stems [first, count] whose stretch a body's eye could reach is cut into `boxes` boxes (treeBoxes). The oak's twin trunk is two lobes, each
 *  held whole, its air at the lobes accepted; past its forks, its four main stems and the thick south limb. */
const SHAPES: Record<
  TreeKind,
  {
    stems: [ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number][];
    bodies: [first: number, count: number, boxes: number][];
  }
> = {
  broad: {
    stems: [
      [-0.334, 0.2, -1.776, -0.25, 1.2, -1.82, 0.21],
      [-0.25, 1.2, -1.82, -0.14, 2.2, -1.64, 0.21],
      [-0.14, 2.2, -1.64, 0.03, 3.3, -1.36, 0.2],
    ],
    bodies: [[0, 3, 4]],
  },
  oak: {
    stems: [
      [0.23, 0.2, -0.11, 0.55, 3.8, -0.57, 0.42],
      [0.64, 0.3, 0.1, 1.25, 1.75, 0.15, 0.4],
      [-0.32, 2.5, -0.13, -1.42, 3.8, 0.05, 0.25],
      [1.12, 2.0, 0.28, 1.42, 3.8, 1.16, 0.3],
      [1.65, 1.9, 0.07, 2.66, 3.4, 0.2, 0.3],
      [0.0, 2.55, -1.0, -0.1, 2.75, -1.25, 0.22],
    ],
    bodies: [
      [0, 1, 3],
      [1, 1, 3],
      [2, 1, 3],
      [3, 1, 3],
      [4, 1, 4],
      [5, 1, 1],
    ],
  },
  fir: { stems: [[-0.034, 0.2, -0.037, -0.034, 4.5, -0.037, 0.22]], bodies: [[0, 1, 1]] },
  cypress: { stems: [[-0.009, 0.2, 0.042, -0.009, 4.5, 0.042, 0.21]], bodies: [[0, 1, 1]] },
};
/** A tree's boxes reach FOOT under the lowest ground near its stems (a tree set deep on a slope buries its foot) and REACH
 *  over the highest, past the highest eye (1.62 m standing, a jump's apex 1.06 m more). The rules keep a leaning eye 0.15 m
 *  off boxes (player.rs EYE_MARGIN): a box at most HOLD inside a stem's bounds keeps every eye out of its capsule. */
const FOOT = 0.2,
  REACH = 2.8,
  ABOUT = 0.65,
  HOLD = 0.145;

/** The farthest along `axis` (0 x, 2 z; `sign` -1 for the least) capsule c reaches between heights lo and hi; -Infinity if it misses them. */
function reach({ a, b, r }: Capsule, lo: number, hi: number, axis: 0 | 2, sign: number): number {
  let best = -Infinity;
  for (const e of [a, b]) if (e[1] >= lo && e[1] <= hi) best = Math.max(best, sign * e[axis] + r);
  const dx = sign * (b[axis] - a[axis]),
    dy = b[1] - a[1];
  for (const h of [lo, hi]) {
    if (!dy) {
      if (Math.abs(h - a[1]) <= r)
        best = Math.max(best, Math.max(sign * a[axis], sign * b[axis]) + Math.sqrt(r * r - (h - a[1]) ** 2));
      continue;
    }
    // At height h the axis point a + u(b - a) is t = h - y(u) below it; its section reaches C - k t + sqrt(r² - t²) along the axis.
    const k = dx / dy,
      t0 = Math.max(-r, Math.min(h - a[1], h - b[1])),
      t1 = Math.min(r, Math.max(h - a[1], h - b[1]));
    if (t0 > t1) continue;
    const t = Math.max(t0, Math.min(t1, (-k * r) / Math.sqrt(1 + k * k)));
    best = Math.max(best, sign * a[axis] + k * (h - a[1]) - k * t + Math.sqrt(r * r - t * t));
  }
  return best;
}

/** A tree's stems as the rules' capsules, which stop bullets and looks, turned and scaled with it (fm's sines: client and
 *  server bake the same world). */
function treeCapsules(t: Thing & { kind: TreeKind }): Capsule[] {
  const c = fm.cos(t.yaw) * t.scale,
    s = fm.sin(t.yaw) * t.scale,
    w = (x: number, y: number, z: number): [number, number, number] => [
      t.x + c * x + s * z,
      t.y + y * t.scale,
      t.z - s * x + c * z,
    ];
  return SHAPES[t.kind].stems.map(([ax, ay, az, bx, by, bz, r]) => ({
    a: w(ax, ay, az),
    b: w(bx, by, bz),
    r: r * t.scale,
  }));
}

/** The boxes bodies meet at a tree, sheer in the world (treeSheer) so nothing stands on or climbs them: each run of its
 *  `bodies`, where it comes lower than REACH over the ground within ABOUT of it, cut into equal heights, each box the
 *  run's bounds there less HOLD, or less only the square inscribed in a straight stem: a low limb blocks a body as the
 *  limb would, and a high one has none. */
function treeBoxes(t: Thing & { kind: TreeKind }, ground: (x: number, z: number) => number): Box[] {
  const out: Box[] = [],
    caps = treeCapsules(t);
  for (const [first, count, n] of SHAPES[t.kind].bodies) {
    const run = caps.slice(first, first + count),
      ends = run.flatMap((c) => [c.a, c.b]),
      r = Math.max(...run.map((c) => c.r));
    const x0 = Math.min(...ends.map((e) => e[0])) - r - ABOUT,
      x1 = Math.max(...ends.map((e) => e[0])) + r + ABOUT;
    const z0 = Math.min(...ends.map((e) => e[2])) - r - ABOUT,
      z1 = Math.max(...ends.map((e) => e[2])) + r + ABOUT;
    const gs = [ground(x0, z0), ground(x1, z0), ground(x0, z1), ground(x1, z1), ground((x0 + x1) / 2, (z0 + z1) / 2)];
    const y0 = Math.max(Math.min(...run.map((c) => Math.min(c.a[1], c.b[1]) - c.r)), Math.min(...gs) - FOOT);
    const y1 = Math.min(Math.max(...run.map((c) => Math.max(c.a[1], c.b[1]) + c.r)), Math.max(...gs) + REACH);
    // Cut where the stems have moved sideways by equal amounts, so a bent run's leaning stretch takes more boxes.
    const knots = [y0, ...run.flatMap((c) => [c.a[1], c.b[1]]).filter((y) => y > y0 && y < y1), y1].sort(
      (p, q) => p - q,
    );
    const axis = (y: number) => {
      const c = run.find((c) => y <= c.b[1] + 1e-9) ?? run[count - 1],
        u = Math.min(1, Math.max(0, (y - c.a[1]) / (c.b[1] - c.a[1] || 1)));
      return [c.a[0] + u * (c.b[0] - c.a[0]), c.a[2] + u * (c.b[2] - c.a[2])];
    };
    const moved = [0];
    for (let i = 1; i < knots.length; i++) {
      const p = axis(knots[i - 1]),
        q = axis(knots[i]);
      moved.push(moved[i - 1] + Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]) + 1e-6 * (knots[i] - knots[i - 1]));
    }
    const at = (m: number) => {
      const i = Math.max(
        1,
        moved.findIndex((v) => v >= m - 1e-12),
      );
      return knots[i - 1] + ((knots[i] - knots[i - 1]) * (m - moved[i - 1])) / (moved[i] - moved[i - 1] || 1);
    };
    for (let k = 0; k < n && y1 > y0; k++) {
      const lo = k ? at((moved[moved.length - 1] * k) / n) : y0,
        hi = k < n - 1 ? at((moved[moved.length - 1] * (k + 1)) / n) : y1;
      const [ax, bx, az, bz] = (
        [
          [0, -1],
          [0, 1],
          [2, -1],
          [2, 1],
        ] as const
      ).map(([axis, sign]) => sign * Math.max(...run.map((c) => reach(c, lo, hi, axis, sign))));
      const hx = (bx - ax) / 2,
        hz = (bz - az) / 2,
        inset = Math.min(HOLD, r * (1 - Math.SQRT1_2) + 2 * (Math.max(hx, hz) - r));
      const mx = (ax + bx) / 2,
        mz = (az + bz) / 2,
        sx = Math.max(0.01, hx - inset),
        sz = Math.max(0.01, hz - inset);
      out.push({ min: [mx - sx, lo, mz - sz], max: [mx + sx, hi, mz + sz], mat: "wood" });
    }
  }
  return out;
}

/** The boxes a player collides with for a scatter plan, in plan order: every tree's (the town's cypresses too) and big rocks'. */
export function scatterBoxes(plan: Thing[], ground: (x: number, z: number) => number): Box[] {
  const boxes: Box[] = [];
  for (const t of plan) {
    const [rad, height] = SIZE[t.kind];
    if (isTree(t)) boxes.push(...treeBoxes(t, ground));
    else if (height * t.scale > 0.75) {
      // Inside the rock's outline at any turn, and below its top, so the box is never felt where there is no stone.
      const half = rad * t.scale * 0.62;
      boxes.push({
        min: [t.x - half, t.y, t.z - half],
        max: [t.x + half, t.y + height * t.scale * 0.85, t.z + half],
        mat: "stone",
      });
    }
  }
  return boxes;
}

/** The capsules of a scatter plan's trees, in plan order. */
export const scatterCapsules = (plan: Thing[]): Capsule[] => plan.filter(isTree).flatMap(treeCapsules);

/** Where a scatter list's tree boxes stand in a world whose boxes start with it at `first`: its sheer marks, and its
 *  body-only marks (bullets and sight meet the trees' capsules, not these). */
export const treeSheer = (scatter: readonly Box[], first: number): number[] =>
  scatter.flatMap((b, i) => (b.mat === "wood" ? [first + i] : []));

/** Draws the plan, gives the sim boxes for trunks and big rocks, and returns the per-frame update that
 *  swaps near and far versions and scatters ground cover around the camera. */
export async function createScatter(
  scene: THREE.Scene,
  boxes: Box[],
  spec: TerrainSpec,
  plan: Thing[],
  preset: string,
): Promise<(camera: THREE.Camera, dt: number) => void> {
  const kit = await new GLTFLoader().loadAsync("/models/scatter.glb").catch((e) => {
    throw new Error(`/models/scatter.glb is missing or not a model (${e instanceof Error ? e.message : e})`);
  });
  const parts = (name: string) => {
    const found: THREE.Mesh[] = [];
    kit.scene.getObjectByName(name)?.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) found.push(o as THREE.Mesh);
    });
    return found;
  };
  const plantPart = (name: string) => {
    const found = parts(name)[0];
    if (!found) throw new Error(`/models/scatter.glb has no ${name} (an older kit)`);
    return found;
  };
  checkFarSunCrowns((kind) => {
    const tree = kit.scene.getObjectByName(kind)!,
      box = new THREE.Box3();
    for (const m of parts(kind))
      if ((m === tree || m.parent === tree) && /^leaf/.test((m.material as THREE.Material).name)) {
        m.geometry.computeBoundingBox();
        box.union(m.geometry.boundingBox!);
      }
    return [box.min.toArray(), box.max.toArray()];
  });
  // Leaves and fronds are cut-out cards; rocks darken into the soil at their base, where the ground mesh turns to dirt.
  const dressed = new Map<THREE.Material, THREE.Material>();
  const dress = (m: THREE.MeshStandardMaterial, geo: THREE.BufferGeometry, rock: boolean) => {
    if (rock) {
      geo.computeBoundingBox();
      const p = geo.getAttribute("position"),
        h = geo.boundingBox!.max.y,
        rise = new Float32Array(p.count);
      for (let i = 0; i < p.count; i++) rise[i] = p.getY(i) / h;
      geo.setAttribute("rise", new THREE.BufferAttribute(rise, 1));
    }
    if (!dressed.has(m)) {
      let d: THREE.Material = m;
      if (rock) {
        // Two-sided: the outcrop scan is an open shell, and from behind its culled back left only slivers in the sky.
        const n = new THREE.MeshStandardNodeMaterial({
          normalMap: m.normalMap,
          normalScale: m.normalScale.clone(),
          roughnessMap: m.roughnessMap,
          aoMap: m.aoMap,
          roughness: 1,
          metalness: 0,
          side: THREE.DoubleSide,
        });
        n.colorNode = texture(m.map!, uv()).rgb.mul(
          mix(vec3(0.42, 0.38, 0.3), vec3(1), smoothstep(0.1, 0.32, attribute("rise", "float"))),
        );
        d = n;
      } else if (m.map && !m.name.includes("trunk") && !m.name.includes("branches")) {
        m.alphaTest = 0.22;
        m.transparent = false;
        m.side = THREE.DoubleSide;
      }
      dressed.set(m, d);
    }
    return dressed.get(m)!;
  };

  // Trees: every part is dithered by a per-instance swap (x: when it began on `clock`, y: 1 coming in, -1 going out; the
  // two levels of one swap share x, so each pixel is drawn by exactly one) and tinted by a per-instance seed (z). The noise
  // moves every frame so the temporal anti-aliasing blends a swap into a cross-fade instead of holding a screen pattern.
  // The clock and the noise's phase are in the render group: sent once a render, not once a tree draw.
  const lod = attribute("lod", "vec3"),
    clock = uniform(0).setGroup(renderGroup),
    phase = uniform(0).setGroup(renderGroup);
  const noise = fract(
    float(52.9829189).mul(fract(dot(screenCoordinate.xy.add(phase.mul(5.588238)), vec2(0.06711056, 0.00583715)))),
  );
  const shown = clock.sub(lod.x).div(SWAP_TIME).clamp(0, 1);
  const keep = select(lod.y.greaterThan(0), noise.lessThan(shown), noise.greaterThanEqual(shown));
  // The light's own position, shared: a SunLight shines from it towards the origin, and a moved sun moves the glow.
  const sun = scene.getObjectsByProperty("isSunLight", true)[0]?.position;
  if (!sun) throw new Error("createScatter: the scene has no SunLight to light the leaves towards");
  const toSun = uniform(sun);
  // Leaves go with the same gusts as the grass: the crown leans downwind, up to 35 cm at its top, and each card flutters
  // quickly on its own. Trunks stay, and with them the bullet holes laid on them.
  const up: N = positionGeometry.y.div(7).clamp(0, 1);
  // Wrapped in doubles: hours of frame clock times 7 inside the sine leave 32 bits no fraction.
  const flutterAt = uniform(0).onRenderUpdate(() => (frameClock.value * 7) % (2 * Math.PI));
  const flutter: N = flutterAt
    .add(lod.z.mul(50))
    .add(positionGeometry.x.add(positionGeometry.z).mul(3))
    .sin()
    .mul(0.06);
  const blow: N = gust(positionLocal.xz);
  const sway: N = positionLocal.add(
    vec3(wind.x, 0, wind.y)
      .mul(blow.mul(up).mul(0.35))
      .add(vec3(wind.x, 0.5, wind.y).mul(flutter.mul(blow)))
      .mul(up),
  );
  const treeMaterials = new Map<THREE.Material, THREE.MeshStandardNodeMaterial>();
  // A cut-out shader cannot be rejected before it runs, so every card behind the nearest was lit in full. Each leaf card is
  // drawn first by a cheap cut-out pass that writes depth only; the lit pass then writes none, so hidden pixels are
  // rejected before shading. It draws only where its depth equals the pre-pass's, so nothing else gains or loses a pixel to a
  // leaf; both shaders place the vertex by the same code, which measured exact on Metal and on Direct3D.
  const leafDepth = new Map<THREE.Material, THREE.MeshBasicNodeMaterial>();
  const treeMaterial = (m: THREE.MeshStandardMaterial) => {
    if (treeMaterials.has(m)) return treeMaterials.get(m)!;
    const leaf = m.name.startsWith("leaf_");
    const n = new THREE.MeshStandardNodeMaterial({
      normalMap: m.name.endsWith("_imp") ? null : m.normalMap,
      normalScale: m.normalScale.clone(),
      roughnessMap: m.roughnessMap,
      roughness: leaf ? 0.85 : 1,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    n.maskNode = keep;
    if (leaf) {
      const tex = texture(m.map!, uv());
      // The impostor's cards, unshadowed by any crown, light paler than the reduced crown they replace: IMPOSTOR_TINT evens them.
      const albedo = tex.rgb
        .mul(mix(vec3(0.82, 0.9, 0.78), vec3(1.12, 1.04, 0.86), lod.z))
        .mul(m.name.includes("cypress") ? vec3(0.5, 0.6, 0.48) : vec3(1))
        .mul(m.name.endsWith("_imp") ? IMPOSTOR_TINT : vec3(1));
      n.colorNode = albedo;
      // Alpha grown with the mip level, so far crowns keep their coverage instead of thinning to scattered flecks.
      const tx = dFdx(uv()).mul(512),
        ty = dFdy(uv()).mul(512);
      n.opacityNode = tex.a.mul(
        max(log2(max(dot(tx, tx), dot(ty, ty))).mul(0.5), 0)
          .mul(0.25)
          .add(1),
      );
      n.alphaTest = 0.5;
      n.positionNode = sway;
      if (!m.name.endsWith("_imp")) {
        const d = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, colorWrite: false, alphaTest: 0.5 });
        d.maskNode = keep;
        d.opacityNode = n.opacityNode;
        d.positionNode = sway;
        d.name = `${m.name}_depth`;
        n.depthWrite = false;
        n.depthFunc = THREE.EqualDepth;
        // Two shader programs must give one position bit for bit for the equal test: without the mark a card may round
        // them apart, and the lit leaf would then be refused over depth already written (specks through every crown).
        d.contextNode = context({ invariant: true });
        n.contextNode = context({ invariant: true });
        leafDepth.set(n, d);
      }
      // Sunlight through the leaves when looking towards the sun.
      const facing = max(dot(normalize(positionWorld.sub(cameraPosition)), normalize(toSun)), 0);
      n.emissiveNode = albedo
        .mul(vec3(0.9, 0.85, 0.45))
        .mul(pow(facing, 4))
        .mul(0.9);
    } else n.map = m.map;
    n.name = m.name;
    treeMaterials.set(m, n);
    return n;
  };
  type Level = { meshes: THREE.InstancedMesh[]; lod: THREE.InstancedBufferAttribute[] };
  type Batch = { things: Thing[]; levels: Level[] };
  const batches: Batch[] = (["rock_a", "rock_b", "outcrop", ...TREES] as Kind[]).map((kind) => {
    const things = plan.filter((t) => t.kind === kind),
      rock = ROCKS.includes(kind),
      tree = isTree({ kind });
    const make = (name: string, shadow: boolean): Level => {
      const level: Level = { meshes: [], lod: [] };
      for (const m of parts(name)) {
        const material = m.material as THREE.MeshStandardMaterial;
        if (tree) {
          const a = new THREE.InstancedBufferAttribute(new Float32Array(things.length * 3), 3);
          m.geometry.setAttribute("lod", a);
          level.lod.push(a);
        }
        if (name.endsWith("_imp")) roundNormals(m.geometry);
        const mesh = new THREE.InstancedMesh(
          m.geometry,
          tree ? treeMaterial(material) : dress(material, m.geometry, rock),
          things.length,
        );
        mesh.castShadow = shadow;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        mesh.count = 0;
        // Bullet holes are laid on the near meshes of trunks (a fir's is its "branches") and rocks; not the leaves' cards.
        mesh.userData.fixed = shadow && name === kind && !/^leaf/.test(material.name);
        scene.add(mesh);
        level.meshes.push(mesh);
        const depth = leafDepth.get(mesh.material as THREE.Material);
        if (depth) {
          const pre = new THREE.InstancedMesh(m.geometry, depth, things.length);
          pre.instanceMatrix = mesh.instanceMatrix;
          pre.renderOrder = -1;
          pre.frustumCulled = false;
          pre.count = 0;
          scene.add(pre);
          level.meshes.push(pre);
        }
      }
      return level;
    };
    return {
      things,
      levels: tree
        ? [make(kind, true), make(`${kind}_far`, true), make(`${kind}_imp`, false)]
        : [make(kind, true), make(`${kind}_far`, false)],
    };
  });
  const seed = (t: Thing) => posHash(t.x, t.z);

  boxes.push(...scatterBoxes(plan, (x, z) => terrainHeight(spec, x, z)));

  // Ground cover: candidates on a jittered half-metre grid, kept by how much grows there, binned by 8 m cell.
  const ground = (x: number, z: number) => terrainHeight(spec, x, z),
    s = spec.stream!,
    CELL = COVER_CELL,
    STEP = 0.42;
  const { grassShare, reach, plantReach } = coverFor(preset);
  const covers = [
    { geo: tuft(1, new THREE.Color(0.3, 0.3, 0.1)), share: 0 },
    { geo: tuft(2, new THREE.Color(0.48, 0.38, 0.17)), share: 0 },
    ...[
      ["fern", 0.6],
      ["shrub", 1.6],
      ["fern_far", 0.6],
      ["shrub_far", 1.6],
    ].map(([name, size]) => ({
      geo: plantPart(name as string).geometry,
      size: size as number,
      mat: plantPart(name as string).material as THREE.MeshStandardMaterial,
      far: (name as string).endsWith("_far"),
    })),
  ];
  // Ferns and shrubs are binned apart from grass: they are looked for three times as far, and the grass is the many.
  const grassCells = new Map<number, number[][]>(),
    plantCells = new Map<number, number[][]>();
  const onHills = plan.filter(
    (t) => t.x > spec.minX - 6 && t.x < spec.maxX + 6 && t.z > spec.minZ - 6 && t.z < spec.maxZ + 6,
  );
  const trees: Thing[] = onHills.filter(isTree),
    rocks = onHills.filter((t) => ROCKS.includes(t.kind));
  const near = (list: Thing[], x: number, z: number, lo: number, hi: number) =>
    list.some((t) => {
      const d = Math.hypot(t.x - x, t.z - z) - SIZE[t.kind][0] * t.scale * (ROCKS.includes(t.kind) ? 0.8 : 1);
      return d > lo && d < hi;
    });
  const inRock = (x: number, z: number) =>
    rocks.some((t) => Math.hypot(t.x - x, t.z - z) < SIZE[t.kind][0] * t.scale * 0.7);
  // None where the docks, a dock's length from their middle, are out of its reach of all these hills: nobody comes nearer.
  const seen = DOCK_AT[0] - 100 - plantReach < spec.maxX,
    nx = seen ? Math.floor((spec.maxX - spec.minX) / STEP) : 0,
    nz = Math.floor((spec.maxZ - spec.minZ) / STEP);
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nz; j++) {
      const h = random(i * 7919 + j * 104729 + 13),
        x = spec.minX + (i + h()) * STEP,
        z = spec.minZ + (j + h()) * STEP;
      const off = Math.abs(x - (s.x + s.wander * Math.sin((z / s.wavelength) * 2 * Math.PI)));
      if (off < s.width * 0.75 || (spec.pads ?? []).some((p) => Math.hypot(x - p.x, z - p.z) < p.radius + 1)) continue;
      const pd = Math.min(...PATHS.flatMap((l) => l.slice(1).map((p, k) => segment(x, z, l[k], p))));
      if (pd < 1) continue;
      const st = Math.hypot(...terrainSlope(ground, x, z));
      let grow = 0.6 * (1 - THREE.MathUtils.smoothstep(st, 0.55, 1)),
        plant = 0.03;
      const edge = pd < 2.8 || off < s.width * 2.2;
      if (edge) {
        grow *= 2.2;
        plant = 0.12;
      }
      const cx = Math.floor(x / CELL),
        cz = Math.floor(z / CELL),
        key = cx * 4096 + cz;
      const local = trees.concat(rocks).filter((t) => Math.abs(t.x - x) < 6 && Math.abs(t.z - z) < 6);
      if (local.length) {
        if (inRock(x, z)) continue;
        if (near(local, x, z, 0, 3.5)) {
          grow *= 2.4;
          plant = 0.35;
        }
      }
      if (h() > grow) continue;
      const roll = h(),
        type =
          roll < plant
            ? roll < plant * 0.55
              ? 2
              : 3
            : h() < 0.35 + THREE.MathUtils.smoothstep(ground(x, z), 6, 13) * 0.4
              ? 1
              : 0;
      const cells = type > 1 ? plantCells : grassCells;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key)!.push([type, x, ground(x, z) - 0.03, z, h() * Math.PI * 2, 0.75 + h() * 0.6, h()]);
    }
  const grassMat = new THREE.MeshStandardNodeMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9 });
  grassMat.positionNode = coverNode(reach);
  // Ferns and shrubs as node materials of their own, copied the way the renderer converts a plain one, to carry the growth.
  const plantMat = (m: THREE.Material, far: boolean) => {
    let made: THREE.MeshBasicNodeMaterial | THREE.MeshStandardNodeMaterial;
    {
      const n = new THREE.MeshStandardNodeMaterial() as unknown as Record<string, unknown>;
      for (const key in m) if (key !== "id" && key !== "uuid") n[key] = (m as unknown as Record<string, unknown>)[key];
      made = n as unknown as THREE.MeshStandardNodeMaterial;
    }
    made.positionNode = coverNode(plantReach);
    // The kit has stored cut-outs as blended, which the loader draws without depth: a plant hides what stands behind it.
    made.transparent = false;
    made.depthWrite = made.depthTest = true;
    made.maskNode = plantKeep(far);
    return made;
  };
  const coverGrows = covers.map((c) => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(30000 * 4), 4);
    c.geo.setAttribute("grow", a);
    return a;
  });
  const coverMeshes = covers.map((c) => {
    const mesh = new THREE.InstancedMesh(
      c.geo,
      "mat" in c ? plantMat(dress(c.mat!, c.geo, false), c.far!) : grassMat,
      30000,
    );
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);
    return mesh;
  });

  // The per-frame update runs its inner loops only every metre or two, so they spend much of their time in V8's
  // unoptimised tiers, where every number passed to a call or read from a plain array is boxed: they are kept to typed
  // arrays and inline arithmetic, with nothing called per instance (55 KB of garbage a frame walking, before).
  const grassData = packCover(grassCells, reach, grassShare),
    plantData = packCover(plantCells, plantReach);
  const coverSize = Float64Array.from(covers, (c) => ("size" in c ? c.size! : 1));
  const coverArrays = coverMeshes.map((m) => m.instanceMatrix.array as Float32Array),
    coverCounts = new Int32Array(covers.length);
  const placed = batches.map((b) => ({
    // x, y, z, cos(yaw) * scale, sin(yaw) * scale, scale, seed: as `matrix` and `seed` work them out.
    at: Float64Array.from(
      b.things.flatMap((t) => [t.x, t.y, t.z, Math.cos(t.yaw) * t.scale, Math.sin(t.yaw) * t.scale, t.scale, seed(t)]),
    ),
    matrices: b.levels.map((l) => [...new Set(l.meshes.map((m) => m.instanceMatrix.array as Float32Array))]),
    lods: b.levels.map((l) => l.lod.map((a) => a.array as Float32Array)),
    counts: new Int32Array(b.levels.length),
    // Per tree: the level it shows (b.levels.length past the last, -1 not yet placed), the one it is leaving and since when.
    level: new Int8Array(b.things.length).fill(-1),
    leaving: new Int8Array(b.things.length).fill(-1),
    since: new Float64Array(b.things.length).fill(-1e6),
  }));
  let now = 0,
    settle = 0;
  // Every placement, drawn near or not, so range.ts lays a mark on the near shape at any distance from the viewer, from
  // any shooter. A rock's rules box sits inside it, the drawn surface up to its radius (`sunk`, at scale 1) before the box.
  placed.forEach((p, n) => {
    const kind = batches[n].things[0]?.kind,
      sunk = kind && ROCKS.includes(kind) ? SIZE[kind][0] : 0;
    for (const m of batches[n].levels[0].meshes) if (m.userData.fixed) m.userData.placed = { at: p.at, sunk, kind };
  });
  const last = new THREE.Vector3(Infinity, 0, 0),
    coverAt = new THREE.Vector3(Infinity, 0, 0);
  const all = [...batches.flatMap((b) => b.levels.flatMap((l) => l.meshes)), ...coverMeshes];
  let first = true;
  const p = new THREE.Vector3();
  const placeTrees = (px: number, pz: number) => {
    for (let n = 0; n < batches.length; n++) {
      const b = batches[n],
        { at, matrices, lods, counts, level, leaving, since } = placed[n],
        levels = b.levels.length;
      counts.fill(0);
      for (let j = 0; j < at.length; j += 7) {
        const d = Math.hypot(at[j] - px, at[j + 2] - pz);
        if (levels === 2) {
          const k = d < NEAR ? 0 : 1,
            o = counts[k]++ * 16;
          for (let q = 0; q < matrices[k].length; q++) placeAt(matrices[k][q], o, at, j);
          continue;
        }
        const i = j / 7;
        let k = level[i];
        if (k < 0) for (k = 0; k < levels && d >= TREE_LEVELS[k];) k++;
        else {
          while (k < levels && d > TREE_LEVELS[k] + SWAP_SLACK) k++;
          while (k > 0 && d < TREE_LEVELS[k - 1] - SWAP_SLACK) k--;
          if (k !== level[i]) {
            const run = now - since[i];
            since[i] = k === leaving[i] && run < SWAP_TIME ? now - (SWAP_TIME - run) : now;
            leaving[i] = level[i];
          }
        }
        level[i] = k;
        if (leaving[i] >= 0 && now >= since[i] + SWAP_TIME) leaving[i] = -1;
        else if (leaving[i] >= 0) settle = Math.max(settle, since[i] + SWAP_TIME);
        for (let w = 0; w < 2; w++) {
          const l = w ? leaving[i] : k;
          if (l < 0 || l >= levels) continue;
          const c = counts[l]++;
          for (let q = 0; q < matrices[l].length; q++) placeAt(matrices[l][q], c * 16, at, j);
          for (let q = 0; q < lods[l].length; q++) {
            lods[l][q][c * 3] = since[i];
            lods[l][q][c * 3 + 1] = w ? -1 : 1;
            lods[l][q][c * 3 + 2] = at[j + 6];
          }
        }
      }
      for (let k = 0; k < levels; k++) {
        const level = b.levels[k];
        for (let q = 0; q < level.meshes.length; q++) {
          level.meshes[q].count = counts[k];
          level.meshes[q].instanceMatrix.needsUpdate = true;
        }
        for (let q = 0; q < level.lod.length; q++) level.lod[q].needsUpdate = true;
      }
    }
  };
  const coverGrowArrays = coverGrows.map((a) => a.array as Float32Array);
  const placeCover = (px: number, pz: number) => {
    fillCover(
      grassData,
      plantData,
      px,
      pz,
      reach,
      plantReach,
      coverSize,
      coverArrays,
      coverGrowArrays,
      coverCounts,
      30000,
      PLANT_FAR,
    );
    for (let k = 0; k < coverMeshes.length; k++) {
      coverMeshes[k].count = coverCounts[k];
      coverMeshes[k].instanceMatrix.needsUpdate = true;
      coverGrows[k].needsUpdate = true;
    }
  };
  return (camera, dt) => {
    camera.getWorldPosition(p);
    now += dt;
    clock.value = now;
    phase.value = (phase.value + 1) % 64;
    // Placed again once the swaps under way have ended, so the levels left stop being drawn (their pixels are masked by
    // then, their vertices are not): once a burst of swaps, at most the rate of a sprint's steps, and the metre steps
    // keep their own count.
    const step = p.distanceToSquared(last) > 1;
    if (step || (settle && now >= settle)) {
      if (step) last.copy(p);
      settle = 0;
      placeTrees(p.x, p.z);
    }
    if (p.distanceToSquared(coverAt) > COVER_STEP ** 2) {
      coverAt.copy(p);
      placeCover(p.x, p.z);
    }
    showFilled(all, first);
    first = false;
  };
}

/** A mesh with no instances draws nothing but still costs each pass its setup: it is left out. On the first frame
 * every mesh is drawn, so each has its pipelines before its first instances arrive. */
function showFilled(meshes: readonly THREE.InstancedMesh[], first: boolean): void {
  for (const m of meshes) m.visible = first || m.count > 0;
}
