import assert from "node:assert/strict";
import { test } from "node:test";
import { around, SIDE } from "./garden.ts";

let clock = 0;
let frame = (_: number) => {};
/** The plants of one color in the last frame, and how large each is. */
let bodies = new Map<string, Map<string, number>>();
let fill = "", path: [number, number, number][] = [];
const pen = new Proxy({} as Record<string, unknown>, {
  set: (_, name, value) => (name === "fillStyle" && (fill = value), true),
  get: (_, name) => ({
    beginPath: () => (path = []),
    arc: (x: number, y: number, r: number) => path.push([x, y, r]),
    fill: () => {
      const seen = bodies.get(fill) ?? new Map<string, number>();
      for (const [x, y, r] of path) seen.set(`${Math.floor(x / 10)},${Math.floor(y / 10)}`, r);
      bodies.set(fill, seen);
    },
  } as Record<string | symbol, unknown>)[name] ?? (() => {}),
});
Object.assign(globalThis, {
  matchMedia: () => ({ matches: false }),
  ResizeObserver: class { observe() {} },
  requestAnimationFrame: (next: typeof frame) => (frame = next),
});
performance.now = () => clock;
const { Painter, PLANTS } = await import("./painter.ts");

const CELL = 5 * SIDE + 5;
/** What is drawn of a seat at that time. */
function drawn(time: number, seat: number) {
  clock = time;
  bodies = new Map();
  frame(time);
  return bodies.get(PLANTS[seat]![0]) ?? new Map<string, number>();
}
const garden = (seat: number) => new Uint8Array(SIDE * SIDE).fill(seat + 1);
function planted(cells: Uint8Array) {
  const next = cells.slice();
  for (const near of around(CELL, 1)) next[near] = 1;
  return next;
}
function start() {
  clock = 0;
  const painter = new Painter({ width: 10 * SIDE, getContext: () => pen } as unknown as HTMLCanvasElement);
  painter.mine = 0;
  painter.show(garden(1));
  clock = 1000;
  return { painter, answered: painter.sow(0, CELL, around(CELL, 1)) };
}

test("a seed is drawn from the press on, and does not start over when the garden has it", () => {
  const { painter, answered } = start();
  assert.equal(drawn(1100, 0).size, 9);
  const full = [...drawn(1300, 0).values()];
  answered(true);
  // A board from just before it was planted.
  painter.show(garden(1));
  assert.deepEqual([...drawn(1310, 0).values()], full);
  painter.show(planted(garden(1)));
  assert.deepEqual([...drawn(1311, 0).values()], full);
  assert.deepEqual([...drawn(1900, 0).values()], full);
});

test("a seed that was refused goes at once", () => {
  const { answered } = start();
  assert.equal(drawn(1100, 0).size, 9);
  answered(false);
  assert.equal(drawn(1101, 0).size, 0);
});

test("the garden's word stands also while a seed has no answer", () => {
  const { painter } = start();
  painter.show(planted(garden(1)));
  // Somebody took it all back.
  clock = 1250;
  painter.show(garden(1));
  assert.equal([...drawn(1900, 0).values()].length, 0);
});

test("a seed that is never heard of does not stay", () => {
  const { painter } = start();
  clock = 2900;
  painter.show(garden(1));
  assert.equal(drawn(2901, 0).size, 9);
  clock = 3100;
  painter.show(garden(1));
  assert.equal(drawn(3101, 0).size, 0);
});

test("a neighbour's growth on an older board does not end it", () => {
  const { painter, answered } = start();
  answered(true);
  const grown = garden(1);
  grown[around(CELL, 1)[0]!] = 1;
  clock = 1300;
  painter.show(grown);
  assert.equal(drawn(1301, 0).size, 9);
});
