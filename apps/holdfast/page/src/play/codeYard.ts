// Trial: a small container yard whose buildings, props and surfaces are all made by code, after Saltline's
// . The container follows its builder; the other props and the shed are written to its
// sizes. Its solids are the dock's kinds' (sim/dock.ts codeYardBoxes). Static geometry is merged into one mesh per material.
import * as THREE from "three/webgpu";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  abs,
  attribute,
  dot,
  float,
  floor,
  fract,
  length,
  mat3,
  max,
  mix,
  mx_noise_float,
  positionWorld,
  sin,
  smoothstep,
  step,
  texture,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import { saltMaterial, type SaltSet, type SaltSurface } from "../render/saltline/bake.ts";
import { SET_DEFS } from "../render/saltline/glsl.ts";
import type { N } from "../render/noise.ts";
import type { SunLight } from "three/addons/lights/SunLight.js";
import { drawShared, type Part } from "../world/merge.ts";
import { CODE_YARD, CODE_YARD_LAYOUT as LAYOUT, PAINT, type Item } from "../sim/dock.ts";

export { CODE_YARD, LAYOUT };

export type RGB = [number, number, number];
export type Col = RGB | ((x: number, y: number, z: number) => RGB);
/** Ground paint by layer, lowest first: a higher layer is drawn over a lower one wherever they meet (addParts). */
const MARKS = ["mark1", "mark2", "mark3", "mark4"] as const;
type Mark = (typeof MARKS)[number];
export type Mat = "paint" | "wood" | "steel" | "cladding" | "ground" | "floor" | Mark;
/** The baked set each material lays on. */
export const SHEET: Record<Mat, string> = {
  paint: "paint",
  wood: "wood",
  steel: "rust",
  cladding: "corrugated",
  ground: "concrete",
  floor: "concrete",
  mark1: "paint",
  mark2: "paint",
  mark3: "paint",
  mark4: "paint",
};

// Saltline's seeded random (Fl), value noise (Jn), smoothstep (H0) and colour lerp (Qr).
export function rng(seed: number): () => number {
  let e = ((seed | 0) * 2654435761) | 0;
  return () => {
    e = (e + 1831565813) | 0;
    let t = Math.imul(e ^ (e >>> 15), 1 | e);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (x: number, y: number) => {
  const t = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return t - Math.floor(t);
};
// The four corners' hashes of the cells last asked for: a surface's points crowd into few cells, and the sines are most of the cost.
const CELLS = 4096,
  cellI = new Float64Array(CELLS).fill(NaN),
  cellJ = new Float64Array(CELLS),
  corners = new Float64Array(CELLS * 4);
export function noise(x: number, y: number): number {
  const i = Math.floor(x),
    j = Math.floor(y),
    s = x - i,
    o = y - j,
    r = s * s * (3 - 2 * s),
    a = o * o * (3 - 2 * o);
  const at = (Math.imul(i, 73) + Math.imul(j, 1571)) & (CELLS - 1),
    k = at * 4;
  if (cellI[at] !== i || cellJ[at] !== j) {
    cellI[at] = i;
    cellJ[at] = j;
    corners[k] = hash(i, j);
    corners[k + 1] = hash(i + 1, j);
    corners[k + 2] = hash(i, j + 1);
    corners[k + 3] = hash(i + 1, j + 1);
  }
  const l = corners[k],
    c = corners[k + 1],
    u = corners[k + 2],
    f = corners[k + 3];
  return l + (c - l) * r + (u - l) * a + (l - c - u + f) * r * a;
}
export const sstep = (a: number, b: number, t: number) => {
  const i = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return i * i * (3 - 2 * i);
};
export const lerp3 = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
/** How readily paint and steel wear at a point, 0 to 1: unless an object says otherwise, most near the ground. */
const baseWear = (_x: number, y: number) => 0.15 + 0.5 * sstep(0.45, 0.05, y);

// Saltline's paint colours (Dl), as linear RGB for the per-vertex paint attribute.
export const paintOf = (name: string): RGB => new THREE.Color(PAINT[name]).toArray() as RGB;

/** Copies whose places are within this of each other must not lay a shared sheet alike on pieces of one shape. */
export const NEAR = 15;

/** Hands each piece a lay of its sheet (a flip each way and a shift in quarter repeats) that no piece of the same shape
 *  has in its own copy or in one within NEAR. Sixty-four lays; the yard's most alike pieces that near are forty. */
export class Lays {
  private used = new Map<string, { lay: number; at: number[] }[]>();
  take(mat: Mat, uv: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, at: number[]): number {
    let h = uv.count;
    for (let i = 1; i < uv.count; i++)
      h =
        (Math.imul(h, 31) +
          Math.round(Math.abs(uv.getX(i) - uv.getX(0)) * 100) * 7919 +
          Math.round(Math.abs(uv.getY(i) - uv.getY(0)) * 100)) |
        0;
    const like = this.used.get(`${mat}${h}`) ?? [],
      taken = new Set(
        like.filter((l) => Math.hypot(l.at[0] - at[0], l.at[1] - at[1], l.at[2] - at[2]) <= NEAR).map((l) => l.lay),
      );
    let lay = 0;
    for (let m = 0; m < 64; m++) {
      // The corrugated sheet's rib shading runs across u: it moves only along the ribs.
      lay = (((like.length + m) * 37) % 64) & (mat === "cladding" ? ~12 : ~0);
      if (!taken.has(lay)) break;
    }
    like.push({ lay, at });
    this.used.set(`${mat}${h}`, like);
    return lay;
  }
}

/** Collects parts per material, each with its colour and paint, in the frame set by `at`. */
type Vert = [number[], number[]];
/** A box with its edges and corners cut at r and the normals bent across each cut, as a one-segment rounded box's are,
 *  in 44 triangles where three's RoundedBoxGeometry spends 108. */
export function bevelBox(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
  const H = [w / 2, h / 2, d / 2],
    I = H.map((v) => Math.max(0, v - r)),
    g = new THREE.BufferGeometry();
  let pos: ArrayLike<number>, nor: ArrayLike<number>;
  if (r > 0 && I.every((v) => v > 0)) {
    // Every box with a cut and a face left has the same points, each a sign times the half size or the half face: laid out once.
    bevel ??= (([p, n]) => ({
      sign: p.map(Math.sign),
      face: p.map((v, k) => Math.abs(v) < (k % 3) + 2),
      nor: new Float32Array(n),
    }))(bevelPoints([2, 3, 4], [1, 2, 3]));
    const { sign, face } = bevel,
      at = new Float32Array(sign.length);
    for (let k = 0; k < at.length; k++) at[k] = sign[k] * (face[k] ? I : H)[k % 3];
    pos = at;
    nor = bevel.nor.slice();
  } else [pos, nor] = bevelPoints(H, I);
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos as Float32Array, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor as Float32Array, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  return g;
}
let bevel: { sign: number[]; face: boolean[]; nor: Float32Array } | undefined;
/** A box's points and normals from its half sizes and, inside the cuts, its half faces. */
function bevelPoints(H: number[], I: number[]): [number[], number[]] {
  const pos: number[] = [],
    nor: number[] = [];
  const pt = (a: number, s: number, o: number[]): Vert => {
    const n = [0, 0, 0];
    n[a] = s;
    return [[0, 1, 2].map((k) => (k === a ? s * H[k] : o[k])), n];
  };
  const tri = (v: Vert[]) => {
    const [a, b, c] = v.map(([p]) => p),
      e = [0, 1, 2].map((k) => b[k] - a[k]),
      f = [0, 1, 2].map((k) => c[k] - a[k]);
    const x = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]],
      m = v.reduce((t, [, n]) => t + n[0] * x[0] + n[1] * x[1] + n[2] * x[2], 0);
    for (const [p, n] of m < 0 ? [v[0], v[2], v[1]] : v) {
      pos.push(...p);
      nor.push(...n);
    }
  };
  const quad = (a: Vert, b: Vert, c: Vert, d: Vert) => {
    tri([a, b, c]);
    tri([a, c, d]);
  };
  const o3 = (k: number[], v: number[]) => {
    const o = [0, 0, 0];
    k.forEach((j, i) => {
      o[j] = v[i];
    });
    return o;
  };
  for (let a = 0; a < 3; a++)
    for (const s of [-1, 1]) {
      const b = (a + 1) % 3,
        c = (a + 2) % 3,
        at = (u: number, v: number) => pt(a, s, o3([b, c], [u * I[b], v * I[c]]));
      quad(at(-1, -1), at(1, -1), at(1, 1), at(-1, 1));
      // The cut from this face to face b on each side, along c.
      for (const t of [-1, 1]) {
        const A = (v: number) => pt(a, s, o3([b, c], [t * I[b], v * I[c]])),
          B = (v: number) => pt(b, t, o3([a, c], [s * I[a], v * I[c]]));
        quad(A(-1), A(1), B(1), B(-1));
      }
    }
  for (const x of [-1, 1])
    for (const y of [-1, 1])
      for (const z of [-1, 1])
        tri([pt(0, x, [0, y * I[1], z * I[2]]), pt(1, y, [x * I[0], 0, z * I[2]]), pt(2, z, [x * I[0], y * I[1], 0])]);
  return [pos, nor];
}

export class Parts {
  constructor(private lays = new Lays()) {}
  buckets = new Map<Mat, THREE.BufferGeometry[]>();
  at = new THREE.Matrix4();
  paint: RGB = [1, 1, 1];
  /** The copy's seed, its count of pieces and its place in the layout. */
  seed = 0;
  piece = 0;
  where = [0, 0, 0];
  /** Where wear starts on the object being built, in its own frame; rides on each vertex with the piece's seed. */
  wear: (x: number, y: number, z: number) => number = baseWear;
  add(mat: Mat, g: THREE.BufferGeometry, col: Col = [1, 1, 1]): void {
    const geo = g.index ? g.toNonIndexed() : g;
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const pos = geo.attributes.position,
      n = pos.count,
      c = new Float32Array(n * 3),
      p = new Float32Array(n * 3),
      w = new Float32Array(n * 2);
    const sd = (this.seed * 13 + this.piece) % 89;
    for (let i = 0; i < n; i++) {
      const v = typeof col === "function" ? col(pos.getX(i), pos.getY(i), pos.getZ(i)) : col;
      c.set(v, i * 3);
      p.set(this.paint, i * 3);
      w[i * 2] = Math.min(1, Math.max(0, this.wear(pos.getX(i), pos.getY(i), pos.getZ(i))));
      w[i * 2 + 1] = sd;
    }
    geo.setAttribute("color", new THREE.BufferAttribute(c, 3));
    geo.setAttribute("paint", new THREE.BufferAttribute(p, 3));
    geo.setAttribute("wear", new THREE.BufferAttribute(w, 2));
    const uv = geo.attributes.uv;
    if (uv) {
      const lay = this.lays.take(mat, uv, this.where),
        [tu, tv] = SET_DEFS[SHEET[mat]].tile;
      const fu = lay & 1 ? -1 : 1,
        fv = lay & 2 ? -1 : 1,
        du = (((lay >> 2) & 3) / 4) * tu,
        dv = (((lay >> 4) & 3) / 4) * tv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, fu * uv.getX(i) + du, fv * uv.getY(i) + dv);
      this.piece++;
    }
    for (const k of Object.keys(geo.attributes))
      if (!["position", "normal", "uv", "color", "paint", "wear"].includes(k)) geo.deleteAttribute(k);
    geo.applyMatrix4(this.at);
    (this.buckets.get(mat) ?? this.buckets.set(mat, []).get(mat)!).push(geo);
  }
  /** A box with softened edges, its texture laid on in metres the way Saltline's bevelled box (y_) does. */
  box(
    mat: Mat,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    o: { r?: number; rot?: [number, number, number]; col?: Col } = {},
  ): void {
    const g = bevelBox(w, h, d, o.r ?? Math.min(0.012, Math.min(w, h, d) * 0.25));
    metreUV(g);
    place(g, x, y, z, o.rot);
    this.add(mat, g, o.col);
  }
  cyl(
    mat: Mat,
    r0: number,
    r1: number,
    h: number,
    x: number,
    y: number,
    z: number,
    o: { seg?: number; rot?: [number, number, number]; col?: Col } = {},
  ): void {
    const g = new THREE.CylinderGeometry(r0, r1, h, o.seg ?? 12);
    const uvs = g.attributes.uv;
    for (let i = 0; i < uvs.count; i++) uvs.setXY(i, uvs.getX(i) * Math.PI * 2 * r0, uvs.getY(i) * h);
    place(g, x, y, z, o.rot);
    this.add(mat, g, o.col);
  }
}

export function place(g: THREE.BufferGeometry, x: number, y: number, z: number, rot?: [number, number, number]): void {
  if (rot) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rot)));
  g.translate(x, y, z);
}

export function metreUV(g: THREE.BufferGeometry): void {
  const p = g.attributes.position,
    n = g.attributes.normal,
    uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)),
      ay = Math.abs(n.getY(i)),
      az = Math.abs(n.getZ(i));
    if (ax >= ay && ax >= az) uv.setXY(i, p.getZ(i), p.getY(i));
    else if (ay >= az) uv.setXY(i, p.getX(i), p.getZ(i));
    else uv.setXY(i, p.getX(i), p.getY(i));
  }
}

// Saltline's trapezoid corrugation (Rk) and the points along it (sh): pitch, depth, flat face, slope run.
function corrugation(o: number, P: number, d: number, fo: number, sl: number): number {
  let m = o % P;
  if (m < 0) m += P;
  const r = P - fo - 2 * sl;
  return m <= fo ? 0 : m < fo + sl ? (-d * (m - fo)) / sl : m <= fo + sl + r ? -d : -d * (1 - (m - fo - sl - r) / sl);
}
export function profile(
  a: number,
  b: number,
  P: number,
  d: number,
  fo: number,
  sl: number,
  start = a,
): [number, number][] {
  const r = P - fo - 2 * sl,
    steps = [0, fo, fo + sl, fo + sl + r],
    pts = [a];
  for (let k = Math.floor((a - start) / P) - 1; k <= Math.ceil((b - start) / P) + 1; k++)
    for (const s of steps) {
      const v = start + k * P + s;
      if (v > a + 1e-4 && v < b - 1e-4) pts.push(v);
    }
  pts.push(b);
  return pts.map((v) => [v, corrugation(v - start, P, d, fo, sl)]);
}
/** Saltline's Fa: sweeps a profile across rows; `f` maps (along, depth, row) to a point. Faces turn away from `centre`. */
export function sweep(
  prof: [number, number][],
  rows: number[],
  f: (a: number, d: number, r: number) => RGB,
  centre: RGB,
  inward = false,
): THREE.BufferGeometry {
  const pos: number[] = [],
    uv: number[] = [],
    len = [0];
  for (let i = 0; i < prof.length - 1; i++)
    len.push(len[i] + Math.hypot(prof[i + 1][0] - prof[i][0], prof[i + 1][1] - prof[i][1]));
  for (let j = 0; j < rows.length - 1; j++)
    for (let i = 0; i < prof.length - 1; i++) {
      const [a, b] = [prof[i], prof[i + 1]],
        v0 = rows[j],
        v1 = rows[j + 1];
      const A = f(a[0], a[1], v0),
        B = f(b[0], b[1], v0),
        C = f(b[0], b[1], v1),
        D = f(a[0], a[1], v1);
      pos.push(...A, ...B, ...C, ...A, ...C, ...D);
      uv.push(len[i], v0, len[i + 1], v0, len[i + 1], v1, len[i], v0, len[i + 1], v1, len[i], v1);
    }
  let out = 0;
  for (let t = 0; t < pos.length; t += 9) {
    const e1 = new THREE.Vector3(pos[t + 3] - pos[t], pos[t + 4] - pos[t + 1], pos[t + 5] - pos[t + 2]);
    const e2 = new THREE.Vector3(pos[t + 6] - pos[t], pos[t + 7] - pos[t + 1], pos[t + 8] - pos[t + 2]);
    const c = new THREE.Vector3(
      (pos[t] + pos[t + 3] + pos[t + 6]) / 3 - centre[0],
      (pos[t + 1] + pos[t + 4] + pos[t + 7]) / 3 - centre[1],
      (pos[t + 2] + pos[t + 5] + pos[t + 8]) / 3 - centre[2],
    );
    out += e1.cross(e2).dot(c);
  }
  if (out < 0 !== inward)
    for (let t = 0; t < pos.length; t += 9)
      for (let k = 0; k < 3; k++) {
        [pos[t + 3 + k], pos[t + 6 + k]] = [pos[t + 6 + k], pos[t + 3 + k]];
        const u = (t / 3) * 2;
        if (k < 2) [uv[u + 2 + k], uv[u + 4 + k]] = [uv[u + 4 + k], uv[u + 2 + k]];
      }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

const CONTAINER_SIZE = { container20: [6.06, 2.59], container40: [12.19, 2.59], container40hc: [12.19, 2.9] } as const;

/** A container after Saltline's: corrugated side, end and roof sheets with dents, corner castings and
 *  posts, rails, closed doors with their panels and locking bars, dirt rising from the bottom and rust in the dents.
 *  Left out: the stencilled labels and logos (canvas decals). `ends`: 1 opens the door end, 2 both ends. */
function container(
  parts: Parts,
  kind: keyof typeof CONTAINER_SIZE,
  seed: number,
  dirt: number,
  ends: 0 | 1 | 2 = 0,
): void {
  const [o, r] = CONTAINER_SIZE[kind],
    l = rng(1000 + seed * 77 + kind.length * 13);
  const h = 2.438 / 2,
    p = o / 2,
    d = h - 0.012,
    m = -p + 0.085,
    x1 = p - 0.135,
    v = 0.167,
    y = r - 0.06;
  const dents: { side: number; x: number; y: number; r: number; depth: number }[] = [];
  const keep = [
    [-p * 0.75, -p * 0.05],
    [p - 2.2, p],
  ];
  for (let k = Math.round((1 + l() * 2.4) * (0.4 + dirt)); k > 0; k--) {
    const side = l() < 0.5 ? 1 : -1;
    let xe = 0,
      j = 0;
    do {
      xe = (l() * 2 - 1) * (p - 0.9);
      j++;
    } while (j < 8 && keep.some((q) => xe > q[0] - 0.4 && xe < q[1] + 0.4 && l() < 0.9));
    dents.push({ side, x: side * xe, y: 0.45 + l() * 1.3, r: 0.22 + l() * 0.3, depth: 0.025 + l() * 0.04 });
  }
  const streaks: { side: number; x: number; w: number; k: number }[] = [];
  for (let k = Math.round((o / 2.2) * (0.5 + dirt) * (0.6 + l())) * 2; k > 0; k--)
    streaks.push({ side: k % 2 ? 1 : -1, x: (l() * 2 - 1) * (p - 0.3), w: 0.05 + l() * 0.12, k: 0.4 + l() * 0.6 });
  const S = seed * 9.7;
  const R = (a: number, b: number, c: number): RGB => {
    let j = 1 + (noise(a * 0.9 + S, b * 1.7 + c * 0.4) - 0.5) * 0.16 * (0.5 + dirt);
    j *= 0.94 + 0.06 * noise(a * 6.1 + c * 3.3, b * 5 + S);
    const q = sstep(0.62, 0.02, b) * (0.45 + 0.5 * dirt) * (0.75 + 0.5 * noise(a * 2.3 + c, S));
    return lerp3([j, j, j], [0.5 * j, 0.44 * j, 0.38 * j], Math.min(1, q));
  };
  const dent = (a: number, b: number, side: number) => {
    let j = 0;
    for (const q of dents)
      if (q.side === side) {
        const t = Math.hypot(a - q.x, (b - q.y) * 0.9) / q.r;
        if (t < 1) {
          const u = 1 - t * t;
          j += q.depth * u * u;
        }
      }
    return j;
  };
  // Paint breaks first along the bottom rail where water sits, under the roof rail, at the corner posts and in the dents;
  // one end of each box is the worse for it.
  const worse = l() < 0.5 ? 1 : -1,
    amt = 0.6 + 0.8 * dirt;
  parts.wear = (a, b, c) =>
    amt *
      (0.1 +
        0.65 * sstep(0.5, 0.12, b) +
        0.4 * sstep(r - 0.4, r - 0.05, b) +
        0.35 * sstep(p - 0.6, p - 0.1, Math.abs(a)) +
        0.2 * sstep(-p, p, a * worse)) +
    Math.min(0.6, dent(a, b, Math.sign(c)) * 15);
  const CW = 0.178,
    CH = 0.118,
    CD = 0.162,
    dark: RGB = [0.035, 0.035, 0.04];
  for (const a of [-1, 1])
    for (const top of [0, 1])
      for (const c of [-1, 1]) {
        parts.box("paint", CW, CH, CD, a * (p - CW / 2), top ? r - CH / 2 : CH / 2, c * (h - CD / 2), {
          r: 0.012,
          col: R,
        });
        parts.box("steel", 0.08, 0.05, 0.006, a * (p - CW / 2), top ? r - CH / 2 : CH / 2, c * (h + 0.0012), {
          r: 0.002,
          col: dark,
        });
      }
  for (const c of [-1, 1]) {
    parts.box("paint", 0.085, r - 2 * CH + 0.01, 0.15, -p + 0.0465, r / 2, c * (h - 0.079), { r: 0.014, col: R });
    parts.box("paint", 0.14, r - 2 * CH + 0.01, 0.056, p - 0.074, r / 2, c * (h - 0.032), { r: 0.012, col: R });
    parts.box("paint", o - 0.2, 0.062, 0.062, -0.02, r - 0.031, c * (h - 0.035), { r: 0.008, col: R });
    parts.box("paint", o - 0.2, 0.158, 0.05, -0.02, 0.091, c * (h - 0.029), { r: 0.008, col: R });
  }
  parts.box("paint", 0.062, 0.062, 2.438 - 0.2, -p + 0.035, r - 0.031, 0, { r: 0.008, col: R });
  parts.box("paint", 0.05, 0.158, 2.438 - 0.2, -p + 0.029, 0.091, 0, { r: 0.008, col: R });
  parts.box("paint", 0.13, 0.12, 2.438 - 0.12, p - 0.072, r - 0.06, 0, { r: 0.01, col: R });
  parts.box("paint", 0.13, 0.158, 2.438 - 0.12, p - 0.072, 0.091, 0, { r: 0.01, col: R });
  // Side sheets: the paint darkens toward the posts, rust runs down from the roof rail, dents rust.
  const side = profile(m, x1, 0.278, 0.036, 0.072, 0.068, m + 0.02);
  for (const s of [-1, 1]) {
    const g = sweep(side, [v, 0.44, 1.25, r - 0.5, y], (a, q, b) => [a, b, s * (d + q - dent(a, b, s))], [0, r / 2, 0]);
    parts.add("paint", g, (a, b, c) => {
      let col = R(a, b, c);
      const fe = sstep(0.008, 0.034, d - Math.abs(c));
      col = [col[0] * (1 - 0.17 * fe), col[1] * (1 - 0.18 * fe), col[2] * (1 - 0.18 * fe)];
      const me = sstep(r - 0.75, y, b);
      if (me > 0)
        for (const q of streaks)
          if (q.side === s) {
            const t = Math.abs(a - q.x) / q.w;
            if (t < 1)
              col = lerp3(
                col,
                [col[0] * 0.62, col[1] * 0.38, col[2] * 0.24],
                me * me * q.k * (1 - t * t) * (0.45 + 0.55 * dirt),
              );
          }
      const ge = dent(a, b, s);
      return ge > 0.004 ? lerp3(col, [col[0] * 0.66, col[1] * 0.46, col[2] * 0.36], Math.min(0.8, ge * 22)) : col;
    });
  }
  const end = profile(-h + 0.155, h - 0.155, 0.25, 0.042, 0.07, 0.06, -h + 0.185);
  if (ends < 2)
    parts.add(
      "paint",
      sweep(end, [v, 1.25, y], (a, q, b) => [-(p - 0.014 + q), b, a], [0, r / 2, 0]),
      R,
    );
  // The rib crests are what a boot stands on, so they sit at the solid's top (r); 2 mm under it keeps the corner
  // castings, which the sheet runs into, the only face at r there.
  const roof = profile(-p + 0.07, p - 0.13, 0.209, 0.02, 0.09, 0.03, -p + 0.1),
    ry = r - 0.002;
  parts.add(
    "paint",
    sweep(roof, o > 7 ? [-(h - 0.066), h - 0.066] : [-(h - 0.066), 0, h - 0.066], (a, q, c) => [a, ry + q, c], [
      0,
      r / 2,
      0,
    ]),
    (a, b, c) => {
      const u = 0.78 + 0.3 * noise(a * 0.8 + S, c * 1.1),
        de = sstep(0.004, 0.018, ry - b);
      return [u * (1 - 0.25 * de), u * (1 - 0.3 * de) * 0.97, u * (1 - 0.32 * de) * 0.94];
    },
  );
  // The sheets are one-sided shells: through the seam between the doors and the slits round the posts the far side's
  // culled backs showed the sky, a pixel wide and flashing under the anti-aliasing's jitter. A dark core closes them.
  if (!ends)
    parts.box("paint", o - 0.17, r - 0.17, 2 * (h - 0.13), -0.015, (r + 0.03) / 2, 0, {
      r: 0.01,
      col: [0.12, 0.12, 0.12],
    });
  else {
    // Open: the sheets' inner faces, the roof's underside and a timber floor, in the shade the box throws.
    const inner = (a: number, b: number, c: number): RGB => R(a, b, c).map((k) => k * 0.75) as RGB;
    for (const s of [-1, 1])
      parts.add(
        "paint",
        sweep(side, [v, 0.44, 1.25, r - 0.5, y], (a, q, b) => [a, b, s * (d - 0.1 - q)], [0, r / 2, 0], true),
        inner,
      );
    if (ends === 1)
      parts.add(
        "paint",
        sweep(end, [v, 1.25, y], (a, q, b) => [-(p - 0.114 + q), b, a], [0, r / 2, 0], true),
        inner,
      );
    parts.add(
      "paint",
      sweep(
        roof,
        o > 7 ? [-(h - 0.066), h - 0.066] : [-(h - 0.066), 0, h - 0.066],
        (a, q, c) => [a, ry - 0.1 - q, c],
        [0, r / 2, 0],
        true,
      ),
      inner,
    );
    parts.box("wood", o - 0.12, 0.15, 2 * (h - 0.1), 0, 0.075, 0, { r: 0.004 });
  }
  // Doors, shut: each leaf a ribbed panel in its frame, two locking bars with their keepers and handles.
  const A = 0.175,
    F = r - 0.124,
    H = F - A,
    N = h - 0.058 - 0.004,
    Z = p - 0.066,
    ribs = kind === "container40hc" ? 7 : 6;
  const base = parts.at.clone(),
    T = (x: number, z: number) => new THREE.Matrix4().makeTranslation(x, 0, z);
  for (const back of ends === 2 ? [false, true] : [false])
    for (const e of [1, -1]) {
      parts.at.copy(base);
      if (back) parts.at.multiply(new THREE.Matrix4().makeRotationY(Math.PI));
      // An open leaf swung square to its end about its hinge.
      if (ends)
        parts.at
          .multiply(T(Z, e * (h - 0.058)))
          .multiply(new THREE.Matrix4().makeRotationY((-e * Math.PI) / 2))
          .multiply(T(-Z, -e * (h - 0.058)));
      const zc = (t: number) => e * (h - 0.058) - e * t,
        mid = (A + F) / 2;
      const u0 = A + 0.085,
        u1 = F - 0.085,
        step = (u1 - u0) / ribs,
        prof: [number, number][] = [];
      for (let k = 0; k < ribs; k++) {
        const yy = u0 + k * step;
        prof.push(
          [yy, 0.019],
          [yy + 0.022, 0.019],
          [yy + 0.05, 0.031],
          [yy + step - 0.05, 0.031],
          [yy + step - 0.022, 0.019],
        );
      }
      prof.push([u1, 0.019]);
      parts.box("paint", 0.034, H, N - 0.006, Z, mid, zc(N / 2), { r: 0.008, col: R });
      parts.add(
        "paint",
        sweep(prof, [0.075, N - 0.085], (b, q, t) => [Z + q, b, zc(t)], [Z - 1, mid, zc(N / 2)]),
        R,
      );
      for (const t of [0.31, 0.83]) {
        parts.cyl("steel", 0.0155, 0.0155, H + 0.2, Z + 0.052, mid, zc(t), { seg: 7 });
        for (const s of [-1, 1])
          parts.box("steel", 0.03, 0.05, 0.075, Z + 0.04, mid + s * (H / 2 - 0.035), zc(t), { r: 0.004 });
        const hy = 1.02 + (t > 0.5 ? 0 : 0.13),
          sgn = t > 0.5 ? -1 : 1;
        parts.box("steel", 0.011, 0.032, 0.36, Z + 0.068, hy, zc(t + sgn * 0.19), { r: 0.004 });
      }
    }
  parts.at.copy(base);
}

/** A 200 litre drum, written to Saltline's size (0.6 x 0.9): rolled chimes, two rolling hoops, a lid with its bungs. */
function barrel(parts: Parts, seed: number): void {
  const l = rng(seed),
    R = 0.29,
    seg = 28,
    r = R - 0.012,
    pts: THREE.Vector2[] = [];
  const ring = (y: number, w: number, out: number) => [
    new THREE.Vector2(R, y - w),
    new THREE.Vector2(R + out, y - w * 0.4),
    new THREE.Vector2(R + out, y + w * 0.4),
    new THREE.Vector2(R, y + w),
  ];
  pts.push(
    new THREE.Vector2(r, 0.012),
    new THREE.Vector2(R - 0.004, 0),
    new THREE.Vector2(R + 0.006, 0.012),
    new THREE.Vector2(R + 0.006, 0.03),
    new THREE.Vector2(R, 0.04),
  );
  pts.push(...ring(0.3, 0.018, 0.012), ...ring(0.6, 0.018, 0.012));
  pts.push(
    new THREE.Vector2(R, 0.86),
    new THREE.Vector2(R + 0.006, 0.87),
    new THREE.Vector2(R + 0.006, 0.888),
    new THREE.Vector2(R - 0.004, 0.9),
    new THREE.Vector2(r, 0.886),
  );
  // The rolled wall alone is lathed: an angle-based U cannot be one value at a lid's centre, so the lids are flat fans.
  const wall = new THREE.LatheGeometry(pts, seg),
    uv = wall.attributes.uv,
    along = [0];
  for (let j = 1; j < pts.length; j++) along.push(along[j - 1] + pts[j].distanceTo(pts[j - 1]));
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 2 * Math.PI * R, along[i % pts.length]);
  const lid = (y: number, up: number) => {
    const p: number[] = [],
      n: number[] = [],
      t: number[] = [];
    for (let i = 0; i < seg; i++) {
      const [a, b] = [i, i + 1].map((k) => (k / seg) * 2 * Math.PI).map((f) => [r * Math.sin(f), r * Math.cos(f)]);
      for (const [x, z] of up > 0 ? [[0, 0], a, b] : [[0, 0], b, a]) {
        p.push(x, y, z);
        n.push(0, up, 0);
        t.push(x, z);
      }
    }
    const c = new THREE.BufferGeometry();
    c.setAttribute("position", new THREE.Float32BufferAttribute(p, 3))
      .setAttribute("normal", new THREE.Float32BufferAttribute(n, 3))
      .setAttribute("uv", new THREE.Float32BufferAttribute(t, 2));
    return c;
  };
  const g = mergeGeometries([wall.toNonIndexed(), lid(0.886, 1), lid(0.012, -1)]);
  const S = seed * 3.1,
    dirt = 0.4 + l() * 0.5;
  parts.add("paint", g, (x, y, z) => {
    const j = 0.92 + 0.12 * noise(x * 7 + S, y * 4 + z * 7);
    const q = sstep(0.4, 0.0, y) * dirt + (y > 0.87 ? 0.35 * noise(x * 9, z * 9 + S) : 0);
    return lerp3([j, j, j], [0.45 * j, 0.36 * j, 0.28 * j], Math.min(1, q));
  });
  parts.cyl("steel", 0.03, 0.03, 0.012, 0.17, 0.893, 0.05, { seg: 8 });
  parts.cyl("steel", 0.022, 0.022, 0.012, -0.17, 0.893, -0.04, { seg: 8 });
}

/** A pallet to Saltline's size (1.2 x 0.144 x 1): five top boards on three stringer boards, each nailed over a row of
 *  three blocks, and three bottom boards. */
function pallet(parts: Parts, seed: number): void {
  const l = rng(seed),
    tone = (): Col => {
      const k = 0.8 + l() * 0.35;
      return [k, k * 0.97, k * 0.93];
    };
  for (const z of [-0.45, -0.225, 0, 0.225, 0.45])
    parts.box("wood", 1.2, 0.022, 0.1, 0, 0.133, z + (l() - 0.5) * 0.01, { r: 0.004, col: tone() });
  for (const x of [-0.55, 0, 0.55]) parts.box("wood", 0.1, 0.022, 1, x, 0.111, 0, { r: 0.004, col: tone() });
  for (const z of [-0.45, 0, 0.45]) {
    parts.box("wood", 1.2, 0.022, 0.1, 0, 0.011, z, { r: 0.004, col: tone() });
    for (const x of [-0.55, 0, 0.55]) parts.box("wood", 0.1, 0.078, 0.1, x, 0.061, z, { r: 0.006, col: tone() });
  }
}

/** A nailed crate (1.1 x 1 x 0.9): board panels in a batten frame, braced across the long faces. */
function crate(parts: Parts, seed: number): void {
  const l = rng(seed),
    W = 1.1,
    Hh = 1,
    D = 0.9,
    t = 0.07,
    k = 0.75 + l() * 0.3,
    col: RGB = [k, k * 0.96, k * 0.9];
  parts.box("wood", W - 0.04, Hh - 0.04, D - 0.04, 0, Hh / 2, 0, {
    r: 0.004,
    col: (_x, y) => {
      const s = sstep(0.3, 0, y) * 0.35;
      return [col[0] * (1 - s), col[1] * (1 - s * 1.1), col[2] * (1 - s * 1.2)];
    },
  });
  for (const sx of [-1, 1])
    for (const sz of [-1, 1])
      parts.box("wood", t, Hh, t, sx * (W / 2 - t / 2), Hh / 2, sz * (D / 2 - t / 2), { r: 0.006, col });
  for (const y of [t / 2, Hh - t / 2])
    for (const sz of [-1, 1]) {
      parts.box("wood", W, t, 0.022, 0, y, sz * (D / 2 + 0.002), { r: 0.004, col });
      parts.box("wood", 0.022, t, D, sz * (W / 2 + 0.002), y, 0, { r: 0.004, col });
    }
  const brace = Math.atan2(Hh - 2 * t, W - 2 * t);
  for (const sz of [-1, 1])
    parts.box("wood", Math.hypot(W - 2 * t, Hh - 2 * t), t, 0.02, 0, Hh / 2, sz * (D / 2 + 0.006), {
      r: 0.004,
      rot: [0, 0, sz * brace],
      col,
    });
}

/** A steel waste skip (1.9 x 1.35 x 1.1): sloped body with ribs and a lip, two lids, lifting pockets, casters. */
function dumpster(parts: Parts, seed: number): void {
  const S = seed * 5.3;
  const col: Col = (x, y, z) => {
    const j = 0.9 + 0.15 * noise(x * 3 + S, y * 4 + z * 3);
    const q = sstep(0.5, 0.1, y) * 0.7;
    return lerp3([j, j, j], [0.5 * j, 0.42 * j, 0.33 * j], q);
  };
  const body = new THREE.BufferGeometry().copy(new RoundedBoxGeometry(1.9, 1.1, 1.1, 1, 0.03));
  const p = body.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getY(i) < 0) p.setZ(i, p.getZ(i) * 0.86);
  body.computeVertexNormals();
  metreUV(body);
  body.translate(0, 0.2 + 0.55, 0);
  parts.add("paint", body, col);
  parts.box("paint", 1.96, 0.06, 1.16, 0, 1.3, 0, { r: 0.012, col });
  for (const x of [-0.7, -0.25, 0.25, 0.7])
    for (const z of [-1, 1])
      parts.box("paint", 0.06, 0.9, 0.04, x, 0.76, z * 0.52, { r: 0.01, rot: [z * -0.12, 0, 0], col });
  for (const x of [-0.48, 0.48])
    parts.box("paint", 0.94, 0.04, 1.18, x, 1.36, 0.02, { r: 0.01, rot: [0.06, 0, 0], col: [0.78, 0.78, 0.78] });
  for (const z of [-1, 1]) parts.box("steel", 0.5, 0.12, 0.12, 0, 0.95, z * 0.58, { r: 0.01 });
  for (const x of [-0.8, 0.8])
    for (const z of [-0.38, 0.38]) {
      parts.box("steel", 0.12, 0.04, 0.12, x, 0.18, z, { r: 0.005 });
      parts.cyl("steel", 0.07, 0.07, 0.04, x, 0.08, z, { rot: [Math.PI / 2, 0, 0], seg: 10 });
    }
}

/** A concrete road barrier (3 x 0.81 x 0.6), the New Jersey profile swept along its length. */
function barrier(parts: Parts, seed: number): void {
  const prof: [number, number][] = [
    [0, 0.3],
    [0.076, 0.3],
    [0.33, 0.2],
    [0.81, 0.075],
  ];
  const S = seed * 2.3,
    col: Col = (x, y) => {
      const j = 0.85 + 0.2 * noise(x * 2 + S, y * 3);
      const q = sstep(0.25, 0, y) * 0.5;
      return [j * (1 - q), j * (1 - q * 1.05), j * (1 - q * 1.1)];
    };
  for (const s of [-1, 1])
    parts.add(
      "ground",
      sweep(
        prof.map(([yy, w]) => [yy, w]),
        [-1.5, 1.5],
        (yy, w, x) => [x, yy, s * w],
        [0, 0.4, 0],
      ),
      col,
    );
  parts.box("ground", 3, 0.02, 0.15, 0, 0.8, 0, { r: 0.008, col });
  for (const x of [-1.5, 1.5])
    parts.add(
      "ground",
      place2(
        new THREE.ShapeGeometry(
          new THREE.Shape(
            prof
              .map(([yy, w]) => new THREE.Vector2(w, yy))
              .concat(
                prof
                  .slice()
                  .reverse()
                  .map(([yy, w]) => new THREE.Vector2(-w, yy)),
              ),
          ),
        ),
        x,
      ),
      col,
    );
}
function place2(g: THREE.BufferGeometry, x: number): THREE.BufferGeometry {
  metreUV(g);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(x > 0 ? Math.PI / 2 : -Math.PI / 2));
  g.translate(x, 0, 0);
  return g;
}

/** Saltline's warehouse shed, to its size (28 x 17 m, eaves 7 m, ridge 9.5 m): portal frames, corrugated cladding over
 *  a concrete plinth, a gabled roof of sheets with a ridge cap, a half-raised roller door and a side door in the front. */
function shed(parts: Parts): void {
  const X = 14,
    Zb = -8.5,
    Zf = 8.5,
    eave = 7,
    ridge = 9.5,
    plinth = 0.6;
  const grime: Col = (x, y, z) => {
    const j = 0.9 + 0.18 * noise(x * 0.35 + z * 0.35, y * 0.5);
    const q = sstep(1.8, plinth, y) * 0.55;
    return [j * (1 - q * 0.5), j * (1 - q * 0.6), j * (1 - q * 0.7)];
  };
  // Plinth and floor.
  for (const z of [Zb, Zf]) parts.box("ground", 2 * X + 0.4, plinth, 0.25, 0, plinth / 2, z, { r: 0.02 });
  for (const x of [-X, X]) parts.box("ground", 0.25, plinth, Zf - Zb + 0.4, x, plinth / 2, 0, { r: 0.02 });
  // Cladding as extruded outlines, laid in metres so the set's ribs stand vertical: the long walls (the front with the
  // roller door and the side door cut out) and the gable ends.
  const wall = (outline: [number, number][], holes: [number, number, number, number][] = []) => {
    const sh = new THREE.Shape(outline.map(([a, b]) => new THREE.Vector2(a, b)));
    for (const [x0, x1, y0, y1] of holes)
      sh.holes.push(
        new THREE.Path([
          new THREE.Vector2(x0, y0),
          new THREE.Vector2(x0, y1),
          new THREE.Vector2(x1, y1),
          new THREE.Vector2(x1, y0),
        ]),
      );
    return new THREE.ExtrudeGeometry(sh, { depth: 0.06, bevelEnabled: false });
  };
  // Rust starts over the plinth, where splash and damp sit, and under the eaves.
  parts.wear = (_x, y) => 0.2 + 0.55 * sstep(1.8, plinth, y) + 0.3 * sstep(eave - 1, eave, y);
  const long: [number, number][] = [
    [-X, plinth],
    [X, plinth],
    [X, eave],
    [-X, eave],
  ];
  const back = wall(long);
  back.translate(0, 0, Zb - 0.19);
  parts.add("cladding", back, grime);
  const front = wall(long, [
    [-3, 3, plinth, 5.4],
    [6, 7.1, plinth, plinth + 2.1],
  ]);
  front.translate(0, 0, Zf + 0.13);
  parts.add("cladding", front, grime);
  for (const s of [-1, 1]) {
    const g = wall([
      [Zb, plinth],
      [Zf, plinth],
      [Zf, eave],
      [0, ridge],
      [Zb, eave],
    ]);
    g.rotateY(-Math.PI / 2);
    g.translate(s * (X + 0.13) + (s > 0 ? 0.06 : 0), 0, 0);
    parts.add("cladding", g, grime);
  }
  // Portal frames: columns and rafters, painted.
  parts.wear = (_x, y) => 0.1 + 0.4 * sstep(1.5, plinth, y);
  parts.paint = paintOf("grey");
  for (let i = 0; i <= 5; i++) {
    const x = -X + 0.15 + (i * (2 * X - 0.3)) / 5;
    for (const z of [Zb + 0.15, Zf - 0.15])
      parts.box("paint", 0.3, eave - plinth, 0.3, x, (eave + plinth) / 2, z, { r: 0.01 });
    for (const s of [-1, 1]) {
      const len = Math.hypot(Zf - 0.15, ridge - eave);
      parts.box("paint", 0.25, 0.45, len, x, (eave + ridge) / 2 - 0.3, (s * (Zf - 0.15)) / 2, {
        r: 0.01,
        rot: [s * Math.atan2(ridge - eave, Zf), 0, 0],
      });
    }
  }
  parts.wear = () => 0.1;
  // Roof: two sheets of the corrugated set with a little thickness, a ridge cap and barge boards.
  for (const s of [-1, 1]) {
    const run = Math.hypot(Zf + 0.5, ridge - eave + 0.15),
      tilt = Math.atan2(ridge - eave, Zf);
    const g = new THREE.BoxGeometry(2 * X + 0.8, 0.04, run);
    metreUV(g);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i), uv.getY(i));
    place(g, 0, (eave + ridge) / 2 + 0.12, (s * (Zf + 0.5)) / 2, [s * tilt, 0, 0]);
    parts.add("cladding", g, (x, y) => {
      const j = 0.85 + 0.25 * noise(x * 0.3, y);
      return [j, j * 0.98, j * 0.95];
    });
    for (const x of [-X - 0.4, X + 0.4])
      parts.box("paint", 0.05, 0.25, run, x, (eave + ridge) / 2 + 0.05, (s * (Zf + 0.5)) / 2, {
        r: 0.008,
        rot: [s * tilt, 0, 0],
      });
  }
  parts.box("steel", 2 * X + 0.8, 0.08, 0.6, 0, ridge + 0.2, 0, { r: 0.02 });
  // Roller door: drum housing, guides, the curtain half up; a steel side door with its frame and handle.
  parts.paint = paintOf("blue");
  parts.cyl("paint", 0.35, 0.35, 6.4, 0, 5.75, Zf + 0.5, { rot: [0, 0, Math.PI / 2], seg: 16 });
  for (const x of [-3.05, 3.05])
    parts.box("steel", 0.12, 5.4 - plinth, 0.18, x, (5.4 + plinth) / 2, Zf + 0.25, { r: 0.01 });
  const curtain = profile(2.6, 5.4, 0.1, 0.02, 0.04, 0.02);
  parts.add(
    "paint",
    sweep(curtain, [-3, 3], (y, q, x) => [x, y, Zf + 0.22 + q], [0, 4, Zf - 1]),
    (x, y) => {
      const j = 0.85 + 0.2 * noise(x * 2, y * 3);
      return [j, j, j];
    },
  );
  parts.box("steel", 6, 0.1, 0.12, 0, 2.6, Zf + 0.24, { r: 0.01 });
  parts.paint = paintOf("grey");
  parts.box("paint", 1.06, 2.06, 0.05, 6.55, plinth + 1.03, Zf + 0.15, { r: 0.008, col: grime });
  for (const x of [5.97, 7.13]) parts.box("steel", 0.06, 2.16, 0.12, x, plinth + 1.08, Zf + 0.18, { r: 0.01 });
  parts.box("steel", 1.22, 0.06, 0.12, 6.55, plinth + 2.13, Zf + 0.18, { r: 0.01 });
  parts.box("steel", 0.12, 0.03, 0.03, 6.2, plinth + 1.0, Zf + 0.2, { r: 0.008 });
  // Gutters along both eaves, with a downpipe at each corner.
  for (const s of [-1, 1]) {
    parts.cyl("steel", 0.08, 0.08, 2 * X + 0.8, 0, eave - 0.05, s * (Zf + 0.65), { rot: [0, 0, Math.PI / 2], seg: 8 });
    for (const x of [-X - 0.2, X + 0.2]) parts.cyl("steel", 0.05, 0.05, eave, x, eave / 2, s * (Zf + 0.6), { seg: 8 });
  }
  parts.paint = [1, 1, 1];
}

export type { Item };

/** Adds a layout's i-th item to `parts`, the layout's own metres being around `at`. */
export function placeItem(
  parts: Parts,
  [kind, x, z, turn = 0, lift = 0, colour]: Item,
  i: number,
  ground: (x: number, z: number) => number,
  [cx, cz]: readonly [number, number] = CODE_YARD,
): void {
  parts.at.makeRotationY(turn).setPosition(cx + x, ground(cx + x, cz + z) + lift, cz + z);
  parts.paint = colour ? paintOf(colour) : [1, 1, 1];
  parts.seed = i;
  parts.piece = 0;
  parts.where = [x, lift, z];
  parts.wear = baseWear;
  const shut = kind.replace(/(open|through)$/, "");
  if (shut in CONTAINER_SIZE)
    container(
      parts,
      shut as keyof typeof CONTAINER_SIZE,
      i,
      0.3 + ((i * 0.37) % 0.6),
      kind.endsWith("through") ? 2 : kind.endsWith("open") ? 1 : 0,
    );
  else if (kind === "barrel") barrel(parts, i + 11);
  else if (kind === "pallet") pallet(parts, i + 5);
  else if (kind === "crate") crate(parts, i + 7);
  else if (kind === "dumpster") dumpster(parts, i);
  else if (kind === "barrier") barrier(parts, i);
  else if (kind === "shed") shed(parts);
}

/** Builds the yard into `scene` from the baked sets and says what it cost. */
export function createCodeYard(
  scene: THREE.Scene,
  ground: (x: number, z: number) => number,
  sun: SunLight,
  sets: Record<string, SaltSet>,
): { triangles: number; draws: number; textureBytes: number; ms: number } {
  const t0 = performance.now();
  const parts = new Parts();
  const [cx, cz] = CODE_YARD;
  LAYOUT.forEach((item, i) => placeItem(parts, item, i, ground));
  // The yard's concrete: 44 m square, laid over the ground point by point; a point a metre keeps the land's bends under it.
  parts.at.identity();
  parts.paint = [1, 1, 1];
  const slab = new THREE.PlaneGeometry(44, 44, 44, 44).rotateX(-Math.PI / 2);
  const sp = slab.attributes.position,
    suv = slab.attributes.uv;
  for (let i = 0; i < sp.count; i++) {
    const x = sp.getX(i) + cx,
      z = sp.getZ(i) + cz;
    suv.setXY(i, x, z);
    sp.setXYZ(i, x, ground(x, z), z);
  }
  parts.add("floor", slab, (x, _y, z) => {
    const j = 0.88 + 0.22 * noise(x * 0.15, z * 0.15);
    return [j, j * 0.98, j * 0.95];
  });

  const triangles = addParts(scene, parts, sets, "codeYard", sun);
  const textureBytes = Object.values(sets).reduce((s, x) => s + x.bytes, 0);
  console.info(
    `[holdfast] code yard: ${triangles} triangles, ${parts.buckets.size} meshes, textures ${(textureBytes / 2 ** 20).toFixed(1)} MiB, ${(performance.now() - t0).toFixed(0)} ms`,
  );
  return { triangles, draws: parts.buckets.size, textureBytes, ms: performance.now() - t0 };
}

/** Puts the collected parts in the scene, one merged mesh a material, named `<name>:<material>`; says how many triangles. */
export function addParts(
  scene: THREE.Scene,
  parts: Parts,
  sets: Record<string, SaltSet>,
  name: string,
  sun: SunLight,
): number {
  const mats: Record<Mat, THREE.Material> = {
    paint: paintMat(sets),
    wood: saltMaterial(sets[SHEET.wood], { set: SHEET.wood, vertexColors: true }),
    steel: saltMaterial(sets[SHEET.steel], { set: SHEET.steel, vertexColors: true }),
    cladding: saltMaterial(sets[SHEET.cladding], { set: SHEET.cladding, vertexColors: true }, claddingWear(sets)),
    ground: saltMaterial(sets[SHEET.ground], { set: SHEET.ground, color: 13616822, vertexColors: true }),
    // A floor lies at the level the rules stand players on, as the land drawn under it does: it wins that tie, and the
    // marks painted on it win over it at every distance.
    floor: lifted(saltMaterial(sets[SHEET.floor], { set: SHEET.floor, color: 13616822, vertexColors: true }), 1),
    // The paint writes no depth: each layer tests against the floor alone and is drawn after the one below it.
    ...(Object.fromEntries(
      MARKS.map((m) => [m, Object.assign(lifted(paintMat(sets), 2), { depthWrite: false })]),
    ) as Record<Mark, THREE.Material>),
  };
  return drawParts(scene, parts, mats, name, sun).triangles;
}

/** The parts drawn with `mats`, one merged mesh a material; the views drawn and their triangles. */
function drawParts(
  scene: THREE.Scene,
  parts: Parts,
  mats: Record<Mat, THREE.Material>,
  name: string,
  sun: SunLight,
): { views: THREE.Mesh[]; triangles: number } {
  const buckets = [...parts.buckets],
    pieces = buckets.map(([mat, geos]): [THREE.Material, THREE.BufferGeometry, Part[]] => {
      const g = mergeGeometries(geos);
      return [
        mats[mat],
        g,
        FLAT.has(mat)
          ? []
          : geos.map((part) => ({ part, box: (part.computeBoundingBox(), part.boundingBox!), from: 0 })),
      ];
    });
  const flat = new Set([...FLAT].map((m) => mats[m]));
  const views = drawShared(scene, name, pieces, sun, THREE.FrontSide, (m) => !flat.has(m));
  views.forEach((mesh, i) => {
    mesh.name = `${name}:${buckets[i][0]}`;
    mesh.renderOrder = MARKS.indexOf(buckets[i][0] as Mark) + 1;
    // Paint is no surface of its own for a hole: it lies on the floor under it, drawn over paint that writes no depth.
    if (mesh.renderOrder) mesh.userData.fixed = false;
  });
  return { views, triangles: pieces.reduce((n, [, g]) => n + g.getAttribute("position").count / 3, 0) };
}

// Only what lies flat on the ground casts nothing; the concrete (walls, barriers, plinths, quay edges and steps) casts.
const FLAT = new Set<Mat>(["floor", ...MARKS]);
const lifted = (m: THREE.Material, k: number) =>
  Object.assign(m, { polygonOffset: true, polygonOffsetFactor: -k, polygonOffsetUnits: -k });

/** Paint for every painted part in one material: the colour rides on each vertex (Saltline makes one material per colour). */
function paintMat(sets: Record<string, SaltSet>): THREE.Material {
  return saltMaterial(sets.paint, { set: "paint", tint: 1, paintAttribute: true, vertexColors: true }, paintWear(sets));
}

// Gradient noise is zero on its lattice: turned off the walls' axes, that lattice leaves no grid along a wall.
const TURN_M = new THREE.Matrix3().setFromMatrix4(
  new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.61, 0.97, 0.33)),
);
const TURN = mat3(TURN_M),
  TURN_BACK = mat3(TURN_M.clone().transpose());
const fall = (a: number | N, b: number | N, x: N) => smoothstep(a, b, x).oneMinus();
const cellHash = (p: N, k: number) => fract(sin(dot(p, vec3(12.9898 + k, 78.233 - k, 37.719 + 2 * k))).mul(43758.5453));

/** Chips, rust and runs on paint, placed per object: clusters from noise over the world position, drawn toward where
 *  the object's own wear starts, so no two panels and no two neighbours match. The sheet gives only chip shapes. */
function paintWear(sets: Record<string, SaltSet>) {
  return ({ st, orm, col, rough, metal }: SaltSurface) => {
    const P = positionWorld,
      src = attribute("wear", "vec2").x;
    const cluster = (q: N) =>
      smoothstep(
        0.6,
        0.8,
        mx_noise_float(TURN.mul(q.mul(1.3)))
          .mul(0.6)
          .add(mx_noise_float(TURN_BACK.mul(q.mul(4.1).add(7.3))).mul(0.3))
          .add(src.mul(0.65))
          .add(0.22),
      );
    const here = cluster(P);
    // A second, larger lay of the chip shapes, so the chips of a cluster are not those of one a sheet away.
    const shapes = max(orm.a, texture(sets.paint.orm, st.mul(0.79).add(0.31)).a),
      chip = shapes.mul(here).mul(here);
    // Where a cluster is worst the chips have joined into a patch of bare, rusting steel.
    const steel = max(smoothstep(0.45, 0.7, chip), smoothstep(0.92, 0.99, here.add(shapes.sub(0.5).mul(0.25)))),
      primer = smoothstep(0.12, 0.35, chip).mul(steel.oneMinus());
    const above = max(
      cluster(P.add(vec3(0, 0.1, 0))).mul(0.8),
      max(cluster(P.add(vec3(0, 0.24, 0))).mul(0.5), cluster(P.add(vec3(0, 0.42, 0))).mul(0.25)),
    );
    const run = above.mul(smoothstep(0.0, 0.4, mx_noise_float(vec3(P.x.mul(22), P.y.mul(0.9), P.z.mul(22)))));
    const r = texture(sets.rust.albedo, uv().div(1.2)).rgb,
      rust = r.mul(r);
    let c: N = mix(col, rust.mul(0.9), run.mul(0.7).add(here.mul(0.15)).clamp(0, 1));
    c = mix(c, vec3(0.236, 0.121, 0.095), primer);
    c = mix(c, rust, steel);
    return {
      col: c,
      rough: mix(mix(mix(rough, 0.72, run.mul(0.6)), 0.75, primer), 0.92, steel),
      metal: metal.mul(steel.oneMinus()),
    };
  };
}

/** Rust on the corrugated sheets, per panel: patches along some laps with runs of their own lengths below them, and a
 *  few fixings weeping, each its own length and strength. Laid in the sheet's metres with the piece's seed. */
function claddingWear(sets: Record<string, SaltSet>) {
  const [tu, tv] = SET_DEFS.corrugated.tile;
  return ({ st, ribs, col, rough, metal }: SaltSurface) => {
    const w = attribute("wear", "vec2"),
      src = w.x,
      sd = w.y,
      m = uv();
    const n = (x: N, y: N, z: N) => mx_noise_float(vec3(x, y, z));
    const lap = (k: N) =>
      smoothstep(0.0, 0.3, n(m.x.mul(0.8), k.mul(3.7).add(sd), sd.mul(0.37)).add(src.mul(0.5)).sub(0.12));
    const k = floor(st.y.sub(0.012)),
      above = fract(st.y.sub(0.012)).mul(tv),
      below = float(tv).sub(above);
    const len = n(m.x.mul(2.3), k.mul(5.1), sd).mul(0.7).add(0.5).clamp(0, 1).mul(0.9).add(0.08);
    const streak = smoothstep(-0.2, 0.25, n(m.x.mul(30), m.y.mul(0.8), sd.add(3)));
    const lapRust = lap(k).mul(fall(0.0, 0.07, above)),
      lapRun = lap(k.add(1))
        .mul(fall(0, len, below))
        .mul(streak);
    // The sheet's fixings sit every fifth rib, mid-sheet.
    const j = floor(st.x.mul(2).add(0.5)),
      i = floor(st.y),
      id = vec3(j, i, sd);
    const dx = abs(st.x.sub(j.mul(0.5))).mul(tu),
      dy = i.add(0.5).sub(st.y).mul(tv);
    const on = step(cellHash(id, 0), src.mul(0.25).add(0.2)),
      flen = cellHash(id, 1).pow(2).mul(0.7).add(0.05),
      fk = cellHash(id, 2).mul(0.65).add(0.35);
    const weep = fall(0.0, dy.div(flen).clamp(0, 1).mul(0.022).add(0.01), dx)
      .mul(fall(0, flen, dy))
      .mul(step(0, dy));
    const fixRun = on.mul(fk).mul(max(fall(0.015, 0.045, length(vec2(dx, dy))), weep));
    const amt = max(max(lapRust, lapRun), fixRun)
      .mul(n(m.x.mul(40), m.y.mul(40), sd.add(9)).mul(0.5).add(0.6))
      .clamp(0, 1);
    // A run is a thin film over the zinc: lighter and more orange than the scale at its source.
    const r = texture(sets.rust.albedo, m.div(1.2)).rgb,
      rc = mix(r.mul(r), vec3(0.36, 0.13, 0.04), fall(0.6, 0.95, amt).mul(0.7));
    // Grime in the valleys, in patches of its own per panel.
    const dirt = st.x
      .mul(SET_DEFS.corrugated.ribs!.count * Math.PI * 2)
      .cos()
      .mul(ribs)
      .oneMinus()
      .mul(0.5)
      .mul(smoothstep(0.1, 0.4, n(m.x.mul(4), m.y.mul(0.7), sd.add(5))))
      .mul(0.35);
    const s2 = n(m.x.mul(13), m.y.mul(0.5), sd.add(11)).mul(0.9).add(0.5),
      big = n(m.x.mul(2.6), m.y.mul(0.9), sd.add(13)).mul(0.9).add(0.5);
    const shaded = col.mul(big.sub(0.5).mul(0.2).add(0.9)).mul(s2.sub(0.5).mul(0.1).add(0.95));
    const washed = mix(
      shaded,
      vec3(0.6, 0.62, 0.64),
      smoothstep(0.15, 0.45, n(m.x.mul(52), m.y.mul(0.5), sd.add(7))).mul(0.12),
    );
    const grimy = mix(washed, vec3(0.051, 0.047, 0.04), dirt.mul(0.6));
    return {
      col: mix(grimy, rc, amt.mul(0.85)),
      rough: mix(mix(rough.add(s2.sub(0.5).mul(0.14)).add(big.sub(0.5).mul(0.12)), 0.8, dirt), 0.92, amt),
      metal: metal.mul(amt.mul(0.9).oneMinus()).mul(dirt.mul(0.6).oneMinus()),
    };
  };
}
