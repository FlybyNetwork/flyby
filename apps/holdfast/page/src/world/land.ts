import { ISLAND_FILE, islandGrid } from "../sim/island.ts";
import type { Grid } from "../sim/terrain.ts";

/** What the ground is at each node of a height grid, read from its shape alone, for the ground material to dress. */
interface LandFields {
  /** Metres to the nearest node under the sea, up to `SEA_REACH`. */
  shore: Float32Array;
  /** How far the node sits below the mean of the ground 12 m round it, in metres: hollows positive, ridges negative. */
  hollow: Float32Array;
  /** log2 of the nodes whose rain runs through this one: 0 on a crest, high along gullies and valley floors. */
  flow: Float32Array;
}

export const SEA_REACH = 200;

export function landFields(g: Grid, sea: number): LandFields {
  const { nx, nz, cell, h } = g,
    n = nx * nz;
  const at = (i: number, j: number) => h[Math.min(nz - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];

  // Distance to the sea: a two-pass chamfer sweep, straight steps one cell and diagonal ones root two.
  const shore = new Float32Array(n).fill(SEA_REACH);
  for (let k = 0; k < n; k++) if (h[k] < sea) shore[k] = 0;
  const d = cell * Math.SQRT2,
    sweep = (k: number, i: number, j: number, steps: [number, number, number][]) => {
      for (const [di, dj, cost] of steps) {
        const a = i + di,
          b = j + dj;
        if (a >= 0 && a < nx && b >= 0 && b < nz) shore[k] = Math.min(shore[k], shore[b * nx + a] + cost);
      }
    };
  const back: [number, number, number][] = [
    [-1, 0, cell],
    [0, -1, cell],
    [-1, -1, d],
    [1, -1, d],
  ];
  const ahead: [number, number, number][] = [
    [1, 0, cell],
    [0, 1, cell],
    [1, 1, d],
    [-1, 1, d],
  ];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) sweep(j * nx + i, i, j, back);
  for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) sweep(j * nx + i, i, j, ahead);

  const hollow = new Float32Array(n),
    r = Math.max(1, Math.round(12 / cell));
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const ring =
        at(i - r, j) +
        at(i + r, j) +
        at(i, j - r) +
        at(i, j + r) +
        at(i - r, j - r) +
        at(i + r, j + r) +
        at(i - r, j + r) +
        at(i + r, j - r);
      hollow[j * nx + i] = ring / 8 - h[j * nx + i];
    }

  // Rain on every node above the sea runs to its lowest neighbour, highest nodes first, so each passes on all it gathered.
  const flow = new Float32Array(n).fill(1),
    order = Array.from({ length: n }, (_, k) => k).sort((a, b) => h[b] - h[a]);
  for (const k of order) {
    if (h[k] < sea) continue;
    const i = k % nx,
      j = (k - i) / nx;
    let low = -1,
      drop = 0;
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        const a = i + di,
          b = j + dj;
        if ((di || dj) && a >= 0 && a < nx && b >= 0 && b < nz) {
          const fall = (h[k] - h[b * nx + a]) / (di && dj ? Math.SQRT2 : 1);
          if (fall > drop) {
            drop = fall;
            low = b * nx + a;
          }
        }
      }
    if (low >= 0) flow[low] += flow[k];
  }
  for (let k = 0; k < n; k++) flow[k] = Math.log2(flow[k]);
  return { shore, hollow, flow };
}

/** Fetches the baked grid, refusing what is not the file (a missing one comes back as the page). */
export async function loadIsland(): Promise<Grid> {
  const res = await fetch(ISLAND_FILE),
    type = res.headers.get("content-type") ?? "nothing";
  if (!res.ok || type.startsWith("text/html"))
    throw new Error(`${ISLAND_FILE} is missing (the server sent ${res.status} ${type})`);
  return islandGrid(await res.arrayBuffer());
}
