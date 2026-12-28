// The dock as a line drawing, seen from above and the south-east: made from the same layout as the game's own, with who is
// there on top. Metres from the middle of the dock: x east, s south, u up.
import { BOAT, craneBlocks, craneStruts, hullHalf, LAYOUT, placed, QUAY_X, SOLIDS, WALL_H, YARD, type Solid } from "../sim/dock.ts";

export type Spot = readonly [x: number, s: number, u: number];
/** Low and high corner. */
interface Block {
  a: Spot;
  b: Spot;
  kind: string;
}
const TURN = (33 * Math.PI) / 180,
  TILT = (40 * Math.PI) / 180;
const CT = Math.cos(TURN),
  ST = Math.sin(TURN),
  DOWN = Math.sin(TILT),
  UP = Math.cos(TILT);
/** On the drawing, in metres of it. */
export const flat = ([x, s, u]: Spot): [number, number] => [x * CT - s * ST, (x * ST + s * CT) * DOWN - u * UP];

const PLAIN = new Set(["container20", "container40", "container40hc", "container20open", "container20through", "crate", "dumpster", "barrier", "reel", "trailer", "forklift"]);

/** The pieces worth a line of their own, each as the box around it; the shed as its hull, the towers as their decks. */
function pieces(): Block[] {
  const of = (list: Solid[], kind: string): Block => ({
    a: [Math.min(...list.map((b) => b[0])), Math.min(...list.map((b) => b[2])), Math.max(0, Math.min(...list.map((b) => b[1])))],
    b: [Math.max(...list.map((b) => b[3])), Math.max(...list.map((b) => b[5])), Math.max(...list.map((b) => b[4]))],
    kind,
  });
  return LAYOUT.flatMap(([kind, x, z, turn = 0, lift = 0]) => {
    const solids = SOLIDS[kind].map((s) => placed(s, x, z, turn, lift));
    if (PLAIN.has(kind) || kind === "shed") return [of(solids, kind)];
    if (kind === "tower")
      return solids.filter((b) => (b[3] - b[0]) * (b[5] - b[2]) > 3 && b[4] - b[1] < 0.6).map((b) => of([b], kind));
    return [];
  });
}

/** Farthest first: of two that hide each other, the one that stands clear on the near side is drawn later. */
export function sorted(blocks: Block[]): Block[] {
  const view = blocks.map(({ a, b }) => {
    const all = [a[0], b[0]].flatMap((x) => [a[1], b[1]].flatMap((s) => [a[2], b[2]].map((u) => flat([x, s, u]))));
    return [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))];
  });
  const behind = (p: Block, q: Block) => [0, 1, 2].some((i) => p.b[i] <= q.a[i] + 0.02);
  const after = blocks.map(() => [] as number[]),
    waits = blocks.map(() => 0);
  for (let i = 0; i < blocks.length; i++)
    for (let j = i + 1; j < blocks.length; j++) {
      const [v, w] = [view[i], view[j]];
      if (v[0] >= w[2] || w[0] >= v[2] || v[1] >= w[3] || w[1] >= v[3]) continue;
      const first = behind(blocks[i], blocks[j]),
        second = behind(blocks[j], blocks[i]);
      if (first === second) continue;
      const [from, to] = first ? [i, j] : [j, i];
      after[from].push(to);
      waits[to]++;
    }
  const ready = waits.flatMap((n, i) => (n ? [] : [i])),
    out: Block[] = [];
  const done = new Set<number>();
  while (out.length < blocks.length) {
    // Two pieces that stand in each other wait for each other: the farther one goes on.
    const i = ready.shift() ?? blocks.findIndex((_, n) => !done.has(n));
    if (done.has(i)) continue;
    done.add(i);
    out.push(blocks[i]);
    for (const j of after[i]) if (!--waits[j]) ready.push(j);
  }
  return out;
}

/** What the drawing takes of a picture `w` by `h`: how many pixels a metre is, and where the dock's middle is. */
export interface Frame {
  k: number;
  x: number;
  y: number;
}
const EDGES: Spot[] = [
  [YARD[0], YARD[2], 0],
  [YARD[0], YARD[3], 0],
  [QUAY_X + 12, YARD[2], 0],
  [QUAY_X + 12, YARD[3], 0],
  [YARD[0], YARD[2], 8],
];
export function framed(w: number, h: number, pad = 12): Frame {
  const all = EDGES.map(flat),
    x0 = Math.min(...all.map((p) => p[0])),
    x1 = Math.max(...all.map((p) => p[0])),
    y0 = Math.min(...all.map((p) => p[1])),
    y1 = Math.max(...all.map((p) => p[1]));
  const k = Math.min((w - 2 * pad) / (x1 - x0), (h - 2 * pad) / (y1 - y0));
  return { k, x: w / 2 - (k * (x0 + x1)) / 2, y: h / 2 - (k * (y0 + y1)) / 2 };
}
export const onFrame = (f: Frame, spot: Spot): [number, number] => {
  const [x, y] = flat(spot);
  return [f.x + x * f.k, f.y + y * f.k];
};

const line = (alpha: number) => `rgba(200,208,220,${alpha})`;

/** Draws what stands still. */
export function drawDock(g: CanvasRenderingContext2D, f: Frame) {
  const path = (spots: Spot[], close = true) => {
    g.beginPath();
    spots.forEach((p, i) => (i ? g.lineTo(...onFrame(f, p)) : g.moveTo(...onFrame(f, p))));
    if (close) g.closePath();
  };
  g.lineJoin = "round";
  g.lineWidth = 1;
  const [x0, , z0, z1] = YARD;
  // The ground in squares of ten metres.
  g.strokeStyle = line(0.055);
  for (let x = Math.ceil(x0 / 10) * 10; x <= QUAY_X; x += 10) path([[x, z0, 0], [x, z1, 0]], false), g.stroke();
  for (let s = Math.ceil(z0 / 10) * 10; s <= z1; s += 10) path([[x0, s, 0], [QUAY_X, s, 0]], false), g.stroke();
  // The two walls at the back, and the edge of the rest.
  g.strokeStyle = line(0.2);
  path([[QUAY_X, z0, 0], [QUAY_X, z1, 0], [x0, z1, 0]], false);
  g.stroke();
  for (const wall of [[[x0, z1, 0], [x0, z0, 0]], [[x0, z0, 0], [QUAY_X, z0, 0]]] as Spot[][]) {
    const [a, b] = wall;
    path([a, b, [b[0], b[1], WALL_H], [a[0], a[1], WALL_H]]);
    g.fillStyle = "#0b0c0e";
    g.fill();
    g.stroke();
  }
  for (const { a, b, kind } of sorted(pieces())) {
    const big = kind.startsWith("container") || kind === "shed",
      edge = big ? 0.34 : 0.2;
    const faces: [string, Spot[]][] = [
      ["#0a0b0d", [[b[0], a[1], a[2]], [b[0], b[1], a[2]], b, [b[0], a[1], b[2]]]],
      ["#0d0e11", [[a[0], b[1], a[2]], [b[0], b[1], a[2]], b, [a[0], b[1], b[2]]]],
      [big ? "#15171b" : "#111316", [[a[0], a[1], b[2]], [b[0], a[1], b[2]], b, [a[0], b[1], b[2]]]],
    ];
    for (const [fill, spots] of faces) {
      path(spots);
      g.fillStyle = fill;
      g.fill();
      g.strokeStyle = line(edge);
      g.stroke();
    }
    // The ribs of a container's sides.
    if (!kind.startsWith("container") || f.k < 5) continue;
    g.strokeStyle = line(0.07);
    for (let x = a[0] + 0.6; x < b[0] - 0.3; x += 0.6) path([[x, b[1], a[2]], [x, b[1], b[2]]], false), g.stroke();
    for (let s = a[1] + 0.6; s < b[1] - 0.3; s += 0.6) path([[b[0], s, a[2]], [b[0], s, b[2]]], false), g.stroke();
  }
  // The boat along the quay, as its decks' outline at three heights.
  const boat = LAYOUT.find(([kind]) => kind === "boat")!;
  for (const [u, alpha] of [[-1, 0.12], [0.4, 0.16], [BOAT.deck + 1, 0.3]] as const) {
    const side = (sign: number) =>
      Array.from({ length: 49 }, (_, i) => BOAT.bow + ((BOAT.stern - BOAT.bow) * i) / 48).map(
        (z): Spot => [boat[1] + sign * hullHalf(z, u), boat[2] + z, u],
      );
    path([...side(1), ...side(-1).reverse()]);
    if (alpha === 0.3) {
      g.fillStyle = "#0d0e11";
      g.fill();
    }
    g.strokeStyle = line(alpha);
    g.stroke();
  }
  // Open lines, as the crane hides nothing of the ground.
  const [, cx, cz] = LAYOUT.find(([kind]) => kind === "crane")!;
  g.strokeStyle = line(0.26);
  for (const { a, b, z } of craneStruts()) {
    path([[cx + a[0], cz + z, a[1]], [cx + b[0], cz + z, b[1]]], false);
    g.stroke();
  }
  for (const [ax, ay, az, bx, by, bz] of craneBlocks()) {
    const [w, h, d] = [bx - ax, by - ay, bz - az];
    if (Math.max(w, h, d) < 3) continue;
    const mid: Spot = [cx + (ax + bx) / 2, cz + (az + bz) / 2, (ay + by) / 2];
    const i = w >= h && w >= d ? 0 : d >= h ? 1 : 2,
      half = [w, d, h][i] / 2;
    path([mid.map((v, n) => v - (n === i ? half : 0)), mid.map((v, n) => v + (n === i ? half : 0))] as unknown as Spot[], false);
    g.stroke();
  }
}
