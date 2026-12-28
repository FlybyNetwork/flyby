// The hills east of the test yard, drawn: the ground the sim walks on, a stream in its bed, and the Italian town.
import * as THREE from "three/webgpu";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { Box } from "../sim/types.ts";
import type { Material } from "../sim/material.ts";
import * as fm from "../sim/fmath.ts";
import { TEST_HILLS, gridHeight, terrainHeight, terrainSlope, type Grid, type TerrainSpec } from "../sim/terrain.ts";
import { landFields, SEA_REACH } from "../world/land.ts";
import { streamWater, type GroundSample } from "../world/surface.ts";
import { mergeStatic } from "../world/merge.ts";

import { groundMaterial, type GroundMap } from "../render/ground.ts";
import { seaMaterial } from "../render/sea.ts";
import { SEA } from "../sim/island.ts";
import { isTree, type Thing } from "./scatter.ts";

/** Worn paths, as lines of points: from the west landing over the hilltop, and from the east landing into the town. */
export const PATHS: [number, number][][] = [
  [
    [110, 0],
    [106, -4],
    [101, -12],
    [95, -22],
    [84, -30],
    [70, -38],
  ],
  [
    [134, 0],
    [142, 1],
    [150, 3],
    [160, 4],
  ],
];

export const segment = (x: number, z: number, [ax, az]: [number, number], [bx, bz]: [number, number]) => {
  const dx = bx - ax,
    dz = bz - az,
    t = THREE.MathUtils.clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1);
  return fm.hypot(x - ax - t * dx, z - az - t * dz);
};

const S = THREE.MathUtils.smoothstep;

/** Packed earth on the test yard and its shooting lane, worn out into the grass around them. */
const outside = (x: number, z: number, x0: number, x1: number, z0: number, z1: number) =>
  Math.max(x0 - x, x - x1, z0 - z, z - z1);
const yardEarth = (x: number, z: number) =>
  1 - S(Math.min(outside(x, z, -40, 40, -40, 40), outside(x, z, -7, 7, -205, -40)), -14, 12);

/** Shore distance, hollowness and water flow at any point, from the island's drawn heights (the hills' included). */
type Land = (x: number, z: number) => [shore: number, hollow: number, flow: number];
const lands = new WeakMap<TerrainSpec, Land>();
/** The drawn ground's height at each node of the island grid, the hills' included. */
function drawnGrid(spec: TerrainSpec): Grid {
  const g = spec.grid!,
    h = new Float64Array(g.nx * g.nz);
  for (let j = 0; j < g.nz; j++)
    for (let i = 0; i < g.nx; i++) h[j * g.nx + i] = terrainHeight(spec, g.minX + i * g.cell, g.minZ + j * g.cell);
  return { ...g, h };
}
function landOf(spec: TerrainSpec): Land {
  const g = spec.grid;
  if (!g) return () => [SEA_REACH, 0, 0];
  if (!lands.has(spec)) {
    const f = landFields(drawnGrid(spec), SEA),
      read = (field: Float32Array, x: number, z: number) => gridHeight({ ...g, h: field }, x, z);
    lands.set(spec, (x, z) => [read(f.shore, x, z), read(f.hollow, x, z), read(f.flow, x, z)]);
  }
  return lands.get(spec)!;
}

/** The island beyond the hills, a vertex on each grid node, with a hole the hills fill exactly (their edges are on the
 *  grid and at the same height). Cells wholly deep under the sea are left out. Each cell is the two
 *  triangles the rules read (terrain.ts gridHeight), so the drawn ground is the ground stood on and shot at. */
export function beyondGeometry(spec: TerrainSpec): THREE.BufferGeometry {
  const g = spec.grid!,
    ground = (x: number, z: number) => terrainHeight(spec, x, z);
  const pos: number[] = [],
    kind: number[] = [],
    land: number[] = [],
    index: number[] = [];
  const at = landOf(spec);
  const vertex = (x: number, z: number) => {
    const [dx, dz] = terrainSlope(ground, x, z);
    pos.push(x, ground(x, z), z);
    kind.push(Math.hypot(dx, dz), 0, yardEarth(x, z), 0);
    land.push(...at(x, z));
    return pos.length / 3 - 1;
  };
  for (let j = 0; j < g.nz; j++) for (let i = 0; i < g.nx; i++) vertex(g.minX + i * g.cell, g.minZ + j * g.cell);
  for (let j = 0; j + 1 < g.nz; j++)
    for (let i = 0; i + 1 < g.nx; i++) {
      const x0 = g.minX + i * g.cell,
        z0 = g.minZ + j * g.cell,
        a = j * g.nx + i,
        b = a + 1,
        c = a + g.nx,
        d = c + 1;
      if (x0 >= spec.minX && x0 + g.cell <= spec.maxX && z0 >= spec.minZ && z0 + g.cell <= spec.maxZ) continue;
      if (Math.max(pos[a * 3 + 1], pos[b * 3 + 1], pos[c * 3 + 1], pos[d * 3 + 1]) < SEA - 10) continue;
      index.push(a, c, b, b, c, d);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("ground", new THREE.Float32BufferAttribute(kind, 4));
  geo.setAttribute("land", new THREE.Float32BufferAttribute(land, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

/** For each cell of the island grid, the lowest the drawn ground goes in it: no lower than its lowest vertex there, a
 *  node of `beyondGeometry` or a metre vertex of the hills' mesh; none in a cell `beyondGeometry` leaves out. */
export function groundLow(spec: TerrainSpec): Grid {
  const g = spec.grid!,
    ground = (x: number, z: number) => terrainHeight(spec, x, z),
    h = new Float64Array((g.nx - 1) * (g.nz - 1));
  const node = new Float64Array(g.nx * g.nz);
  for (let j = 0; j < g.nz; j++)
    for (let i = 0; i < g.nx; i++) node[j * g.nx + i] = ground(g.minX + i * g.cell, g.minZ + j * g.cell);
  for (let j = 0; j + 1 < g.nz; j++)
    for (let i = 0; i + 1 < g.nx; i++) {
      const x0 = g.minX + i * g.cell,
        z0 = g.minZ + j * g.cell,
        a = j * g.nx + i,
        k = j * (g.nx - 1) + i;
      const corners = [node[a], node[a + 1], node[a + g.nx], node[a + g.nx + 1]];
      if (x0 >= spec.minX && x0 + g.cell <= spec.maxX && z0 >= spec.minZ && z0 + g.cell <= spec.maxZ) {
        let m = Infinity;
        for (let z = z0; z <= z0 + g.cell; z++) for (let x = x0; x <= x0 + g.cell; x++) m = Math.min(m, ground(x, z));
        h[k] = m;
      } else h[k] = Math.max(...corners) < SEA - 10 ? -Infinity : Math.min(...corners);
    }
  return { ...g, nx: g.nx - 1, nz: g.nz - 1, h };
}

/** What the hills' mesh was painted from, a vertex a metre, kept for `groundSample`. */
let painted: { spec: TerrainSpec; kind: Float32Array; land: Float32Array } | null = null;

/** What the ground material is given at a point: inside the hills, the nearest vertex of the painted mesh (the stream
 *  bed, the paths, the leaves under each tree); beyond them, what the island's mesh is given. */
export function groundSample(spec: TerrainSpec, x: number, z: number): GroundSample {
  const y = terrainHeight(spec, x, z);
  if (painted?.spec === spec && x >= spec.minX && x <= spec.maxX && z >= spec.minZ && z <= spec.maxZ) {
    const i = Math.round(z - spec.minZ) * (spec.maxX - spec.minX + 1) + Math.round(x - spec.minX),
      k = painted.kind,
      l = painted.land;
    return {
      slope: k[i * 4],
      bed: k[i * 4 + 1],
      path: k[i * 4 + 2],
      litter: k[i * 4 + 3],
      shore: l[i * 3],
      hollow: l[i * 3 + 1],
      flow: l[i * 3 + 2],
      y,
    };
  }
  const [dx, dz] = terrainSlope((px, pz) => terrainHeight(spec, px, pz), x, z),
    [shore, hollow, flow] = landOf(spec)(x, z);
  return { slope: Math.hypot(dx, dz), bed: 0, path: yardEarth(x, z), litter: 0, shore, hollow, flow, y };
}

/** The ground as one mesh, a vertex a metre. Each vertex says what it is for the ground material: how steep, how far into
 *  the stream bed, on a path, under a tree; and, in `land`, how near the sea, how hollow and how wet. */
export function createHills(
  scene: THREE.Scene,
  spec: TerrainSpec,
  textures: Map<string, GroundMap>,
  scatter: Thing[] = [],
): void {
  const ground = (x: number, z: number) => terrainHeight(spec, x, z);
  const w = spec.maxX - spec.minX,
    d = spec.maxZ - spec.minZ;
  const geo = new THREE.PlaneGeometry(w, d, w, d);
  geo.rotateX(-Math.PI / 2);
  geo.translate((spec.minX + spec.maxX) / 2, 0, (spec.minZ + spec.maxZ) / 2);
  const pos = geo.getAttribute("position"),
    kind = new Float32Array(pos.count * 4),
    land = new Float32Array(pos.count * 3),
    at = landOf(spec);
  const trees = TOWN.filter(([name]) => name === "cypress");
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      z = pos.getZ(i);
    pos.setY(i, ground(x, z));
    const [dx, dz] = terrainSlope(ground, x, z);
    let bed = 0,
      path = 0,
      litter = 0;
    if (spec.stream) {
      const off = Math.abs(
        x - (spec.stream.x + spec.stream.wander * Math.sin((z / spec.stream.wavelength) * 2 * Math.PI)),
      );
      bed = 1 - THREE.MathUtils.smoothstep(off, spec.stream.width * 0.7, spec.stream.width * 1.5);
    }
    for (const line of PATHS)
      for (let k = 1; k < line.length; k++)
        path = Math.max(path, 1 - THREE.MathUtils.smoothstep(segment(x, z, line[k - 1], line[k]), 0.6, 1.9));
    path = Math.max(path, yardEarth(x, z));
    for (const [, tx, tz] of trees)
      litter = Math.max(litter, 1 - THREE.MathUtils.smoothstep(Math.hypot(x - tx, z - tz), 1.2, 4));
    kind.set([Math.hypot(dx, dz), bed, path, litter], i * 4);
    land.set(at(x, z), i * 3);
  }
  // Leaves under the trees and bare soil round the rocks: stamped on the metre grid near each (row z, column x).
  for (const t of scatter) {
    const rock = !isTree(t),
      reach = rock ? (t.kind === "outcrop" ? 2.1 : 0.85) * t.scale * 1.5 : 4.5;
    for (let iz = Math.ceil(t.z - reach - spec.minZ); iz <= t.z + reach - spec.minZ; iz++)
      for (let ix = Math.ceil(t.x - reach - spec.minX); ix <= t.x + reach - spec.minX; ix++) {
        if (ix < 0 || ix > w || iz < 0 || iz > d) continue;
        const k = (iz * (w + 1) + ix) * 4,
          near =
            1 - THREE.MathUtils.smoothstep(Math.hypot(spec.minX + ix - t.x, spec.minZ + iz - t.z), reach * 0.45, reach);
        kind[k + (rock ? 2 : 3)] = Math.max(kind[k + (rock ? 2 : 3)], near * (rock ? 0.75 : 1));
      }
  }
  geo.setAttribute("ground", new THREE.BufferAttribute(kind, 4));
  geo.setAttribute("land", new THREE.BufferAttribute(land, 3));
  painted = { spec, kind, land };
  geo.computeVertexNormals();
  const material = groundMaterial(textures);
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  scene.add(mesh);

  const beyond = new THREE.Mesh(beyondGeometry(spec), material);
  beyond.receiveShadow = true;
  scene.add(beyond);
  // After every other opaque draw: three sorts by mesh centre, which often puts the land first, and its costly ground
  // shader then runs under every pad, wall and container that hides it.
  mesh.renderOrder = beyond.renderOrder = 9;
  // The sea, a disc wide enough that its rim lies within a couple of degrees of the horizon from any height a player reaches.
  if (spec.grid)
    scene.add(
      new THREE.Mesh(
        new THREE.CircleGeometry(SEA_DISC, 96).rotateX(-Math.PI / 2).translate(80, SEA, 0),
        seaMaterial(drawnGrid(spec)),
      ),
    );

  if (spec.stream) {
    // The water: a ribbon along the bed, level across, a hand's depth under the banks.
    const s = spec.stream,
      n = Math.round(d / 2),
      verts: number[] = [],
      index: number[] = [];
    for (let i = 0; i <= n; i++) {
      const z = Math.min(spec.minZ + (i / n) * d, spec.maxZ),
        x = s.x + s.wander * Math.sin((z / s.wavelength) * 2 * Math.PI);
      const y = streamWater(spec, x, z)!;
      verts.push(x - s.width * 1.5, y, z, x + s.width * 1.5, y, z);
      if (i < n) index.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3);
    }
    const water = new THREE.BufferGeometry();
    water.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    water.setIndex(index);
    water.computeVertexNormals();
    scene.add(new THREE.Mesh(water, WATER));
  }
}

const SEA_DISC = 20000;
const WATER = new THREE.MeshStandardMaterial({
  color: 0x2f6f78,
  roughness: 0.08,
  metalness: 0.2,
  transparent: true,
  opacity: 0.78,
});

/** One piece of the town kit, stood somewhere: its name, where, and quarter turns about the vertical. */
type Placed = [piece: string, x: number, z: number, turns?: number, lift?: number];

/** The town on the east bank: a square with the bell tower, a street of houses, a gate, and the bridge over the stream. */
export const TOWN: Placed[] = [
  // The bridge springs from the two landings (height 3), whatever the stream bed under its middle is at.
  ["bridge", 122, 0, 0, 2.9 - terrainHeight(TEST_HILLS, 122, 0)],
  ["arch", 137, 0, 1],
  ["tower", 160, -8],
  ["house_c", 150, 16, 0],
  ["house_a", 164, 16, 0],
  ["house_b", 143, -10, 2],
  ["house_d", 151, -12, 2],
  ["house_a", 170, 2, 3],
  ["house_d", 170, -9, 3],
  ["house_b", 141, 13, 1],
  ["wall", 134.5, 3.4],
  ["wall", 134.5, -3.4],
  ["wall", 109.5, 3.4],
  ["wall", 109.5, -3.4],
  ["cypress", 146, 4],
  ["cypress", 157, 6],
  ["cypress", 165, -2],
  ["cypress", 136, 12],
  ["cypress", 136, -12],
  ["cypress", 104, 5],
  ["cypress", 104, -5],
  ["cypress", 176, 12],
  ["cypress", 158, 26],
  ["cypress", 148, 27],
];

/** Stands the kit's pieces on the ground and gives the sim the boxes a player collides with. */
export async function createTown(
  scene: THREE.Scene,
  boxes: Box[],
  ground: (x: number, z: number) => number,
  placed: Placed[] = TOWN,
  dress?: (name: string, colour: THREE.Color) => THREE.Material | null,
): Promise<void> {
  const [kit, solid] = await Promise.all([
    new GLTFLoader().loadAsync("/models/italian.glb"),
    fetch("/models/italian.json").then((r) => r.json() as Promise<Record<string, [number[], number[]][]>>),
  ]);
  // The kit comes in plain colours: each of its materials may be swapped for a surface of the game's own.
  const dressed = new Map<THREE.Material, THREE.Material>();
  if (dress)
    kit.scene.traverse((o) => {
      const mesh = o as THREE.Mesh,
        was = mesh.material as THREE.MeshStandardMaterial;
      if (!mesh.isMesh || Array.isArray(was)) return;
      if (!dressed.has(was)) dressed.set(was, dress(was.name, was.color) ?? was);
      mesh.material = dressed.get(was)!;
    });
  const stood: THREE.Object3D[] = [];
  for (const [name, x, z, turns = 0, lift = 0] of placed) {
    const piece = kit.scene.getObjectByName(name);
    // The cypresses are drawn as trees of the scatter, with its levels, impostors, capsules and boxes.
    if (!piece || name === "cypress") continue;
    const copy = piece.clone();
    copy.position.set(x, ground(x, z) + lift, z);
    copy.rotation.set(0, (turns * Math.PI) / 2, 0);
    copy.traverse((o) => {
      o.castShadow = true;
      o.receiveShadow = true;
    });
    scene.add(copy);
    stood.push(copy);
  }
  mergeStatic(scene, stood);
  boxes.push(...townBoxes(solid, ground, placed, (name) => !!kit.scene.getObjectByName(name)));
}

/** What each kit piece's boxes are made of, as its walls are drawn (a house's plaster, the bridge's stone). */
const TOWN_MADE: Record<string, Material> = {
  bridge: "stone",
  wall: "stone",
  arch: "plaster",
  tower: "stone",
  house_a: "plaster",
  house_b: "plaster",
  house_c: "plaster",
  house_d: "plaster",
};

/** The boxes a player collides with for the placed pieces, in placed order, each piece's in the kit's order; a piece
 *  the model lacks (`has`) is not stood, so it has none, and a cypress's are the scatter's, which draws it. */
function townBoxes(
  solid: Record<string, [number[], number[]][]>,
  ground: (x: number, z: number) => number,
  placed: Placed[] = TOWN,
  has: (name: string) => boolean = () => true,
): Box[] {
  const boxes: Box[] = [];
  for (const [name, x, z, turns = 0, lift = 0] of placed) {
    if (!has(name) || name === "cypress") continue;
    const y = ground(x, z) + lift;
    // The kit's boxes are x right, y forward, z up; the game's are x right, y up, z back. Then the quarter turns.
    const cos = Math.round(fm.cos((turns * Math.PI) / 2)),
      sin = Math.round(fm.sin((turns * Math.PI) / 2));
    const mat = TOWN_MADE[name];
    if (!mat && solid[name]?.length)
      throw new Error(`townBoxes: the kit's ${name} has boxes and TOWN_MADE names no material for them`);
    for (const [lo, hi] of solid[name] ?? []) {
      const corners = [
        [lo[0], -lo[1]],
        [hi[0], -hi[1]],
      ].map(([px, pz]) => [px * cos + pz * sin, -px * sin + pz * cos]);
      boxes.push({
        min: [x + Math.min(corners[0][0], corners[1][0]), y + lo[2], z + Math.min(corners[0][1], corners[1][1])],
        max: [x + Math.max(corners[0][0], corners[1][0]), y + hi[2], z + Math.max(corners[0][1], corners[1][1])],
        mat,
      });
    }
  }
  return boxes;
}
