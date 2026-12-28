// The dock (src/sim/dock.ts) drawn: its quay and wall, the warehouse, the stair towers and the coaster, with the yard
// trial's containers and props. Every solid the rules hold is drawn from the same numbers.
import * as THREE from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  BOAT,
  CRANE,
  DOCK_AT,
  codeYardBoxes,
  dockBodyOnly,
  LAYOUT,
  MAST,
  pieceSolids,
  QUAY_X,
  SHED,
  SOLIDS,
  TOWER,
  TOWER_LEGS,
  TRAILER,
  WALL_H,
  WALL_T,
  YARD,
  STERN_RUN,
  WATER,
  COUNTER,
  FENDER,
  boatFenders,
  boatStairs,
  craneBlocks,
  fcRails,
  fcStairs,
  floorAt,
  hullHalf,
  quayFenders,
  stationZ,
  stemAt,
  sternAt,
  topAt,
  craneStruts,
  dockBoxes,
  dockFrame,
  quayRails,
  quaySteps,
  slipway,
  towerDecks,
  towerRails,
  gateRuns,
  type Solid,
} from "../sim/dock.ts";
import type { Box } from "../sim/types.ts";
import { DOCK_LEVEL } from "../sim/island.ts";
import type { SaltSet } from "../render/saltline/bake.ts";
import type { SunLight } from "three/addons/lights/SunLight.js";
import {
  Parts,
  addParts,
  createCodeYard,
  lerp3,
  metreUV,
  noise,
  paintOf,
  place,
  placeItem,
  profile,
  rng,
  sstep,
  sweep,
  type Col,
  type Mat,
  type RGB,
} from "./codeYard.ts";

const DARK: RGB = [0.035, 0.035, 0.04];
/** A solid as a plain box of `mat`. */
const slab = (parts: Parts, mat: Mat, [x0, y0, z0, x1, y1, z1]: Solid, col?: Col, r?: number) =>
  parts.box(mat, x1 - x0, y1 - y0, z1 - z0, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, { col, r });
/** A beam from a to b. */
function beam(parts: Parts, mat: "paint" | "steel", a: RGB, b: RGB, w: number, col?: Col): void {
  const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
    len = d.length();
  const g = new THREE.BoxGeometry(w, len, w);
  metreUV(g);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  parts.add(mat, g, col);
}
/** A pipe rail on a thin solid: posts, a top rail and a knee rail. */
function rail(parts: Parts, [x0, y0, z0, x1, y1, z1]: Solid): void {
  const alongX = x1 - x0 > z1 - z0,
    len = alongX ? x1 - x0 : z1 - z0,
    n = Math.max(1, Math.round(len / 1.2)),
    cx = (x0 + x1) / 2,
    cz = (z0 + z1) / 2;
  for (let k = 0; k <= n; k++)
    parts.cyl(
      "paint",
      0.022,
      0.022,
      y1 - y0,
      alongX ? x0 + (len * k) / n : cx,
      (y0 + y1) / 2,
      alongX ? cz : z0 + (len * k) / n,
      { seg: 8 },
    );
  for (const y of [y1, (y0 + y1) / 2])
    parts.cyl("paint", 0.022, 0.022, len, cx, y - 0.02, cz, {
      seg: 8,
      rot: alongX ? [0, 0, Math.PI / 2] : [Math.PI / 2, 0, 0],
    });
}
const grime =
  (low: number, high: number): Col =>
  (x, y, z) => {
    const j = 0.9 + 0.18 * noise(x * 0.35 + z * 0.35, y * 0.5),
      q = sstep(high, low, y) * 0.55;
    return [j * (1 - q * 0.5), j * (1 - q * 0.6), j * (1 - q * 0.7)];
  };

/** The warehouse to SHED: the yard trial's shed with its doorways open to walk through. */
function warehouse(parts: Parts): void {
  const { x: X, z: Z, eave, ridge, door, front, back, gable } = SHED,
    plinth = 0.6,
    g = grime(plinth, 1.8);
  // The plinth, broken at each doorway.
  parts.wear = () => 0.3;
  const run = (a: number, b: number, gap: readonly [number, number] | null, put: (lo: number, hi: number) => void) => {
    if (!gap) put(a, b);
    else {
      put(a, gap[0]);
      put(gap[1], b);
    }
  };
  run(-X - 0.2, X + 0.2, front, (a, b) =>
    parts.box("ground", b - a, plinth, 0.25, (a + b) / 2, plinth / 2, Z, { r: 0.02 }),
  );
  run(-X - 0.2, X + 0.2, back, (a, b) =>
    parts.box("ground", b - a, plinth, 0.25, (a + b) / 2, plinth / 2, -Z, { r: 0.02 }),
  );
  run(-Z - 0.2, Z + 0.2, gable, (a, b) =>
    parts.box("ground", 0.25, plinth, b - a, -X, plinth / 2, (a + b) / 2, { r: 0.02 }),
  );
  parts.box("ground", 0.25, plinth, 2 * Z + 0.4, X, plinth / 2, 0, { r: 0.02 });
  // A doorway is a notch up from the wall's bottom edge, the outline's first side, so nothing is left across its foot.
  const wall = (outline: [number, number][], door?: readonly [number, number, number]) => {
    const [[x, y], ...rest] = outline,
      cut: [number, number][] = door
        ? [
            [door[0], y],
            [door[0], door[2]],
            [door[1], door[2]],
            [door[1], y],
          ]
        : [];
    return new THREE.ExtrudeGeometry(
      new THREE.Shape([[x, y], ...cut, ...rest].map(([a, b]) => new THREE.Vector2(a, b))),
      { depth: 0.06, bevelEnabled: false },
    );
  };
  parts.wear = (_x, y) => 0.2 + 0.55 * sstep(1.8, plinth, y) + 0.3 * sstep(eave - 1, eave, y);
  const long: [number, number][] = [
      [-X, plinth],
      [X, plinth],
      [X, eave],
      [-X, eave],
    ],
    roller = 5;
  const backWall = wall(long, [back[0], back[1], door]);
  backWall.translate(0, 0, -Z - 0.19);
  parts.add("cladding", backWall, g);
  const frontWall = wall(long, [front[0], front[1], roller]);
  frontWall.translate(0, 0, Z + 0.13);
  parts.add("cladding", frontWall, g);
  for (const s of [-1, 1]) {
    const w = wall(
      [
        [-Z, plinth],
        [Z, plinth],
        [Z, eave],
        [0, ridge],
        [-Z, eave],
      ],
      s < 0 ? [gable[0], gable[1], door] : undefined,
    );
    w.rotateY(-Math.PI / 2);
    w.translate(s * (X + 0.13) + (s > 0 ? 0.06 : 0), 0, 0);
    parts.add("cladding", w, g);
  }
  // Portal frames, with no column standing in a doorway; a lintel and jambs round each one.
  parts.wear = (_x, y) => 0.1 + 0.4 * sstep(1.5, plinth, y);
  parts.paint = paintOf("grey");
  const inGap = (x: number, gap: readonly [number, number]) => x > gap[0] - 0.2 && x < gap[1] + 0.2;
  for (let i = 0; i <= 5; i++) {
    const x = -X + 0.15 + (i * (2 * X - 0.3)) / 5;
    if (!inGap(x, back)) parts.box("paint", 0.3, eave, 0.3, x, eave / 2, -Z + 0.15, { r: 0.01 });
    if (!inGap(x, front)) parts.box("paint", 0.3, eave, 0.3, x, eave / 2, Z - 0.15, { r: 0.01 });
    else parts.box("paint", 0.3, eave - roller, 0.3, x, (eave + roller) / 2, Z - 0.15, { r: 0.01 });
    for (const s of [-1, 1]) {
      const len = Math.hypot(Z - 0.15, ridge - eave);
      parts.box("paint", 0.25, 0.45, len, x, (eave + ridge) / 2 - 0.3, (s * (Z - 0.15)) / 2, {
        r: 0.01,
        rot: [s * Math.atan2(ridge - eave, Z), 0, 0],
      });
    }
  }
  const frame = (a: number, b: number, at: (u: number) => [number, number], top: number) => {
    for (const u of [a - 0.08, b + 0.08]) {
      const [x, z] = at(u);
      parts.box("steel", 0.16, top, 0.34, x, top / 2, z, {
        r: 0.01,
        rot: at(0)[0] === at(1)[0] ? [0, Math.PI / 2, 0] : undefined,
      });
    }
    const [x, z] = at((a + b) / 2),
      alongX = at(0)[0] !== at(1)[0];
    parts.box("steel", alongX ? b - a + 0.32 : 0.34, 0.16, alongX ? 0.34 : b - a + 0.32, x, top + 0.08, z, { r: 0.01 });
  };
  frame(back[0], back[1], (u) => [u, -Z + 0.15], door);
  frame(gable[0], gable[1], (u) => [-X + 0.15, u], door);
  parts.wear = () => 0.1;
  for (const s of [-1, 1]) {
    const len = Math.hypot(Z + 0.5, ridge - eave + 0.15),
      tilt = Math.atan2(ridge - eave, Z);
    const roof = new THREE.BoxGeometry(2 * X + 0.8, 0.04, len);
    metreUV(roof);
    place(roof, 0, (eave + ridge) / 2 + 0.12, (s * (Z + 0.5)) / 2, [s * tilt, 0, 0]);
    parts.add("cladding", roof, (x, y) => {
      const j = 0.85 + 0.25 * noise(x * 0.3, y);
      return [j, j * 0.98, j * 0.95];
    });
    for (const x of [-X - 0.4, X + 0.4])
      parts.box("paint", 0.05, 0.25, len, x, (eave + ridge) / 2 + 0.05, (s * (Z + 0.5)) / 2, {
        r: 0.008,
        rot: [s * tilt, 0, 0],
      });
    parts.cyl("steel", 0.08, 0.08, 2 * X + 0.8, 0, eave - 0.05, s * (Z + 0.65), { rot: [0, 0, Math.PI / 2], seg: 8 });
    for (const x of [-X - 0.2, X + 0.2]) parts.cyl("steel", 0.05, 0.05, eave, x, eave / 2, s * (Z + 0.6), { seg: 8 });
  }
  parts.box("steel", 2 * X + 0.8, 0.08, 0.6, 0, ridge + 0.2, 0, { r: 0.02 });
  // The roller door, its curtain wound up to the height a body walks under.
  parts.paint = paintOf("blue");
  const w = front[1] - front[0];
  parts.cyl("paint", 0.35, 0.35, w + 0.4, 0, roller + 0.35, Z + 0.5, { rot: [0, 0, Math.PI / 2], seg: 16 });
  for (const x of [front[0] - 0.05, front[1] + 0.05])
    parts.box("steel", 0.12, roller, 0.18, x, roller / 2, Z + 0.25, { r: 0.01 });
  parts.add(
    "paint",
    sweep(profile(door, roller, 0.1, 0.02, 0.04, 0.02), [front[0], front[1]], (y, q, x) => [x, y, Z + 0.22 + q], [
      0,
      4,
      Z - 1,
    ]),
    (x, y) => {
      const j = 0.85 + 0.2 * noise(x * 2, y * 3);
      return [j, j, j];
    },
  );
  parts.box("steel", w, 0.1, 0.12, 0, door, Z + 0.24, { r: 0.01 });
  parts.paint = [1, 1, 1];
}

/** A stair tower to TOWER: plate treads on stringers, plate decks, pipe rails, braced legs and a tin roof. */
function tower(parts: Parts): void {
  const { rise, tread, steps, top, roof: roofY, width } = TOWER;
  parts.wear = (_x, y) => 0.15 + 0.35 * sstep(1.2, 0, y);
  parts.paint = paintOf("grey");
  for (const [x, z, h] of TOWER_LEGS) parts.box("paint", 0.2, h, 0.2, x, h / 2, z, { r: 0.012 });
  for (const [x0, , z0, x1, y1, z1] of towerDecks())
    slab(parts, "steel", [x0, y1 - (z1 - z0 < 0.5 ? 0.04 : 0.15), z0, x1, y1, z1], undefined, 0.006);
  // Stringers under each flight; ties at the landing's height and braces above head height on the three outer faces.
  const run = tread * steps,
    climb = rise * steps;
  for (const x of [-2.4, -2.4 + width - 0.06])
    beam(parts, "paint", [x + 0.03, -0.1, -2.4], [x + 0.03, climb - 0.1, -2.4 + run], 0.1);
  for (const x of [0, width - 0.06])
    beam(parts, "paint", [x + 0.03, -0.1, -2.4 - run], [x + 0.03, climb - 0.1, -2.4], 0.1);
  // Ties only on the outer faces: a body walks under the platform, and a drawn brace there would not stop it.
  const faces: [RGB, RGB][] = [
    [
      [-2.3, 0, 2.3],
      [2.3, 0, 2.3],
    ],
    [
      [2.3, 0, 2.3],
      [2.3, 0, -2.3],
    ],
    [
      [2.3, 0, -2.3],
      [1.3, 0, -2.3],
    ],
  ];
  for (const [a, b] of faces)
    for (const y of [top - 0.22, roofY - 0.1]) beam(parts, "paint", [a[0], y, a[2]], [b[0], y, b[2]], 0.12);
  parts.paint = paintOf("yellow");
  parts.wear = () => 0.25;
  for (const r of towerRails()) rail(parts, r);
  // The roof, a sheet falling to the outside, and a floodlight under each outer corner.
  parts.paint = [1, 1, 1];
  const roof = new THREE.BoxGeometry(5.1, 0.04, 5.1);
  metreUV(roof);
  place(roof, 0, roofY + 0.05, 0, [0, 0, -0.06]);
  parts.add("cladding", roof, (x, y) => {
    const j = 0.85 + 0.25 * noise(x * 0.3, y);
    return [j, j * 0.98, j * 0.95];
  });
  for (const z of [-2.1, 2.1]) {
    parts.box("steel", 0.3, 0.22, 0.34, 2.2, roofY - 0.35, z, { r: 0.02, col: DARK });
    parts.box("steel", 0.02, 0.18, 0.3, 2.36, roofY - 0.35, z, { r: 0.004, col: [1.6, 1.55, 1.3] });
  }
}

/** Stroke letters on a 4 by 6 grid, for the coaster's name and draft marks. */
const GLYPH: Record<string, number[][]> = {
  M: [
    [0, 0, 0, 6],
    [0, 6, 2, 3],
    [2, 3, 4, 6],
    [4, 6, 4, 0],
  ],
  A: [
    [0, 0, 2, 6],
    [2, 6, 4, 0],
    [1, 2, 3, 2],
  ],
  R: [
    [0, 0, 0, 6],
    [0, 6, 3, 6],
    [3, 6, 4, 5],
    [4, 5, 4, 4],
    [4, 4, 3, 3],
    [3, 3, 0, 3],
    [2, 3, 4, 0],
  ],
  T: [
    [0, 6, 4, 6],
    [2, 6, 2, 0],
  ],
  2: [
    [0, 5, 1, 6],
    [1, 6, 3, 6],
    [3, 6, 4, 5],
    [4, 5, 4, 4],
    [4, 4, 0, 0],
    [0, 0, 4, 0],
  ],
  3: [
    [0, 6, 4, 6],
    [4, 6, 2, 3.5],
    [2, 3.5, 4, 2],
    [4, 2, 4, 1],
    [4, 1, 3, 0],
    [3, 0, 1, 0],
    [1, 0, 0, 1],
  ],
  4: [
    [3, 0, 3, 6],
    [3, 6, 0, 2],
    [0, 2, 4, 2],
  ],
  6: [
    [4, 6, 1, 6],
    [1, 6, 0, 5],
    [0, 5, 0, 1],
    [0, 1, 1, 0],
    [1, 0, 3, 0],
    [3, 0, 4, 1],
    [4, 1, 4, 2],
    [4, 2, 3, 3],
    [3, 3, 0, 3],
  ],
};
/** `text` in welded strokes `h` tall; at(u, v) maps metres along and up the line to a point on the plating. */
function letters(parts: Parts, text: string, h: number, at: (u: number, v: number) => RGB, col: Col): void {
  const k = h / 6;
  [...text].forEach((ch, i) => {
    for (const [u0, v0, u1, v1] of GLYPH[ch] ?? []) {
      const e = 0.35 / Math.hypot(u1 - u0, v1 - v0),
        du = (u1 - u0) * e,
        dv = (v1 - v0) * e;
      beam(
        parts,
        "paint",
        at((i * 5.5 + u0 - du) * k, (v0 - dv) * k),
        at((i * 5.5 + u1 + du) * k, (v1 + dv) * k),
        k * 0.7,
        col,
      );
    }
  });
}
/** The name's letters as filled outlines on a 4 by 6 grid, each counter after its outline. */
const NAME_GLYPH: Record<string, number[][][]> = {
  M: [
    [
      [0, 0],
      [0.95, 0],
      [0.95, 3.6],
      [1.65, 1.7],
      [2.35, 1.7],
      [3.05, 3.6],
      [3.05, 0],
      [4, 0],
      [4, 6],
      [3.05, 6],
      [2, 3.1],
      [0.95, 6],
      [0, 6],
    ],
  ],
  A: [
    [
      [0, 0],
      [0.95, 0],
      [1.3, 1.3],
      [2.7, 1.3],
      [3.05, 0],
      [4, 0],
      [2.45, 6],
      [1.55, 6],
    ],
    [
      [1.55, 2.2],
      [2.45, 2.2],
      [2, 3.95],
    ],
  ],
  R: [
    [
      [0, 0],
      [0.95, 0],
      [0.95, 2.3],
      [1.75, 2.3],
      [2.95, 0],
      [4, 0],
      [2.75, 2.45],
      [3.3, 2.65],
      [3.75, 3.05],
      [4, 3.6],
      [4, 4.75],
      [3.75, 5.35],
      [3.3, 5.8],
      [2.7, 6],
      [0, 6],
    ],
    [
      [0.95, 3.2],
      [2.55, 3.2],
      [2.9, 3.35],
      [3.05, 3.7],
      [3.05, 4.6],
      [2.9, 4.95],
      [2.55, 5.1],
      [0.95, 5.1],
    ],
  ],
  T: [
    [
      [0, 6],
      [0, 5.05],
      [1.52, 5.05],
      [1.52, 0],
      [2.48, 0],
      [2.48, 5.05],
      [4, 5.05],
      [4, 6],
    ],
  ],
};
/** `text` as flat painted letters `h` tall, laid on the plating by at(u, v) in metres along and up the line, each
 *  triangle cut finer so the letter bends with the hull; `face` points away from the plating. */
function name(parts: Parts, text: string, h: number, at: (u: number, v: number) => RGB, face: RGB, col: Col): void {
  const k = h / 6,
    n = 4,
    pos: number[] = [],
    uv: number[] = [];
  type V = [RGB, number, number];
  const tri = (a: V, b: V, d: V) => {
    const u = [b[0][0] - a[0][0], b[0][1] - a[0][1], b[0][2] - a[0][2]],
      w = [d[0][0] - a[0][0], d[0][1] - a[0][1], d[0][2] - a[0][2]];
    const facing =
      (u[1] * w[2] - u[2] * w[1]) * face[0] +
      (u[2] * w[0] - u[0] * w[2]) * face[1] +
      (u[0] * w[1] - u[1] * w[0]) * face[2];
    for (const [p, pu, pv] of facing > 0 ? [a, b, d] : [a, d, b]) {
      pos.push(...p);
      uv.push(pu, pv);
    }
  };
  [...text].forEach((ch, i) => {
    const [outline, ...holes] = NAME_GLYPH[ch].map((ring) =>
        ring.map(([u, v]) => new THREE.Vector2((i * 5 + u) * k, v * k)),
      ),
      flat = [outline, ...holes].flat();
    for (const [a, b, d] of THREE.ShapeUtils.triangulateShape(outline, holes)) {
      const [pa, pb, pd] = [flat[a], flat[b], flat[d]];
      const p = (s: number, t: number): V => {
        const u = pa.x + ((pb.x - pa.x) * s + (pd.x - pa.x) * t) / n,
          v = pa.y + ((pb.y - pa.y) * s + (pd.y - pa.y) * t) / n;
        return [at(u, v), u, v];
      };
      for (let s = 0; s < n; s++)
        for (let t = 0; t < n - s; t++) {
          tri(p(s, t), p(s + 1, t), p(s, t + 1));
          if (s + t < n - 1) tri(p(s + 1, t), p(s + 1, t + 1), p(s, t + 1));
        }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  parts.add("paint", g, col);
}
/** Weathered manila: the paint under the rope's light and dark strands. */
const MANILA: RGB = [0.4, 0.31, 0.18];
const ROPE: Col = (x, y, z) => {
  const j = 0.75 + 0.3 * noise(x * 6 + z * 6, y * 6);
  return [j, j * 0.95, j * 0.85];
};
/** A rope through `pts`, each span hanging in a catenary that sags `sags[i]` at its middle. */
function rope(parts: Parts, pts: RGB[], sags: number[], r = 0.032): void {
  const along: THREE.Vector3[] = [],
    k = 1.5,
    ck = Math.cosh(k);
  for (let i = 0; i < pts.length - 1; i++)
    for (let j = 0; j < 12; j++) {
      const t = j / 12,
        [a, b] = [pts[i], pts[i + 1]],
        dip = ((sags[i] ?? 0) * (ck - Math.cosh(k * (2 * t - 1)))) / (ck - 1);
      along.push(new THREE.Vector3(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - dip, a[2] + (b[2] - a[2]) * t));
    }
  along.push(new THREE.Vector3(...pts[pts.length - 1]));
  parts.add(
    "paint",
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(along, false, "centripetal"), along.length * 2, r, 6),
    ROPE,
  );
}

/** The coaster to BOAT: a navy hull over red bottom paint, wet and weedy at the waterline, with a raked stem, a
 *  forecastle, a raked transom, plating seams, a rubbing strake, anchors, name and draft marks; plated decks, pontoon
 *  hatch covers, a white house with framed glazing, liferafts, a funnel and two masts with radar and lights; gangways
 *  across the water and mooring lines to the quay's bollards. */
function boat(parts: Parts): void {
  const { beam: B, bow, stern, deck, keel, taper, gates, hatches, hatch, house, off } = BOAT,
    c = B / 2,
    water = WATER,
    brk = BOAT.fc.z,
    fy = floorAt(bow);
  const s0 = stemAt(deck),
    s1 = sternAt(deck),
    q0 = c - BOAT.quarter;
  // A station, named by its z at the deck, carried up and down the hull: toward each end it follows the stem's or the
  // transom's rake, so every row of a sweep runs the hull's whole length at its own height.
  const zOf = stationZ;
  const at = (side: number, st: number, y: number, o = 0): RGB => {
    const z = zOf(st, y);
    return [c + side * (hullHalf(z, y) + o), y, z];
  };
  const out = (side: number, z: number, o: number, y: number): RGB => [c + side * (hullHalf(z, y) + o), y, z];
  const stations: number[] = [s0, s0 + 0.15];
  for (let z = s0 + 0.4; z < taper - 0.01; z += 0.4) stations.push(z);
  for (let z = taper; z < STERN_RUN - 0.01; z += 0.5) stations.push(z);
  for (let z = STERN_RUN; z < s1 - 0.01; z += 0.25) stations.push(z);
  stations.push(s1);
  const between = (a: number, b: number) => [a, ...stations.filter((z) => z > a + 0.01 && z < b - 0.01), b];
  const prof = (zs: number[]) => zs.map((z) => [z, 0] as [number, number]);
  const navy: RGB = [0.04, 0.065, 0.12],
    boot = water + 0.39;
  // Bottom paint under the boot line, rust runs down the topsides; at the water a ragged fringe of weed under a wet band
  // that reaches higher in some places than others.
  const hull: Col = (x, y, z) => {
    const j = 0.88 + 0.22 * noise(z * 0.45 + x, y * 0.9),
      streak = sstep(0.55, 0.85, noise(z * 0.9, 7)) * sstep(topAt(z), water + 0.4, y) * 0.35;
    const paint: RGB = y < boot ? [0.34, 0.07, 0.05] : navy,
      base = lerp3([paint[0] * j, paint[1] * j, paint[2] * j], [0.2 * j, 0.1 * j, 0.05 * j], streak);
    const edge = water + 0.02 + 0.42 * noise(z * 1.1, x * 0.3 + 5),
      weed = sstep(edge + 0.03, edge - 0.05, y) * (0.7 + 0.3 * noise(z * 2.3, x));
    const dark = 1 - 0.45 * sstep(water + 0.5 + 0.5 * noise(z * 0.6, 3), water, y);
    return lerp3([base[0] * dark, base[1] * dark, base[2] * dark], [0.11 * j, 0.13 * j, 0.05 * j], weed);
  };
  parts.wear = (_x, y) => 0.25 + 0.4 * sstep(water + 1.2, water + 0.6, y) * sstep(water + 0.1, water + 0.5, y);
  const rows = [
    keel,
    keel + 1.2,
    water - 0.6,
    water - 0.12,
    water - 0.02,
    water + 0.08,
    water + 0.16,
    water + 0.24,
    water + 0.32,
    water + 0.36,
    boot - 0.01,
    boot + 0.01,
    COUNTER - 0.2,
    COUNTER - 0.1,
    COUNTER - 0.04,
    COUNTER - 0.01,
    COUNTER,
    deck,
  ];
  const up = (st: number, v: number, from: (z: number) => number) => {
    const z = zOf(st, deck);
    return from(z) + v * (topAt(z) - from(z));
  };
  // Outer plating below the deck; above it to the bulwark's top, broken at the gangway gates on the quay side.
  for (const side of [-1, 1])
    parts.add(
      "paint",
      sweep(prof(stations), rows, (st, _q, y) => at(side, st, y), [c, 0, 0]),
      hull,
    );
  const white: Col = (x, y, z) => {
    const j = 0.85 + 0.2 * noise(z * 0.7 + x, y * 2);
    return [j, j, j * 0.97];
  };
  const runs = gateRuns(s0, s1);
  for (const [side, list] of [
    [-1, runs],
    [1, [[s0, s1]]],
  ] as [number, number[][]][])
    for (const [a, b] of list) {
      parts.add(
        "paint",
        sweep(
          prof(between(a, b)),
          [0, 0.4, 0.75, 1],
          (st, _q, v) =>
            at(
              side,
              st,
              up(st, v, () => deck),
            ),
          [c, 0, 0],
        ),
        hull,
      );
      // The bulwark's inner face, from the forecastle's deck ahead of its break and the main deck aft of it.
      for (const [m, n, floor] of [
        [a, Math.min(b, brk), fy],
        [Math.max(a, brk), b, deck],
      ])
        if (n > m + 0.01)
          parts.add(
            "paint",
            sweep(
              prof(between(m, n)),
              [0, 1],
              (st, _q, v) =>
                at(
                  side,
                  st,
                  up(st, v, () => floor),
                  -0.2,
                ),
              [c, 0, 0],
              true,
            ),
            white,
          );
      parts.add(
        "paint",
        sweep(
          prof(between(a, b)),
          [0, 0.2],
          (st, _q, r) =>
            at(
              side,
              st,
              up(st, 1, () => deck),
              -r,
            ),
          [c, -10, 0],
        ),
        white,
      );
    }
  // The transom, raked aft between the rounded quarters, and its bulwark seen from on board.
  const tq = Array.from({ length: 11 }, (_, k) => [-1 + k / 5, 0] as [number, number]),
    tt = topAt(stern);
  parts.add(
    "paint",
    sweep(tq, [...rows, tt], (u, _q, y) => [c + u * q0, y, sternAt(y)], [c, 0, stern - 4]),
    hull,
  );
  parts.add(
    "paint",
    sweep(tq, [deck, tt], (u, _q, y) => [c + u * (q0 - 0.2), y, sternAt(y) - 0.2], [c, 0, stern - 4], true),
    white,
  );
  // The stem: a round bar down the raked forefront from the forecastle's head to the keel.
  const head = topAt(bow) + 0.15,
    lean = Math.atan2(BOAT.rake, BOAT.deck + BOAT.bulwark - keel),
    len = (head - keel) / Math.cos(lean);
  parts.cyl("paint", 0.17, 0.17, len, c, (head + keel) / 2, (bow + stemAt(head)) / 2, {
    seg: 10,
    rot: [-lean, 0, 0],
    col: hull,
  });
  // A rubbing strake round the hull and across the transom.
  for (const side of [-1, 1])
    parts.add(
      "paint",
      sweep(
        prof(stations),
        [0, 1, 2, 3],
        (st, _q, r) => {
          const [o, dy] = [
            [0, 0],
            [0.13, 0.04],
            [0.13, 0.19],
            [0, 0.23],
          ][r];
          return at(side, st, deck - 0.35 + dy, o);
        },
        [c, deck - 0.25, 0],
      ),
      navy,
    );
  parts.box("paint", 2 * q0, 0.23, 0.13, c, deck - 0.235, sternAt(deck - 0.235) + 0.065, { r: 0.03, col: navy });
  // Plating: seams along two strakes and butts every few metres; freeing ports at the main deck.
  parts.wear = () => 0.55;
  const seam: RGB = [0.03, 0.045, 0.085];
  for (const side of [-1, 1]) {
    for (const y of [water + 1.25, deck - 1.1])
      parts.add(
        "paint",
        sweep(prof(stations), [y, y + 0.03], (st, _q, yy) => at(side, st, yy, 0.008), [c, 0, 0]),
        seam,
      );
    for (let z = taper + 1.4; z < STERN_RUN; z += 4.6)
      beam(parts, "paint", out(side, z, 0.008, water - 0.4), out(side, z, 0.008, deck - 0.36), 0.03, seam);
    for (let z = taper + 1.5; z < STERN_RUN - 1; z += 3.5)
      if (side > 0 || !gates.some(([g0, g1]) => z > g0 - 0.5 && z < g1 + 0.5))
        parts.box("paint", 0.03, 0.3, 0.7, side > 0 ? B + 0.012 : -0.012, deck + 0.17, z, { r: 0.008, col: seam });
  }
  // Name on each bow and the transom; draft marks at bow and stern.
  parts.wear = () => 0.35;
  const paintW: RGB = [0.85, 0.84, 0.8];
  name(parts, "MARTA", 0.8, (u, v) => out(1, -22.6 - u, 0.012, 0.9 + v), [1, 0, 0], paintW);
  name(parts, "MARTA", 0.8, (u, v) => out(-1, -26.1 + u, 0.012, 0.9 + v), [-1, 0, 0], paintW);
  name(parts, "MARTA", 0.7, (u, v) => [c - 1.4 + u, -0.95 + v, sternAt(-0.95 + v) + 0.015], [0, 0, 1], paintW);
  for (const z0 of [taper + 1, STERN_RUN])
    for (const [label, d] of [
      ["3M", 3],
      ["2", 3.2],
      ["4", 3.4],
      ["6", 3.6],
    ] as [string, number][])
      letters(parts, label, 0.1, (u, v) => out(1, z0 - u, 0.012, keel + d + v), paintW);
  // Anchors stowed in their hawse pipes under the forecastle's deck, the chain from each to the windlass.
  const az = -28.4,
    ay = fy - 1.15,
    steel: RGB = [0.22, 0.2, 0.19];
  for (const s of [-1, 1]) {
    const h1 = (hullHalf(az + 0.05, ay) - hullHalf(az - 0.05, ay)) / 0.1,
      n = new THREE.Vector3(s, 0, -h1).normalize(),
      up = new THREE.Vector3(0, 1, 0);
    const m = new THREE.Matrix4().makeBasis(up.clone().cross(n), up, n).setPosition(...out(s, az, 0, ay));
    const put = (g: THREE.BufferGeometry, col: Col, mat: Mat = "steel") => {
      if (g.attributes.uv) metreUV(g);
      g.applyMatrix4(m);
      parts.add(mat, g, col);
    };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.rotateZ(rz);
      g.translate(x, y, z);
      return g;
    };
    const rim = new THREE.TorusGeometry(0.27, 0.06, 6, 18);
    rim.translate(0, 0, 0.03);
    put(rim, navy, "paint");
    const hole = new THREE.CylinderGeometry(0.24, 0.24, 0.02, 14);
    hole.rotateX(Math.PI / 2);
    put(hole, DARK);
    put(box(0.14, 1.05, 0.12, 0, -0.62, 0.14), steel);
    put(box(0.75, 0.2, 0.28, 0, -1.2, 0.16), steel);
    for (const f of [-1, 1]) put(box(0.22, 0.55, 0.12, f * 0.3, -0.98, 0.2, f * 0.35), steel);
    const [hx, , hz] = out(s, az, -0.55, fy),
      pts: RGB[] = [
        [c + s * 0.6, fy + 0.5, BOAT.windlass - 0.2],
        [c + s * 0.9, fy + 0.04, BOAT.windlass - 0.9],
        [hx, fy + 0.04, hz],
      ];
    parts.cyl("steel", 0.24, 0.26, 0.05, hx, fy + 0.025, hz, { seg: 14, col: steel });
    for (let i = 0; i < pts.length - 1; i++) {
      const a = new THREE.Vector3(...pts[i]),
        d = new THREE.Vector3(...pts[i + 1]).sub(a),
        k = Math.floor(d.length() / 0.11);
      const turn = new THREE.Matrix4().makeRotationFromQuaternion(
        new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), d.clone().normalize()),
      );
      for (let j = 0; j < k; j++) {
        const link = new THREE.TorusGeometry(0.055, 0.017, 4, 8),
          p = a.clone().addScaledVector(d, (j + 0.5) / k);
        link.scale(1.35, 1, 1);
        if (j % 2) link.rotateX(Math.PI / 2);
        link.applyMatrix4(turn);
        link.translate(p.x, p.y, p.z);
        parts.add("steel", link, steel);
      }
    }
  }
  // Decks: the long run in plates laid in three strakes with staggered butts; the forecastle, its break and the stern
  // as fans between the bulwarks.
  const lot = rng(41),
    green = (j: number): RGB => [0.1 * j, 0.2 * j, 0.14 * j],
    w = (B - 0.4) / 3;
  for (let i = 0; i < 3; i++)
    for (let z0 = taper + 0.1 - 2 * i; z0 < STERN_RUN; z0 += 6) {
      const a = Math.max(taper + 0.1, z0),
        len = Math.min(z0 + 6, STERN_RUN) - a;
      const worn = 0.3 + 0.35 * lot();
      parts.wear = () => worn;
      parts.box("paint", w - 0.025, 0.1, len - 0.025, 0.2 + w * (i + 0.5), deck - 0.05, a + len / 2, {
        r: 0.008,
        col: green(0.75 + 0.4 * lot()),
      });
    }
  parts.wear = () => 0.45;
  const fan = (zs: number[], y: number) =>
    parts.add(
      "paint",
      sweep(prof(zs), [-1, 1], (z, _q, r) => [c + r * Math.max(0, hullHalf(z, y) - 0.2), y, z], [c, y - 1, 0]),
      (x, _y, z) => green(0.8 + 0.35 * noise(x * 0.9, z * 0.9)),
    );
  const fcz = [stemAt(fy) + 0.3];
  for (let z = fcz[0] + 0.4; z < brk - 0.01; z += 0.4) fcz.push(z);
  fan([...fcz, brk], fy);
  fan([brk, taper + 0.1], deck);
  fan(between(STERN_RUN, s1 - 0.05), deck);
  // The forecastle's break: a white bulkhead with a store door, the stair up its middle and a rail either side.
  parts.wear = (_x, y) => 0.2 + 0.3 * sstep(deck + 1, deck, y);
  const bh = hullHalf(brk - 0.05, deck + 1) - 0.2;
  parts.box("paint", 2 * bh, fy - deck, 0.1, c, (deck + fy) / 2, brk - 0.05, { r: 0.02, col: white });
  parts.box("paint", 2 * bh + 0.1, 0.08, 0.16, c, fy - 0.04, brk - 0.02, { r: 0.02, col: white });
  parts.box("paint", 0.8, 1.7, 0.04, c - 3, deck + 0.87, brk + 0.02, { r: 0.04, col: [0.55, 0.56, 0.56] });
  for (const v of [-1, 1])
    parts.box("paint", 0.06, 1.82, 0.04, c - 3 + v * 0.45, deck + 0.91, brk + 0.03, {
      r: 0.008,
      col: [0.62, 0.63, 0.62],
    });
  const fs = fcStairs();
  for (const [x0, , z0, x1, y1, z1] of fs)
    slab(parts, "steel", [x0 + 0.05, y1 - 0.04, z0, x1 - 0.05, y1, z1], undefined, 0.006);
  for (const x of [fs[0][0] + 0.03, fs[0][3] - 0.03])
    beam(parts, "paint", [x, deck - 0.05, fs[0][5]], [x, fy - 0.05, brk], 0.1, white);
  for (const r of fcRails()) rail(parts, r);
  // Hatches: a grey coaming with stays, a cover of three red-brown pontoons with lifting lugs.
  const coaming: RGB = [0.5, 0.52, 0.53],
    cover: RGB = [0.3, 0.09, 0.06];
  for (const [z0, z1] of hatches) {
    parts.wear = () => 0.35;
    slab(parts, "paint", [hatch[0], deck, z0, hatch[1], deck + hatch[2] - 0.2, z1], coaming, 0.02);
    for (let z = z0 + 0.8; z < z1 - 0.4; z += 1.4)
      for (const x of [hatch[0] - 0.02, hatch[1] + 0.02])
        parts.box("paint", 0.04, hatch[2] - 0.3, 0.06, x, deck + (hatch[2] - 0.3) / 2, z, { r: 0.008, col: coaming });
    const len = (z1 - z0 + 0.08) / 3;
    for (let k = 0; k < 3; k++) {
      const worn = 0.3 + 0.2 * lot();
      parts.wear = () => worn;
      const zc = z0 - 0.04 + len * (k + 0.5);
      parts.box(
        "paint",
        hatch[1] - hatch[0] + 0.08,
        0.2,
        len - 0.03,
        (hatch[0] + hatch[1]) / 2,
        deck + hatch[2] - 0.1,
        zc,
        { r: 0.03, col: cover },
      );
      for (const x of [hatch[0] + 0.3, hatch[1] - 0.3])
        parts.box("steel", 0.12, 0.03, 0.06, x, deck + hatch[2] + 0.015, zc, { r: 0.008, col: [0.2, 0.18, 0.17] });
    }
  }
  // The derrick post between the hatches, its boom stowed along the deck.
  const post: [number, number] = [c, (hatches[0][1] + hatches[1][0]) / 2];
  parts.paint = paintOf("yellow");
  parts.wear = () => 0.3;
  parts.cyl("paint", 0.22, 0.26, BOAT.post, post[0], deck + BOAT.post / 2, post[1], { seg: 14 });
  beam(parts, "paint", [post[0], deck + 1.6, post[1] - 0.3], [post[0], deck + 5.4, hatches[0][0] + 0.5], 0.2);
  beam(parts, "steel", [post[0], deck + 7.3, post[1]], [post[0], deck + 5.4, hatches[0][0] + 0.5], 0.03, DARK);
  parts.paint = [1, 1, 1];
  // The house: two decks of accommodation, framed glazing round the wheelhouse, portholes and doors below.
  const [hx0, hx1, hz0, hz1, hh] = house,
    mid = (hx0 + hx1) / 2;
  parts.wear = (_x, y) => 0.2 + 0.3 * sstep(deck + 1, deck, y);
  slab(parts, "paint", [hx0, deck, hz0, hx1, deck + hh, hz1], white, 0.03);
  parts.box("paint", hx1 - hx0 + 0.3, 0.12, hz1 - hz0 + 0.3, mid, deck + hh / 2, (hz0 + hz1) / 2, {
    r: 0.02,
    col: white,
  });
  parts.box("paint", hx1 - hx0 + 0.24, 0.1, hz1 - hz0 + 0.24, mid, deck + hh - 0.02, (hz0 + hz1) / 2, {
    r: 0.02,
    col: white,
  });
  const wy = deck + hh - 1.3,
    frame: RGB = [0.62, 0.63, 0.62];
  const glass =
    (y0: number, y1: number): Col =>
    (_x, y) =>
      lerp3([0.03, 0.045, 0.06], [0.2, 0.25, 0.3], sstep(y0, y1, y));
  // A framed pane in the face whose outward normal is (nx, nz), its middle at (x, y, z), `a` wide and `h` tall.
  const pane = (nx: number, nz: number, x: number, y: number, z: number, a: number, h: number) => {
    const at = (o: number, along: number): [number, number] => [
      x + nx * o + (nz ? along : 0),
      z + nz * o + (nx ? along : 0),
    ];
    const dims = (along: number, o: number): [number, number] => (nx ? [o, along] : [along, o]);
    parts.wear = () => 0;
    const [gx, gz] = at(0.006, 0),
      [gw, gd] = dims(a, 0.02);
    parts.box("paint", gw, h, gd, gx, y, gz, { r: 0.004, col: glass(y - h / 2, y + h / 2) });
    parts.wear = () => 0.25;
    for (const v of [-1, 1]) {
      const [fx, fz] = at(0.02, 0),
        [fw, fd] = dims(a + 0.12, 0.04);
      parts.box("paint", fw, 0.06, fd, fx, y + v * (h / 2 + 0.03), fz, { r: 0.008, col: frame });
      const [sx, sz] = at(0.02, v * (a / 2 + 0.03)),
        [sw, sd] = dims(0.06, 0.04);
      parts.box("paint", sw, h, sd, sx, y, sz, { r: 0.008, col: frame });
    }
  };
  for (let x = hx0 + 0.6; x < hx1 - 0.5; x += 1.15) pane(0, -1, x + 0.35, wy, hz0, 0.9, 0.85);
  for (let x = hx0 + 1.2; x < hx1 - 1; x += 1.6) pane(0, 1, x + 0.35, wy, hz1, 0.9, 0.85);
  for (const [s, x] of [
    [-1, hx0],
    [1, hx1],
  ] as [number, number][]) {
    for (let z = hz0 + 0.5; z < hz1 - 1; z += 1.25) pane(s, 0, x, wy, z + 0.45, 0.9, 0.85);
    for (const z of [hz0 + 2.2, hz1 - 2.2]) {
      parts.wear = () => 0;
      parts.cyl("paint", 0.22, 0.22, 0.03, x + s * 0.005, deck + 1.55, z, {
        rot: [0, 0, Math.PI / 2],
        seg: 16,
        col: glass(deck + 1.33, deck + 1.77),
      });
      parts.wear = () => 0.25;
      const ring = new THREE.TorusGeometry(0.25, 0.035, 6, 18);
      ring.rotateY(Math.PI / 2);
      ring.translate(x + s * 0.02, deck + 1.55, z);
      parts.add("paint", ring, frame);
    }
    // A weathertight door with its frame and dogs; two liferaft canisters on cradles above.
    const dz = (hz0 + hz1) / 2;
    parts.wear = () => 0.35;
    parts.box("paint", 0.04, 1.95, 0.8, x + s * 0.02, deck + 1.0, dz, { r: 0.04, col: [0.55, 0.56, 0.56] });
    for (const v of [-1, 1]) {
      parts.box("paint", 0.04, 2.1, 0.06, x + s * 0.02, deck + 1.05, dz + v * 0.45, { r: 0.008, col: frame });
      parts.box("steel", 0.04, 0.05, 0.16, x + s * 0.04, deck + 1.0 + v * 0.45, dz + 0.25, { r: 0.01, col: DARK });
    }
    parts.box("paint", 0.04, 0.06, 0.96, x + s * 0.02, deck + 2.07, dz, { r: 0.008, col: frame });
    for (const z of [hz0 + 2.6, hz0 + 4.0]) {
      parts.cyl("paint", 0.3, 0.3, 1.15, x + s * 0.42, deck + 3.05, z, {
        rot: [Math.PI / 2, 0, 0],
        seg: 16,
        col: (_x, _y, zz) => (Math.abs(zz - z) < 0.1 ? [0.1, 0.1, 0.1] : [0.86, 0.86, 0.84]),
      });
      for (const v of [-0.4, 0.4])
        parts.box("steel", 0.42, 0.06, 0.08, x + s * 0.22, deck + 2.72, z + v, { r: 0.01, col: [0.3, 0.3, 0.3] });
    }
  }
  // The stair up the fore face and the roof's rails.
  for (const [x0, , z0, x1, y1, z1] of boatStairs())
    slab(parts, "steel", [x0, y1 - 0.04, z0 + 0.05, x1, y1, z1], undefined, 0.006);
  const st = boatStairs(),
    n = st.length;
  for (const z of [st[0][2] + 0.03, st[0][5] - 0.03])
    beam(parts, "paint", [st[0][0], deck - 0.1, z], [st[n - 1][3], st[n - 1][4] - 0.1, z], 0.1, white);
  const ry = deck + hh,
    r = 0.06;
  for (const s of [
    [hx0, ry, hz1 - r, hx1, ry + BOAT.bulwark, hz1],
    [hx0, ry, hz0, hx0 + r, ry + BOAT.bulwark, hz1],
    [hx1 - r, ry, hz0, hx1, ry + BOAT.bulwark, hz1],
  ] as Solid[])
    rail(parts, s);
  // The funnel: buff with a red band and black top, a rim, two exhausts and a grille.
  const [fx, fz] = BOAT.funnel;
  parts.wear = (_x, y) => 0.15 + 0.4 * sstep(ry + 2.4, ry + 3, y);
  parts.cyl("paint", 0.75, 0.85, 3, fx, ry + 1.5, fz, {
    seg: 24,
    col: (_x, y) => (y > ry + 2.5 ? [0.03, 0.03, 0.035] : y > ry + 1.9 ? [0.45, 0.06, 0.05] : [0.75, 0.6, 0.3]),
  });
  const lip = new THREE.TorusGeometry(0.75, 0.05, 6, 24);
  lip.rotateX(Math.PI / 2);
  lip.translate(fx, ry + 3, fz);
  parts.add("steel", lip, DARK);
  for (const [dx, rr] of [
    [-0.25, 0.16],
    [0.25, 0.11],
  ])
    parts.cyl("steel", rr, rr, 1.1, fx + dx, ry + 3.2, fz + 0.1, { seg: 12, col: [0.12, 0.1, 0.09] });
  parts.box("steel", 0.7, 0.5, 0.04, fx, ry + 1.0, fz - 0.84, { r: 0.01, col: DARK });
  // The mainmast on the roof: radar on a platform, a crosstree with lights and aerials, stays to the roof's corners.
  const [mx, mz, mh] = BOAT.mainmast,
    mastCol: RGB = [0.82, 0.82, 0.8];
  parts.wear = () => 0.25;
  parts.cyl("paint", 0.07, 0.11, mh, mx, ry + mh / 2, mz, { seg: 12, col: mastCol });
  parts.box("steel", 1.1, 0.06, 0.9, mx, ry + 3.6, mz, { r: 0.01, col: [0.35, 0.36, 0.36] });
  parts.cyl("paint", 0.14, 0.17, 0.35, mx, ry + 3.8, mz, { seg: 12, col: mastCol });
  parts.box("paint", 2.4, 0.16, 0.12, mx, ry + 4.05, mz, { r: 0.04, col: [0.9, 0.9, 0.88] });
  parts.box("paint", 2.2, 0.08, 0.08, mx, ry + 4.9, mz, { r: 0.01, col: mastCol });
  for (const v of [-1, 1]) {
    parts.cyl("steel", 0.015, 0.015, 1.6, mx + v * 1.05, ry + 5.7, mz, { seg: 6, col: DARK });
    parts.cyl("paint", 0.06, 0.06, 0.16, mx + v * 0.7, ry + 5.02, mz, {
      seg: 10,
      col: v < 0 ? [0.5, 0.1, 0.08] : [0.1, 0.4, 0.15],
    });
    for (const z of [hz0 + 0.1, hz1 - 0.1])
      beam(parts, "steel", [mx, ry + 4.8, mz], [v < 0 ? hx0 + 0.1 : hx1 - 0.1, ry + 0.02, z], 0.014, DARK);
  }
  parts.cyl("paint", 0.07, 0.07, 0.2, mx, ry + mh + 0.1, mz, { seg: 10, col: [0.95, 0.93, 0.85] });
  parts.cyl("steel", 0.09, 0.04, 0.3, mx, ry + 2.6, mz - 0.18, { rot: [Math.PI / 2, 0, 0], seg: 10, col: DARK });
  // The foremast at the bow: a light on its crosstree, a stay to the stem's head and shrouds to the bulwarks.
  const [fmz, fmh] = BOAT.foremast;
  parts.cyl("paint", 0.09, 0.16, deck + fmh - fy, c, (fy + deck + fmh) / 2, fmz, { seg: 12, col: mastCol });
  parts.box("paint", 1.6, 0.08, 0.08, c, deck + fmh - 2.2, fmz, { r: 0.01, col: mastCol });
  parts.cyl("paint", 0.08, 0.08, 0.22, c, deck + fmh + 0.11, fmz, { seg: 10, col: [0.95, 0.93, 0.85] });
  beam(parts, "steel", [c, deck + fmh - 0.2, fmz], [c, head, stemAt(head) + 0.15], 0.014, DARK);
  for (const v of [-1, 1])
    beam(
      parts,
      "steel",
      [c, deck + fmh - 2.2, fmz],
      [c + v * (hullHalf(fmz + 1.6, topAt(fmz + 1.6)) - 0.1), topAt(fmz + 1.6) + 0.02, fmz + 1.6],
      0.014,
      DARK,
    );
  // Gangways across the water, mooring bitts on deck and the anchor windlass.
  for (const [g0, g1] of gates) {
    const a = g0 + 0.06,
      e = g1 - 0.06;
    // A step on the quay with a yellow nosing; the plate across the water on a yellow channel stringer each side under
    // the rails, cross frames under it, and its hinge bar on the deck's edge.
    const yellow: RGB = [0.75, 0.6, 0.1];
    slab(parts, "steel", [-off - 0.6, 0.01, a, -off, 0.25, e], undefined, 0.01);
    slab(parts, "paint", [-off - 0.62, 0.2, a, -off - 0.52, 0.26, e], yellow, 0.01);
    slab(parts, "steel", [-off, deck - 0.05, a, 0.25, deck, e], undefined, 0.006);
    for (const z of [g0, g1 - 0.06]) {
      slab(parts, "paint", [-off, 0.25, z, 0, deck, z + 0.06], yellow, 0.01);
      slab(
        parts,
        "paint",
        [-off, 0.25, z + (z === g0 ? 0.06 : -0.02), 0, 0.29, z + (z === g0 ? 0.08 : 0)],
        yellow,
        0.005,
      );
    }
    for (let k = 1; k < 4; k++)
      parts.box("steel", 0.06, 0.15, e - a, -off + (off * k) / 4, deck - 0.125, (a + e) / 2, { r: 0.01, col: DARK });
    parts.cyl("steel", 0.05, 0.05, e - a, -0.03, deck - 0.03, (a + e) / 2, {
      rot: [Math.PI / 2, 0, 0],
      seg: 10,
      col: DARK,
    });
    for (const z of [g0, g1 - 0.06]) rail(parts, [-off, BOAT.deck, z, 0, BOAT.deck + 1.1, z + 0.06]);
  }
  for (const z of BOAT.bitts)
    for (const dz of [-0.3, 0.3])
      parts.cyl("steel", 0.11, 0.13, 0.45, 0.9, floorAt(z) + 0.22, z + dz, { seg: 10, col: DARK });
  parts.cyl("steel", 0.4, 0.4, 1.6, c, fy + 0.5, BOAT.windlass, {
    rot: [0, 0, Math.PI / 2],
    seg: 14,
    col: [0.3, 0.3, 0.3],
  });
  for (const s of [-1, 1])
    parts.box("steel", 0.2, 0.9, 0.9, c + s * 0.85, fy + 0.45, BOAT.windlass, { r: 0.03, col: [0.3, 0.3, 0.3] });
  // Fenders hung over the quay side on lines from the bulwark's cap.
  parts.wear = () => 0;
  parts.paint = MANILA;
  for (const [x0, y0, z0, x1, y1, z1] of boatFenders()) {
    const x = (x0 + x1) / 2,
      z = (z0 + z1) / 2,
      cap = topAt(z),
      black: Col = (_x, yy) => {
        const j = 0.06 + 0.04 * sstep(y0, y1, yy);
        return [j, j, j * 1.05];
      };
    parts.add(
      "paint",
      new THREE.CapsuleGeometry(FENDER.r, y1 - y0 - 2 * FENDER.r, 4, 12).translate(x, (y0 + y1) / 2, z),
      black,
    );
    rope(
      parts,
      [
        [x, y1, z],
        [x + 0.02, cap - 0.4, z],
        [-0.06, cap + 0.04, z],
        [0.12, cap + 0.04, z],
      ],
      [],
      0.018,
    );
    parts.box("steel", 0.1, 0.05, 0.2, 0.13, cap + 0.025, z, { r: 0.01, col: [0.25, 0.25, 0.25] });
  }
  // Mooring lines from the berth's bollards through chocks on the bulwark's cap, to a coil or a bitt on deck.
  const bx = -off - 0.45;
  for (const [bz, cz, coil] of [
    [-21, -24.6, true],
    [-3, 1, true],
    [9, 5, true],
    [21, 18.4, false],
  ] as [number, number, boolean][]) {
    const ct = topAt(cz),
      h = hullHalf(cz, ct),
      cx = c - h + 0.1,
      floor = floorAt(cz),
      cc = c - hullHalf(cz, floor + 0.5) + 0.75;
    parts.box("steel", 0.24, 0.14, 0.36, cx, ct + 0.07, cz, { r: 0.03, col: [0.25, 0.25, 0.25] });
    const away = cz > bz ? 1 : -1,
      end: RGB = coil ? [cc, floor + 0.04, cz + away * 0.4] : [0.9, floor + 0.3, BOAT.bitts[1] + 0.3];
    // An eye dropped over the bollard's post under its head, hanging out to the chock, through it and down inboard.
    const eye = new THREE.TorusGeometry(0.21, 0.03, 6, 16);
    eye.rotateX(Math.PI / 2);
    eye.translate(bx, 0.4, bz);
    parts.add("paint", eye, ROPE);
    rope(
      parts,
      [[bx + 0.22, 0.4, bz], [c - h - 0.08, ct + 0.06, cz], [c - h + 0.23, ct + 0.06, cz], end],
      [0.3, 0, 0.06],
    );
    if (coil)
      for (const [rr, dy] of [
        [0.3, 0.035],
        [0.22, 0.09],
      ]) {
        const g = new THREE.TorusGeometry(rr, 0.035, 6, 20);
        g.rotateX(Math.PI / 2);
        g.translate(cc + 0.2, floor + dy, end[2] + away * 0.3);
        parts.add("paint", g, ROPE);
      }
  }
  parts.paint = [1, 1, 1];
}

/** A flat painted mark on the quay's concrete, as quads a metre or so long so its wear varies along it. Corners go round
 *  anticlockwise seen from above: (x0, z1), (x1, z1), (x1, z0), (x0, z0). */
function flat(parts: Parts, [a, b, c, d]: [number, number][], paint: RGB, s: number, layer: Mat): void {
  const y = 0.015;
  parts.paint = paint;
  parts.wear = () => 0.05;
  const n = Math.max(
    1,
    Math.round(Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(d[0] - a[0], d[1] - a[1])) / 1.2),
  );
  const along = Math.hypot(b[0] - a[0], b[1] - a[1]) >= Math.hypot(d[0] - a[0], d[1] - a[1]),
    at = (p: [number, number], q: [number, number], t: number): [number, number] => [
      p[0] + (q[0] - p[0]) * t,
      p[1] + (q[1] - p[1]) * t,
    ];
  for (let k = 0; k < n; k++) {
    const t0 = k / n,
      t1 = (k + 1) / n;
    const q = along
      ? [at(a, b, t0), at(a, b, t1), at(d, c, t1), at(d, c, t0)]
      : [at(a, d, t0), at(b, c, t0), at(b, c, t1), at(a, d, t1)];
    const tri = [q[0], q[1], q[2], q[0], q[2], q[3]],
      g = new THREE.BufferGeometry();
    g.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(
        tri.flatMap(([x, z]) => [x, y, z]),
        3,
      ),
    );
    g.setAttribute(
      "normal",
      new THREE.Float32BufferAttribute(
        tri.flatMap(() => [0, 1, 0]),
        3,
      ),
    );
    g.setAttribute(
      "uv",
      new THREE.Float32BufferAttribute(
        tri.flatMap(([x, z]) => [x, z]),
        2,
      ),
    );
    parts.add(layer, g, markWear(s));
  }
}
const rect = (parts: Parts, x0: number, z0: number, x1: number, z1: number, paint: RGB, s: number, layer: Mat) =>
  flat(
    parts,
    [
      [x0, z1],
      [x1, z1],
      [x1, z0],
      [x0, z0],
    ],
    paint,
    s,
    layer,
  );
/** Road paint, dulled and greyed in patches where wheels run over it. */
const markWear =
  (s: number): Col =>
  (x, _y, z) => {
    const q = sstep(0.45, 0.85, noise(x * 0.9 + s, z * 0.9 - s)) * 0.45 + 0.15 * noise(x * 6 + s, z * 6);
    return [1 - q * 0.5, 1 - q * 0.52, 1 - q * 0.45];
  };
const YELLOW = paintOf("yellow"),
  WHITE: RGB = [0.8, 0.8, 0.77],
  SOOT: RGB = [0.05, 0.05, 0.05];
/** Yellow and black diagonal hatching over a rectangle, as round a crane's bogie or a mast's foot. */
function hatch(parts: Parts, x0: number, z0: number, x1: number, z1: number, s: number): void {
  const w = x1 - x0,
    cl = (z: number) => Math.min(z1, Math.max(z0, z)),
    band = 0.4;
  for (let k = 0, z = z0 - w; z < z1; k++, z += band)
    flat(
      parts,
      [
        [x0, cl(z + band)],
        [x1, cl(z + band + w)],
        [x1, cl(z + w)],
        [x0, cl(z)],
      ],
      k % 2 ? SOOT : YELLOW,
      s + k,
      k % 2 ? "mark1" : "mark2",
    );
}
type Pt = [number, number];
const arc = (z: number, from: number, to: number): Pt[] => {
  const n = Math.ceil((to - from) / 18);
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = ((from + ((to - from) * i) / n) * Math.PI) / 180;
    return [0.25 + 0.17 * Math.cos(a), z + 0.17 * Math.sin(a)];
  });
};
const TOP = 0.215,
  FOOT = 0.685,
  SIX: Pt[][] = [arc(FOOT, 0, 360), [[0.08, 0.48], ...arc(TOP, 180, 320)]];
/** Round stencil digits by the middle of their strokes, each 0.5 wide and 0.9 long, angles clockwise from the right. There is no
 *  2 and no 5: angular ones that lie across each other on the floor can look like a swastika. */
const DIGIT: Record<string, Pt[][]> = {
  0: [
    [...arc(TOP, -75, 0), ...arc(FOOT, 0, 75)],
    [...arc(FOOT, 105, 180), ...arc(TOP, 180, 255)],
  ],
  1: [
    [
      [0.32, 0],
      [0.32, 0.9],
    ],
    [
      [0.23, 0.07],
      [0.1, 0.22],
    ],
  ],
  3: [arc(TOP, -150, 85), arc(FOOT, -85, 150)],
  4: [
    [
      [0.36, 0],
      [0.36, 0.9],
    ],
    [
      [0.25, 0.04],
      [0.07, 0.6],
      [0.28, 0.6],
    ],
  ],
  6: SIX,
  7: [
    [
      [0.04, 0.045],
      [0.43, 0.045],
      [0.18, 0.9],
    ],
  ],
  8: [arc(TOP, 0, 360), arc(FOOT, 0, 360)],
  9: SIX.map((line) => line.map(([x, z]): Pt => [0.5 - x, 0.9 - z])),
};
/** The numbers of the bays, in their order, without those that extremists use as signs. Bays after the last one have none. */
const BAYS = Array.from({ length: 90 }, (_, i) => `${i + 10}`).filter(
  (n) => [...n].every((ch) => ch in DIGIT) && !["14", "18", "88"].includes(n),
);
/** `text` painted on the ground, read from +z. */
function number(parts: Parts, text: string, s: number): void {
  const half = 0.045;
  [...text].forEach((ch, i) => {
    for (const line of DIGIT[ch]) {
      const to = line.slice(1).map(([x, z], k): Pt => {
        const [dx, dz] = [x - line[k][0], z - line[k][1]],
          l = Math.hypot(dx, dz);
        return [-dz / l, dx / l];
      });
      // Both edges of the stroke at each point, mitred between the two pieces that meet there.
      const edges = line.map(([x, z], k): [Pt, Pt] => {
        const a = to[k - 1] ?? to[k],
          b = to[k] ?? a,
          m = half / (1 + a[0] * b[0] + a[1] * b[1]),
          [u, v] = [(a[0] + b[0]) * m, (a[1] + b[1]) * m],
          at = x + i * 0.7;
        return [
          [at + u, z + v],
          [at - u, z - v],
        ];
      });
      edges.slice(1).forEach(([b, c], k) => flat(parts, [edges[k][0], b, c, edges[k][1]], WHITE, s, "mark4"));
    }
  });
}

type Rect = [number, number, number, number];
/** What is left of `r` where `b` does not lie: up to four strips. */
function minus(r: Rect, b: Rect): Rect[] {
  const [x0, z0, x1, z1] = r,
    [bx0, bz0, bx1, bz1] = b;
  if (bx0 >= x1 || bx1 <= x0 || bz0 >= z1 || bz1 <= z0) return [r];
  const mx0 = Math.max(x0, bx0),
    mx1 = Math.min(x1, bx1);
  return (
    [
      [x0, z0, mx0, z1],
      [mx1, z0, x1, z1],
      [mx0, z0, mx1, bz0],
      [mx0, bz1, mx1, z1],
    ] as Rect[]
  ).filter(([a, c, e, f]) => e - a > 1e-4 && f - c > 1e-4);
}

/** The yard's paint: a bay outline and number round each grounded box, a dashed lane down the middle, the quay's
 *  safety line. Drawing only; nothing here stands proud of the concrete. Every box stands square to the dock, so the
 *  outlines are laid in the dock's own frame: where two bays meet they share one line, and none runs past the yard's
 *  wall or under the quay's kerb. */
function markings(parts: Parts): void {
  const [yx0, , yz0, yz1] = YARD,
    inYard = (r: Rect): Rect => [
      Math.max(r[0], yx0),
      Math.max(r[1], yz0),
      Math.min(r[2], QUAY_X - 0.5),
      Math.min(r[3], yz1),
    ];
  const meets = (a: Rect, b: Rect, g = 0) => a[0] < b[2] + g && b[0] < a[2] + g && a[1] < b[3] + g && b[1] < a[3] + g;
  // A mast's foot is hatched (mast()), and a crane's rails run in channels with hatching round each bogie (crane()):
  // lines stop at them.
  const laid: Rect[] = LAYOUT.filter(([k]) => k === "mast").map(([, x, z]): Rect => [
    x - 0.9,
    z - 0.9,
    x + 0.9,
    z + 0.9,
  ]);
  for (const [, x, z] of LAYOUT.filter(([k]) => k === "crane"))
    for (const s of [-1, 1]) {
      const L = CRANE.leg,
        rx = x + s * L;
      laid.push(
        [rx - 0.14, yz0, rx + 0.14, yz1],
        ...[-L, L].map((zz): Rect => [rx - 1.1, z + zz - 3, rx + 1.1, z + zz + 3]),
      );
    }
  // One seed for every line, so where one bay's line runs on into another's the wear carries across the join.
  const lay = (r: Rect) => {
    const c = inYard(r);
    if (c[2] - c[0] < 1e-4 || c[3] - c[1] < 1e-4) return;
    for (const p of laid.reduce((ps, b) => ps.flatMap((q) => minus(q, b)), [c])) rect(parts, ...p, YELLOW, 0, "mark2");
    laid.push(c);
  };
  parts.at.makeTranslation(DOCK_AT[0], DOCK_LEVEL, DOCK_AT[1]);
  // Each grounded box's footprint (an open kind's first solid is one side wall, so all of them), in the dock's frame.
  const bays = LAYOUT.flatMap(([kind, x, z, turn = 0, lift = 0], i) => {
    if (!kind.startsWith("container") || lift !== 0) return [];
    const all = SOLIDS[kind],
      x0 = Math.min(...all.map((b) => b[0])),
      z0 = Math.min(...all.map((b) => b[2])),
      x1 = Math.max(...all.map((b) => b[3])),
      z1 = Math.max(...all.map((b) => b[5]));
    const c = Math.round(Math.cos(turn)),
      n = Math.round(Math.sin(turn)),
      to = (u: number, v: number): [number, number] => [x + u * c + v * n, z - u * n + v * c];
    const span = (a: [number, number], b: [number, number]): Rect => [
      Math.min(a[0], b[0]),
      Math.min(a[1], b[1]),
      Math.max(a[0], b[0]),
      Math.max(a[1], b[1]),
    ];
    return [{ i, x, z, turn, x0, x1, to, span, box: span(to(x0, z0), to(x1, z1)) }];
  });
  // An outline 0.35 m off its box; two boxes whose outlines would meet share one line midway between them.
  const m = 0.35,
    t = 0.16,
    outlines = bays.map(({ box: p }) => {
      const o: Rect = [p[0] - m, p[1] - m, p[2] + m, p[3] + m];
      for (const { box: q } of bays)
        if (q !== p && meets(p, q, 2 * m)) {
          if (p[2] <= q[0]) o[2] = Math.min(o[2], (p[2] + q[0] + t) / 2);
          else if (q[2] <= p[0]) o[0] = Math.max(o[0], (q[2] + p[0] - t) / 2);
          else if (p[3] <= q[1]) o[3] = Math.min(o[3], (p[3] + q[1] + t) / 2);
          else if (q[3] <= p[1]) o[1] = Math.max(o[1], (q[3] + p[1] - t) / 2);
        }
      for (const r of [
        [o[0], o[1], o[2], o[1] + t],
        [o[0], o[3] - t, o[2], o[3]],
        [o[0], o[1] + t, o[0] + t, o[3] - t],
        [o[2] - t, o[1] + t, o[2], o[3] - t],
      ] as Rect[])
        lay(r);
      return o;
    });
  // The number in the lane past the box's +x end, or its -x end where the +x end has no yard, meets other paint or has a
  // prop standing on it, its foot to the lane so it reads from there; none where neither end has room.
  const numbers: Rect[] = [],
    standing = LAYOUT.filter(([k, , , , lift = 0]) => SOLIDS[k] && lift === 0 && !k.startsWith("container"))
      .flatMap((item) => pieceSolids(item))
      .filter((s) => s[1] < 2)
      .map((s): Rect => [s[0], s[2], s[3], s[5]]);
  bays.forEach(({ i, x, z, turn, x0, x1, to, span }) => {
    const text = BAYS[numbers.length];
    if (!text) return;
    const len = text.length * 0.7 - 0.2;
    const spot = (
      [
        [x1 + 0.7, 1],
        [x0 - 0.7, -1],
      ] as const
    )
      .map(([u, e]) => ({ u, e, r: span(to(u, -len / 2), to(u + e * 0.9, len / 2)) }))
      .find(
        ({ r }) =>
          r[0] >= yx0 &&
          r[2] <= QUAY_X - 0.5 &&
          r[1] >= yz0 &&
          r[3] <= yz1 &&
          ![...laid, ...numbers, ...standing, ...bays.map((b) => b.box)].some((b) => meets(r, b, 0.15)),
      );
    if (!spot) return;
    numbers.push(spot.r);
    parts.at
      .makeRotationY(turn)
      .setPosition(DOCK_AT[0] + x, DOCK_LEVEL, DOCK_AT[1] + z)
      .multiply(new THREE.Matrix4().makeRotationY((spot.e * Math.PI) / 2).setPosition(spot.u, 0, (spot.e * len) / 2));
    number(parts, text, i);
  });
  // The lane's dashes stop 0.3 m short of any bay or paint across their way; none shorter than half a metre is left.
  parts.at.makeTranslation(DOCK_AT[0], DOCK_LEVEL, DOCK_AT[1]);
  const across = [...laid, ...numbers, ...outlines]
    .filter((r) => meets(r, [1.92, yz0, 2.08, yz1], 0.3))
    .map((r): Rect => [1.92, r[1] - 0.3, 2.08, r[3] + 0.3]);
  for (let z = yz0 + 1; z < yz1 - 3; z += 6)
    for (const d of across.reduce((ps, b) => ps.flatMap((q) => minus(q, b)), [[1.92, z, 2.08, z + 3] as Rect]))
      if (d[3] - d[1] >= 0.5) rect(parts, ...d, WHITE, z, "mark2");
  for (const p of laid.reduce(
    (ps, b) => ps.flatMap((q) => minus(q, b)),
    [[QUAY_X - 3.1, yz0, QUAY_X - 2.95, yz1] as Rect],
  ))
    rect(parts, ...p, YELLOW, 3, "mark3");
}

/** The quay crane to CRANE, at `z` along the quay: white steel, the A-frame and boom banded red, rails in the concrete. */
function crane(parts: Parts, z: number): void {
  const L = CRANE.leg,
    [g0, g1, gx0, gx1] = CRANE.girder,
    y0 = YARD[2] - z,
    y1 = YARD[3] - z,
    red = paintOf("red");
  const white = grime(0, 4) as (x: number, y: number, z: number) => RGB,
    banded: Col = (x, y, zz) => {
      const w = white(x, y, zz);
      return Math.floor(y / 2.5) % 2 ? [w[0] * red[0] * 1.6, w[1] * red[1] * 1.6, w[2] * red[2] * 1.6] : w;
    };
  // Rails set flush in a dark channel, and hatching round each bogie; the channel gives way to the hatching's own black.
  for (const x of [-L, L]) {
    for (const [a, b] of [
      [y0, -L - 3],
      [3 - L, L - 3],
      [L + 3, y1],
    ])
      rect(parts, x - 0.14, a, x + 0.14, b, SOOT, x, "mark1");
    slab(parts, "steel", [x - 0.04, 0, y0, x + 0.04, 0.02, y1], [0.6, 0.58, 0.55], 0.005);
    for (const zz of [-L, L]) hatch(parts, x - 1.1, zz - 3, x + 1.1, zz + 3, x + zz);
  }
  parts.paint = [0.12, 0.24, 0.42];
  parts.wear = (_x, y) => 0.12 + 0.4 * sstep(2, 0, y);
  for (const x of [-L, L])
    for (const zz of [-L, L]) {
      slab(parts, "paint", [x - 0.42, 0.55, zz - 2.2, x + 0.42, 1.25, zz + 2.2], white, 0.03);
      for (const s of [-1, 1])
        slab(
          parts,
          "paint",
          [x + s * 0.55 - (s > 0 ? 0.08 : 0), 0.25, zz - 2.15, x + s * 0.55 + (s < 0 ? 0.08 : 0), 0.8, zz + 2.15],
          white,
          0.01,
        );
      slab(parts, "paint", [x - 0.55, 1.25, zz - 1.2, x + 0.55, 1.4, zz + 1.2], white, 0.02);
      for (const dz of [-1.7, -0.58, 0.58, 1.7])
        parts.cyl("steel", 0.33, 0.33, 0.24, x, 0.34, zz + dz, {
          rot: [0, 0, Math.PI / 2],
          seg: 18,
          col: [0.22, 0.21, 0.2],
        });
      for (const s of [-1, 1])
        parts.cyl("steel", 0.16, 0.16, 0.2, x, 0.9, zz + s * 2.3, { rot: [Math.PI / 2, 0, 0], seg: 12, col: DARK });
      slab(parts, "paint", [x - 0.53, CRANE.bogie, zz - 0.53, x + 0.53, g0, zz + 0.53], white, 0.05);
      for (let y = CRANE.bogie + 3; y < g0; y += 4)
        slab(parts, "paint", [x - 0.55, y, zz - 0.55, x + 0.55, y + 0.1, zz + 0.55], white, 0.01);
    }
  const blocks = craneBlocks(),
    girders = blocks.filter(([bx0, by0]) => bx0 === gx0 && by0 === g0);
  for (const b of blocks) if (b[1] === 13 || b[1] === 19.6 || b[1] === g0 + 0.6) slab(parts, "paint", b, white, 0.03);
  for (const [, , bz0, , , bz1] of girders) {
    slab(parts, "paint", [gx0, g0, bz0 + 0.02, gx1, g1, bz1 - 0.02], white, 0.04);
    for (let x = gx0 + 1; x < gx1; x += 2)
      slab(parts, "paint", [x - 0.03, g0 + 0.05, bz0, x + 0.03, g1 - 0.05, bz1], white, 0.005);
  }
  slab(parts, "steel", blocks[blocks.length - 3], [0.5, 0.5, 0.5], 0.03);
  // The machinery house on the back reach, its deck, door and vents.
  const [deck, house] = blocks.filter(([bx0, by0]) => bx0 >= gx0 && by0 >= g1 && by0 < g1 + 1);
  slab(parts, "steel", deck, [0.45, 0.45, 0.45], 0.01);
  slab(parts, "cladding", [house[0], house[1], house[2], house[3] - 0.05, house[4] - 0.12, house[5]], (x, y) => {
    const j = 0.85 + 0.2 * noise(x * 0.4, y);
    return [0.3 * j, 0.42 * j, 0.62 * j];
  });
  slab(parts, "steel", [house[0], house[4] - 0.12, house[2], house[3], house[4], house[5]], [0.6, 0.6, 0.58], 0.02);
  slab(parts, "paint", [house[3] - 0.05, house[1], -0.5, house[3], house[1] + 2.1, 0.5], [0.4, 0.4, 0.42], 0.01);
  for (const zz of [-4, -2, 2, 4])
    slab(parts, "steel", [house[3] - 0.05, house[1] + 2.4, zz - 0.5, house[3], house[1] + 3.1, zz + 0.5], DARK, 0.01);
  // The A-frame, its stays and the boom, from the same struts the rules hold.
  parts.wear = () => 0.15;
  parts.paint = paintOf("white");
  for (const { a, b, z: sz, w } of craneStruts()) {
    parts.paint = a[1] < CRANE.girder[0] ? [0.12, 0.24, 0.42] : paintOf("white");
    beam(parts, "paint", [a[0], a[1], sz], [b[0], b[1], sz], w, w > 0.5 && a[1] >= CRANE.girder[0] ? banded : white);
  }
  parts.paint = paintOf("white");
  for (const b of blocks.filter(([, by0]) => by0 >= CRANE.apex[1] - 0.5 || (by0 > 36 && by0 < 37)))
    slab(parts, "paint", b, banded, 0.03);
  for (const zz of [-L + 0.6, L - 0.6])
    parts.cyl("steel", 0.1, 0.1, 0.25, CRANE.tip[0] + 0.4, 46.55, zz, { seg: 10, col: [2.2, 0.25, 0.2] });
  // The trolley's spreader parked up under it, yellow, and the driver's cab hung beside, glazed to the sea and below.
  const [, spreader, cab] = blocks.slice(-3);
  parts.paint = paintOf("yellow");
  slab(parts, "paint", spreader, undefined, 0.03);
  parts.paint = paintOf("white");
  slab(parts, "paint", [cab[0], cab[1] + 0.3, cab[2], cab[3], cab[4], cab[5]], white, 0.06);
  slab(
    parts,
    "steel",
    [cab[0] + 0.1, cab[1], cab[2] + 0.1, cab[3] - 0.1, cab[1] + 0.3, cab[5] - 0.1],
    [0.03, 0.04, 0.05],
    0.01,
  );
  slab(
    parts,
    "steel",
    [cab[3] - 0.03, cab[1] + 0.5, cab[2] + 0.15, cab[3], cab[4] - 0.4, cab[5] - 0.15],
    [0.03, 0.04, 0.05],
    0.005,
  );
}

/** A light mast to MAST: a concrete foot in hatching, a galvanised pole in two tapers, a head frame of six floodlights. */
function mast(parts: Parts, seed: number): void {
  const galv: Col = (x, y, z) => {
    const j = 0.85 + 0.2 * noise(y * 0.6 + seed, x * 3 + z * 3);
    return [j, j, j * 0.98];
  };
  hatch(parts, -0.9, -0.9, 0.9, 0.9, seed);
  parts.paint = [0.5, 0.52, 0.52];
  parts.wear = (_x, y) => 0.05 + 0.3 * sstep(1.2, 0, y);
  parts.box("ground", 0.8, 0.32, 0.8, 0, 0.16, 0, { r: 0.04, col: grime(0, 0.3) });
  parts.box("steel", 0.5, 0.03, 0.5, 0, 0.305, 0, { r: 0.005, col: galv });
  parts.cyl("paint", 0.13, 0.17, 7 - 0.32, 0, (7 + 0.32) / 2, 0, { seg: 10, col: galv });
  parts.cyl("paint", 0.09, 0.13, MAST.head - 7, 0, (MAST.head + 7) / 2, 0, { seg: 10, col: galv });
  parts.box("steel", 0.16, 0.42, 0.03, 0, 1.1, 0.15, { r: 0.008, col: [0.5, 0.5, 0.48] });
  const y = MAST.head + 0.1;
  for (const z of [-0.44, 0.44]) parts.box("paint", 2.2, 0.08, 0.08, 0, y, z, { r: 0.01, col: galv });
  for (const x of [-1.04, 1.04]) parts.box("paint", 0.08, 0.08, 0.96, x, y, 0, { r: 0.01, col: galv });
  parts.box("paint", 0.2, 0.2, 0.96, 0, y, 0, { r: 0.01, col: galv });
  for (const x of [-0.7, 0, 0.7])
    for (const s of [-1, 1]) {
      parts.box("steel", 0.42, 0.3, 0.2, x, y + 0.36, s * 0.3, {
        r: 0.03,
        rot: [s * 0.5, 0, 0],
        col: [0.22, 0.23, 0.24],
      });
      parts.box("steel", 0.36, 0.02, 0.24, x, y + 0.24, s * 0.36, {
        r: 0.004,
        rot: [s * 0.5, 0, 0],
        col: [2.4, 2.3, 2],
      });
    }
}

/** A counterbalance forklift: chassis and rounded counterweight, four solid tyres, the mast with its carriage and forks,
 *  an open guard over a seat and wheel. */
function forklift(parts: Parts, seed: number): void {
  const body: Col = (x, y, z) => {
    const j = 0.85 + 0.2 * noise(x * 2 + seed, y * 3 + z * 2),
      q = sstep(0.6, 0.1, y) * 0.5;
    return [j * (1 - q * 0.4), j * (1 - q * 0.5), j * (1 - q * 0.6)];
  };
  const tyre: RGB = [0.035, 0.035, 0.035],
    iron: RGB = [0.18, 0.18, 0.19];
  parts.wear = (_x, y) => 0.25 + 0.45 * sstep(0.7, 0.1, y);
  parts.box("paint", 1.9, 0.55, 1.1, -0.3, 0.55, 0, { r: 0.04, col: body });
  parts.box("paint", 0.55, 0.95, 1.18, -1.27, 0.6, 0, { r: 0.12, col: body });
  parts.box("paint", 1.0, 0.33, 1.0, -0.5, 1.0, 0, { r: 0.06, col: body });
  parts.box("paint", 0.35, 0.3, 0.9, 0.5, 1.0, 0, { r: 0.05, col: body });
  for (const [x, r] of [
    [0.4, 0.32],
    [-1.0, 0.26],
  ] as const)
    for (const s of [-1, 1]) {
      parts.cyl("steel", r, r, 0.22, x, r, s * 0.48, { rot: [Math.PI / 2, 0, 0], seg: 18, col: tyre });
      parts.cyl("steel", r * 0.5, r * 0.5, 0.23, x, r, s * 0.48, {
        rot: [Math.PI / 2, 0, 0],
        seg: 12,
        col: [0.55, 0.5, 0.42],
      });
    }
  for (const s of [-1, 1]) parts.box("steel", 0.14, 2.18, 0.1, 0.89, 1.2, s * 0.42, { r: 0.01, col: iron });
  for (const y of [0.55, 2.22]) parts.box("steel", 0.12, 0.1, 0.9, 0.89, y, 0, { r: 0.01, col: iron });
  parts.box("steel", 0.07, 0.75, 0.98, 1.04, 0.5, 0, { r: 0.01, col: iron });
  for (const s of [-1, 1]) {
    parts.box("steel", 1.07, 0.05, 0.12, 1.615, 0.03, s * 0.35, { r: 0.006, col: iron });
    parts.box("steel", 0.05, 0.6, 0.12, 1.05, 0.35, s * 0.35, { r: 0.006, col: iron });
  }
  for (const x of [-1.0, 0.67])
    for (const z of [-0.53, 0.53]) parts.box("paint", 0.08, 0.85, 0.08, x, 1.625, z, { r: 0.01, col: body });
  for (const z of [-0.53, 0.53]) parts.box("paint", 1.77, 0.08, 0.08, -0.165, 2.1, z, { r: 0.01, col: body });
  for (let x = -0.95; x < 0.7; x += 0.3) parts.box("paint", 0.05, 0.06, 1.1, x, 2.1, 0, { r: 0.008, col: body });
  parts.box("steel", 0.45, 0.1, 0.5, -0.5, 1.25, 0, { r: 0.04, col: tyre });
  parts.box("steel", 0.1, 0.5, 0.5, -0.72, 1.5, 0, { r: 0.04, rot: [0, 0, -0.15], col: tyre });
  parts.cyl("steel", 0.025, 0.025, 0.5, 0.27, 1.45, 0, { rot: [0, 0, 0.45], seg: 8, col: iron });
  const wheel = new THREE.TorusGeometry(0.15, 0.02, 6, 16);
  wheel.rotateY(Math.PI / 2);
  wheel.rotateZ(0.6);
  wheel.translate(0.2, 1.68, 0);
  parts.add("steel", wheel, tyre);
}

/** A 40 ft flatbed trailer to TRAILER: a plank deck in a painted frame on two I-beams, three axles of twin tyres under
 *  mudguards, lamps, and landing legs: bolted to the beams up to the deck, tied by a cross tube and the shaft between
 *  their gearboxes, braced back to the beams, wound by a crank on one side and standing on sand shoes. */
function trailer(parts: Parts, seed: number): void {
  const { deck, half, axles, leg } = TRAILER,
    l = rng(seed),
    tyre: RGB = [0.035, 0.035, 0.035],
    iron: RGB = [0.16, 0.16, 0.17];
  parts.wear = (_x, y) => 0.25 + 0.4 * sstep(0.9, 0.2, y);
  for (let k = 0; k < 5; k++) {
    const j = 0.7 + l() * 0.3;
    parts.box("wood", 2 * half - 0.1, 0.06, 0.46, 0, deck - 0.03, -0.96 + k * 0.48, {
      r: 0.006,
      col: [j, j * 0.94, j * 0.86],
    });
  }
  for (const s of [-1, 1]) parts.box("paint", 2 * half, 0.15, 0.08, 0, deck - 0.075, s * 1.21, { r: 0.01 });
  for (const x of [-half + 0.04, half - 0.04]) parts.box("paint", 0.08, 0.15, 2.5, x, deck - 0.075, 0, { r: 0.01 });
  for (let x = -half + 1; x < half; x += 1.2)
    parts.box("steel", 0.08, 0.09, 2.3, x, deck - 0.105, 0, { r: 0.005, col: iron });
  for (const s of [-1, 1]) {
    parts.box("steel", 2 * half, 0.4, 0.02, 0, 0.95, s * 0.45, { r: 0.003, col: iron });
    for (const y of [0.76, 1.14]) parts.box("steel", 2 * half, 0.02, 0.15, 0, y, s * 0.45, { r: 0.003, col: iron });
    parts.box("steel", axles[2] - axles[0] + 1.1, 0.07, 0.63, (axles[0] + axles[2]) / 2, 1.065, s * 0.925, {
      r: 0.02,
      col: tyre,
    });
    const top = deck - 0.06;
    parts.box("steel", 0.16, top - 0.45, 0.14, leg, (top + 0.45) / 2, s * 0.6, { r: 0.008, col: iron });
    parts.box("steel", 0.3, 0.34, 0.07, leg, 0.95, s * 0.495, { r: 0.005, col: iron });
    parts.box("steel", 0.11, 0.44, 0.1, leg, 0.25, s * 0.6, { r: 0.006, col: iron });
    parts.box("steel", 0.22, 0.03, 0.24, leg, 0.015, s * 0.6, { r: 0.008, col: iron });
    parts.cyl("steel", 0.025, 0.025, 0.12, leg, 0.06, s * 0.6, { rot: [Math.PI / 2, 0, 0], seg: 8, col: iron });
    beam(parts, "steel", [leg - 0.06, 0.6, s * 0.6], [leg - 0.4, 0.76, s * 0.5], 0.025, iron);
    parts.box("steel", 0.03, 0.06, 0.12, -half + 0.02, deck - 0.08, s * 1.0, { r: 0.005, col: [1.8, 0.15, 0.1] });
  }
  parts.box("steel", 0.06, 0.06, 1.06, leg, 0.55, 0, { r: 0.006, col: iron });
  parts.cyl("steel", 0.02, 0.02, 1.34, leg, 1.0, 0, { rot: [Math.PI / 2, 0, 0], seg: 8, col: iron });
  // The crank, stowed hanging from the gearbox on the right.
  parts.box("steel", 0.16, 0.18, 0.08, leg, 1.0, 0.71, { r: 0.01, col: iron });
  parts.cyl("steel", 0.015, 0.015, 0.1, leg, 1.0, 0.8, { rot: [Math.PI / 2, 0, 0], seg: 8, col: iron });
  parts.box("steel", 0.03, 0.3, 0.03, leg, 0.86, 0.86, { r: 0.006, col: iron });
  parts.cyl("steel", 0.02, 0.02, 0.12, leg, 0.72, 0.92, { rot: [Math.PI / 2, 0, 0], seg: 8, col: DARK });
  for (const x of axles) {
    parts.cyl("steel", 0.07, 0.07, 1.2, x, 0.5, 0, { rot: [Math.PI / 2, 0, 0], seg: 8, col: iron });
    for (const z of [-1.085, -0.785, 0.785, 1.085]) {
      parts.cyl("steel", 0.5, 0.5, 0.25, x, 0.5, z, { rot: [Math.PI / 2, 0, 0], seg: 20, col: tyre });
      parts.cyl("steel", 0.26, 0.26, 0.26, x, 0.5, z, { rot: [Math.PI / 2, 0, 0], seg: 12, col: [0.45, 0.43, 0.4] });
    }
  }
}

/** A cable reel on its flanges: timber flanges with cross battens, the drum wound with black cable. */
function reel(parts: Parts, seed: number): void {
  const l = rng(seed),
    k = 0.7 + l() * 0.3,
    wood: RGB = [k, k * 0.92, k * 0.82];
  parts.wear = () => 0.3;
  for (const s of [-1, 1]) {
    parts.cyl("wood", 0.65, 0.65, 0.07, 0, 0.65, s * 0.36, { rot: [Math.PI / 2, 0, 0], seg: 24, col: wood });
    for (const r of [0.3, -0.5])
      parts.box("wood", 1.1, 0.09, 0.02, 0, 0.65, s * 0.39, { r: 0.004, rot: [0, 0, r], col: wood });
    parts.cyl("steel", 0.09, 0.09, 0.02, 0, 0.65, s * 0.385, { rot: [Math.PI / 2, 0, 0], seg: 10, col: DARK });
  }
  parts.cyl("steel", 0.5, 0.5, 0.65, 0, 0.65, 0, {
    rot: [Math.PI / 2, 0, 0],
    seg: 20,
    col: (x, y) => {
      const j = 0.04 + 0.03 * noise(x * 20, y * 20 + seed);
      return [j, j, j];
    },
  });
}

/** A mooring bollard: a base plate bolted down, a black post with a flared head, its cap painted yellow. */
function bollard(parts: Parts): void {
  parts.wear = () => 0.5;
  parts.box("steel", 0.7, 0.08, 0.7, 0, 0.04, 0, { r: 0.02, col: [0.3, 0.29, 0.28] });
  parts.paint = [0.05, 0.05, 0.05];
  parts.cyl("paint", 0.17, 0.2, 0.38, 0, 0.27, 0, { seg: 16 });
  parts.cyl("paint", 0.24, 0.17, 0.08, 0, 0.5, 0, { seg: 16 });
  parts.paint = paintOf("yellow");
  parts.cyl("paint", 0.22, 0.24, 0.06, 0, 0.57, 0, { seg: 16 });
}

/** The dock's own ground: concrete over the pad and the quay, the quay's face down to the water, the wall of panels. */
function frame(parts: Parts): void {
  const [x0, x1, z0, z1] = YARD,
    [quay, north, south, west] = dockFrame(),
    rails = quayRails();
  const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0, 56, 44).rotateX(-Math.PI / 2);
  const p = g.attributes.position,
    uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) + (x0 + x1) / 2,
      z = p.getZ(i) + (z0 + z1) / 2;
    uv.setXY(i, x, z);
    p.setXYZ(i, x, 0, z);
  }
  // Oil and tyre marks darken the lanes; the quay's edge is paler, salt-washed.
  parts.add("floor", g, (x, _y, z) => {
    const j =
      0.84 +
      0.24 * noise(x * 0.15, z * 0.15) -
      0.12 * sstep(0.55, 0.8, noise(x * 0.05 + 9, z * 0.3)) +
      0.08 * sstep(x1 - 9, x1, x);
    return [j, j * 0.98, j * 0.95];
  });
  const face: Col = (_x, y, z) => {
    const j = 0.7 + 0.2 * noise(z * 0.4, y * 1.5),
      wet = sstep(-1.6, -2.6, y);
    return [j * (1 - 0.55 * wet), j * (1 - 0.45 * wet), j * (1 - 0.5 * wet)];
  };
  slab(parts, "ground", [quay[0], quay[1], quay[2], quay[3] - 0.3, -0.02, quay[5]], face, 0.02);
  // A timber rubbing strake on the quay's face, and a yellow kerb along its edge.
  slab(parts, "wood", [QUAY_X - 0.3, -1.2, z0, QUAY_X, -0.02, z1], [0.5, 0.45, 0.4], 0.02);
  parts.paint = paintOf("yellow");
  parts.wear = () => 0.6;
  // Broken round each bollard's base and at the gangways' treads.
  const gaps = [
    ...LAYOUT.filter(([k]) => k === "bollard").map(([, , z]): number[] => [z - 0.45, z + 0.45]),
    ...BOAT.gates.map(([g0, g1]) => [g0, g1]),
  ].sort((p, q) => p[0] - q[0]);
  let from: number = z0;
  for (const [a, b] of [...gaps, [z1, z1]]) {
    if (a > from) slab(parts, "paint", [QUAY_X - 0.5, 0, from, QUAY_X - 0.3, 0.1, a], undefined, 0.02);
    from = b;
  }
  for (const r of rails) rail(parts, r);
  parts.paint = [1, 1, 1];
  // The steps and the slipway: concrete, dark and green where the water reaches.
  for (const s of [...quaySteps(), ...slipway()]) slab(parts, "ground", s, face, 0.01);
  // Tyre fenders hung on chains down the berth's face, wet and weedy where the water reaches.
  for (const [fx0, fy0, fz0, fx1, fy1, fz1] of quayFenders()) {
    const x = (fx0 + fx1) / 2,
      y = (fy0 + fy1) / 2,
      z = (fz0 + fz1) / 2,
      tyre = new THREE.TorusGeometry(0.44, 0.11, 8, 18);
    tyre.rotateY(Math.PI / 2);
    tyre.translate(x, y, z);
    parts.add("steel", tyre, (_x, yy) => {
      const j = 0.05 + 0.03 * sstep(fy0 + 0.4, fy1, yy);
      return [j, j * 1.05 + 0.02 * sstep(fy0 + 0.25, fy0, yy), j];
    });
    for (const v of [-1, 1])
      beam(parts, "steel", [QUAY_X + 0.03, -0.04, z + v * 0.3], [x, y + 0.4, z + v * 0.12], 0.02, DARK);
  }
  const wallCol = grime(0, 1.6);
  for (const [a, , c2, d, , f] of [north, south, west] as Solid[]) {
    const alongX = d - a > f - c2,
      len = alongX ? d - a : f - c2,
      n = Math.round(len / 3);
    for (let k = 0; k < n; k++) {
      const u0 = (len * k) / n,
        u1 = (len * (k + 1)) / n,
        m = (u0 + u1) / 2;
      // Each panel a little off its neighbours, a post between every two, a coping along the top.
      const lean = (noise(k * 1.7, alongX ? c2 : a) - 0.5) * 0.03;
      if (alongX) {
        parts.box("ground", u1 - u0 - 0.04, WALL_H, WALL_T - 0.1, a + m, WALL_H / 2, (c2 + f) / 2 + lean, {
          r: 0.015,
          col: wallCol,
        });
        parts.box("ground", 0.3, WALL_H + 0.12, WALL_T, a + u0, (WALL_H + 0.12) / 2, (c2 + f) / 2, {
          r: 0.02,
          col: wallCol,
        });
      } else {
        parts.box("ground", WALL_T - 0.1, WALL_H, u1 - u0 - 0.04, (a + d) / 2 + lean, WALL_H / 2, c2 + m, {
          r: 0.015,
          col: wallCol,
        });
        parts.box("ground", WALL_T, WALL_H + 0.12, 0.3, (a + d) / 2, (WALL_H + 0.12) / 2, c2 + u0, {
          r: 0.02,
          col: wallCol,
        });
      }
    }
    slab(parts, "ground", [a - 0.04, WALL_H, c2 - 0.04, d + 0.04, WALL_H + 0.08, f + 0.04], wallCol, 0.02);
  }
}

/** The dock as the solids bullets meet, in plain grey: what is drawn when its surfaces cannot be baked, so that nothing a
 *  bullet meets is unseen and every hole lands on what is drawn. */
function createDockPlain(scene: THREE.Scene): void {
  const body = new Set(dockBodyOnly());
  drawPlain(
    scene,
    dockBoxes().filter((_, i) => !body.has(i)),
    "dock:plain",
  );
}

/** The code yard's solids shots meet drawn plain, when its textures did not bake: nothing a round meets goes unseen. */
function createCodeYardPlain(scene: THREE.Scene, ground: (x: number, z: number) => number): void {
  const { boxes, bodyOnly } = codeYardBoxes(ground),
    body = new Set(bodyOnly);
  drawPlain(
    scene,
    boxes.filter((_, i) => !body.has(i)),
    "codeYard:plain",
  );
}

function drawPlain(scene: THREE.Scene, boxes: Box[], name: string): void {
  const geos = boxes.map(({ min, max }) =>
    new THREE.BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]).translate(
      (min[0] + max[0]) / 2,
      (min[1] + max[1]) / 2,
      (min[2] + max[2]) / 2,
    ),
  );
  const mesh = new THREE.Mesh(
    mergeGeometries(geos),
    new THREE.MeshStandardMaterial({ color: 0x8a8d90, roughness: 0.9 }),
  );
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.name = name;
  // On the boxes themselves: bullet holes lie on it (range.ts).
  mesh.userData.fixed = true;
  scene.add(mesh);
}

/** Builds the code yard and the dock into `scene`, plain when there are no baked sets. */
export function createYards(
  scene: THREE.Scene,
  ground: (x: number, z: number) => number,
  sun: SunLight,
  sets: Record<string, SaltSet> | null,
  step: (name: string) => void = () => {},
): void {
  if (!sets) {
    createDockPlain(scene);
    createCodeYardPlain(scene, ground);
    return;
  }
  createCodeYard(scene, ground, sun, sets);
  step("yard");
  createDock(scene, sets, sun);
  step("dock");
}

/** Builds the dock into `scene` from the baked sets and says what it cost. */
function createDock(
  scene: THREE.Scene,
  sets: Record<string, SaltSet>,
  sun: SunLight,
): { triangles: number; ms: number } {
  const t0 = performance.now(),
    parts = dockParts();
  const triangles = addParts(scene, parts, sets, "dock", sun),
    ms = performance.now() - t0;
  console.info(`[holdfast] dock: ${triangles} triangles, ${parts.buckets.size} meshes, ${ms.toFixed(0)} ms`);
  return { triangles, ms };
}

/** The dock's drawn parts, before they are given materials. */
function dockParts(): Parts {
  const parts = new Parts(),
    level = () => DOCK_LEVEL;
  parts.at.makeTranslation(DOCK_AT[0], DOCK_LEVEL, DOCK_AT[1]);
  parts.where = [0, 0, 0];
  frame(parts);
  markings(parts);
  const own: Record<string, (i: number, z: number) => void> = {
    shed: () => warehouse(parts),
    tower: () => tower(parts),
    boat: () => boat(parts),
    crane: (_i, z) => crane(parts, z),
    mast: (i) => mast(parts, i),
    forklift: (i) => forklift(parts, i),
    trailer: (i) => trailer(parts, i),
    reel: (i) => reel(parts, i),
    bollard: () => bollard(parts),
  };
  LAYOUT.forEach((item, i) => {
    const [kind, x, z, turn = 0, lift = 0, colour] = item;
    if (!own[kind]) {
      placeItem(parts, item, i, level, DOCK_AT);
      return;
    }
    parts.at.makeRotationY(turn).setPosition(DOCK_AT[0] + x, DOCK_LEVEL + lift, DOCK_AT[1] + z);
    parts.paint = colour ? paintOf(colour) : kind === "trailer" ? paintOf(i % 2 ? "grey" : "blue") : [1, 1, 1];
    parts.seed = i;
    parts.piece = 0;
    parts.where = [x, lift, z];
    own[kind](i, z);
  });
  return parts;
}
