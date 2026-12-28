// Writes contract/src/dock.rs: Holdfast's dock as the contract keeps it. Run by hand when the dock changes:
//   node apps/holdfast/scripts/dock.ts

import { writeFileSync } from "node:fs";
import { dockBodyOnly, dockBoxes, dockSolids } from "../page/src/sim/dock.ts";

/** Where players come in, in the dock's metres: x, z and the way they face, in degrees (0 is -z, 90 is -x). So many, and so spread
 * out, that eight enemies anywhere leave four out of sight and reach. */
const STARTS: [number, number, number][] = [
  [-61, -41, -120], [-61, -6.5, -30], [-61, 6, -90], [-44.5, 39, 0], [-35, -40, 135], [-1.5, -42, 180],
  [16, -43, 180], [42, -42, 135], [-12, 28.5, 180], [15.5, 41, -30], [45, 24.9, 150], [53.5, -30.5, 105],
  [57.5, 32, 75], [54, -2, 0], [-21.5, -0.5, -105], [33, 0, 105], [-55, 39, 45], [-3, 37, 105],
  [-31.5, 41.5, 90], [13.5, -10, 105], [-17.5, 21.5, 75], [-49, 17, -75], [34, 26.5, -150], [28.5, -23, -90],
  [-32.5, -31.5, 105], [-22.5, 41.5, -90], [20, -33.5, -165], [19, 24, 180], [39, -15.5, -15], [-48, -4, -105],
  [7, 40.5, 15], [6.5, -28, 165], [-13, -33, -165], [31, 11, 150], [53, 7, 180], [56.5, -21, 135],
  [-33, 27.5, -90], [-57, 29, 165], [-23, -35, -165], [-41, 29, -120], [-2.5, 21.5, 0],
];

/** Low x, y, z and high x, y, z in the contract's centimetres, and whether only bodies meet it. */
type Box = [number, number, number, number, number, number, boolean];

/** The corner that offsets count from, below every box, and how a box is packed: see `Solid` in arena.rs. */
const WEST = -6400, NORTH = -4480, CELL = 512, WIDE = 28, DEEP = 18, LONGEST = 4095;

// Inward to the whole centimetre, so that nobody is stopped by what is not there.
const up = (v: number) => Math.ceil(v * 100 - 1e-6), down = (v: number) => Math.floor(v * 100 + 1e-6);
type Solid = number[];
const solids: Solid[] = dockSolids();
const shared: boolean[] = dockBoxes().map((b: { shot?: boolean }) => !b.shot);
const details = solids.filter((_, i) => !shared[i]);

const meets = (b: Solid, from: number[], way: number[]) => {
  let [first, last] = [0, 1];
  for (const i of [0, 1, 2]) {
    const [low, high] = [b[i]!, b[i + 3]!].map((at) => (at - from[i]!) / (way[i]! || 1e-9)).sort((a, b) => a - b) as [number, number];
    [first, last] = [Math.max(first, low), Math.min(last, high)];
  }
  return first <= last;
};
/**
 * The game has finer shapes for shots where its box for bodies is a rough one, and thousands of them. The contract has
 * no room for those: here such a box stops shots if at least half of the level looks across it would be stopped.
 * That is cable reels, skips, forklifts and crates that stand askew, and not stairs or railings.
 */
function covers(b: Solid) {
  const near = details.filter((s) => [0, 1, 2].every((i) => s[i]! < b[i + 3]! + 0.01 && s[i + 3]! > b[i]! - 0.01));
  const [x, z, across] = [(b[0]! + b[3]!) / 2, (b[2]! + b[5]!) / 2, Math.hypot(b[3]! - b[0]!, b[5]! - b[2]!)];
  let [looks, stopped] = [0, 0];
  for (let turn = 0; turn < 16; turn++) {
    const [dx, dz] = [Math.cos((turn / 16) * Math.PI), Math.sin((turn / 16) * Math.PI)];
    for (let side = -0.5; side <= 0.5; side += 1 / 18) for (let up = 1 / 16; up < 1; up += 1 / 8) {
      const from = [x - (dx + dz * side) * across, b[1]! + up * (b[4]! - b[1]!), z + (dx * side - dz) * across];
      const way = [dx * 2 * across, 0, dz * 2 * across];
      if (!meets(b, from, way)) continue;
      looks++;
      if (near.some((s) => meets(s, from, way))) stopped++;
    }
  }
  return stopped >= looks / 2;
}
const only = new Set<number>(dockBodyOnly().filter((i: number) => !covers(solids[i]!)));
const all: Box[] = solids
  .map(([x0, y0, z0, x1, y1, z1], i): Box => [up(x0!), up(z0!), up(y0!), down(x1!), down(z1!), down(y1!), only.has(i)])
  .filter((_, i) => shared[i]);
if (all.some((b) => [0, 1, 2].some((i) => b[i]! >= b[i + 3]!))) throw new Error("A box has no inside left");

/** Makes one of boxes that are alike but for where they lie along x, or y, and touch. Never along z: each top is a floor. */
function merge(boxes: Box[]): Box[] {
  for (let before = Infinity; boxes.length < before;) {
    before = boxes.length;
    for (const axis of [0, 1]) {
      const rows = new Map<string, Box[]>();
      for (const b of boxes) {
        const alike = b.filter((_, i) => i % 3 !== axis || i === 6).join();
        rows.set(alike, [...(rows.get(alike) ?? []), b]);
      }
      boxes = [...rows.values()].flatMap((row) => {
        const out: Box[] = [];
        for (const b of row.sort((a, b) => (a[axis] as number) - (b[axis] as number))) {
          const last = out.at(-1);
          if (last && b[axis]! <= last[axis + 3]!) last[axis + 3] = Math.max(last[axis + 3] as number, b[axis + 3] as number);
          else out.push([...b]);
        }
        return out;
      });
    }
  }
  return boxes;
}

/** Cuts what is too long to pack. The pieces overlap by a centimetre: a shot along the cut would pass between two that only touch. */
function cut(box: Box): Box[] {
  for (const axis of [0, 1]) {
    if ((box[axis + 3] as number) - (box[axis] as number) <= LONGEST) continue;
    const [a, b]: Box[] = [[...box], [...box]];
    a![axis + 3] = (box[axis] as number) + LONGEST;
    b![axis] = (box[axis] as number) + LONGEST - 1;
    return [...cut(a!), ...cut(b!)];
  }
  return [box];
}

const column = (x: number) => Math.floor((x - WEST) / CELL), row = (y: number) => Math.floor((y - NORTH) / CELL);
const home = (b: Box) => row(b[1]) * WIDE + column(b[0]);
const merged = merge(all);
const boxes = merged.flatMap(cut).sort((a, b) => home(a) - home(b));

const same = (a: Box[], b: Box[]) => [a, b].map((l) => l.map(String).sort().join("\n")).every((l, _, both) => l === both[0]);
if (!same(merge(boxes), merged)) throw new Error("Cutting changed what is solid");

const level = (b: Box) => `${+b[6]} ${b[2]} ${b[5]}`;
const levels = [...new Set(boxes.map(level))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
const place = new Map(levels.map((l, i) => [l, i]));

const counts = Array.from({ length: WIDE * DEEP }, () => 0);
const others: number[][] = counts.map(() => []);
const packed = boxes.map((b, n) => {
  const [x, y, w, d, l] = [b[0] - WEST, b[1] - NORTH, b[3] - b[0], b[4] - b[1], place.get(level(b))!];
  if (x < 0 || y < 0 || column(b[3] - 1) >= WIDE || row(b[4] - 1) >= DEEP || l > 4095) throw new Error(`${b} is off the grid`);
  counts[home(b)]!++;
  for (let j = row(b[1]); j <= row(b[4] - 1); j++) for (let i = column(b[0]); i <= column(b[3] - 1); i++) {
    if (j * WIDE + i !== home(b)) others[j * WIDE + i]!.push(n);
  }
  return BigInt(x) | BigInt(y) << 14n | BigInt(w) << 28n | BigInt(d) << 40n | BigInt(l) << 52n;
});
/** Where each cell's part of a list begins, and where the last one ends. */
const ends = (lengths: number[]) => lengths.reduce((all, n) => [...all, all.at(-1)! + n], [0]);

const starts = STARTS.map(([x, z, turn]: [number, number, number]) =>
  `(${Math.round(x * 100)}, ${Math.round(z * 100)}, ${Math.round((turn / 360) * 65536) & 65535})`);

function list(name: string, about: string, type: string, values: (string | number | bigint)[], perLine: number) {
  const lines = [];
  for (let i = 0; i < values.length; i += perLine) lines.push(`    ${values.slice(i, i + perLine).join(", ")},`);
  return `\n/// ${about}\n#[rustfmt::skip]\npub static ${name}: [${type}; ${values.length}] = [\n${lines.join("\n")}\n];\n`;
}
const rust = `//! Generated from Holdfast's dock by scripts/dock.ts.

/// The corner of the first cell, how wide a cell is as a power of two, and how many there are along x and y.
pub const WEST: i32 = ${WEST};
pub const NORTH: i32 = ${NORTH};
pub const CELL: u32 = ${Math.log2(CELL)};
pub const WIDE: i32 = ${WIDE};
pub const DEEP: i32 = ${DEEP};
/// Boxes on this level and after are met by bodies, not by shots.
pub const BODY_ONLY: usize = ${levels.findIndex((l) => l.startsWith("1"))};
${list("BOXES", "Low x and y from the corner (14 bits each), width and depth (12 each) and level, cell by cell.", "u64", packed.map((p) => `0x${p.toString(16)}`), 6)}${
  list("LEVELS", "How high a box begins and ends.", "(i16, i16)", levels.map((l) => l.split(" ").slice(1)).map(([low, high]) => `(${low}, ${high})`), 8)}${
  list("HOME", "Where the boxes begin whose low corner is in each cell.", "u16", ends(counts), 20)}${
  list("OTHERS", "The boxes that reach into a cell from another.", "u16", others.flat(), 20)}${
  list("REACH", "Where those begin for each cell.", "u16", ends(others.map((o) => o.length)), 20)}${
  list("STARTS", "Where players come in, on the ground: x, y and yaw.", "(i16, i16, u16)", starts, 5)}`;
writeFileSync(new URL("../contract/src/dock.rs", import.meta.url), rust);
console.log(`${all.length} boxes, ${merged.length} once merged, ${boxes.length} with the long ones cut, on ${levels.length} levels; ${others.flat().length} reach into another cell`);
