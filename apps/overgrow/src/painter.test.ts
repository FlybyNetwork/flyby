import assert from "node:assert/strict";
import { test } from "node:test";
import { around, SIDE } from "./garden.ts";

let clock = 0;
let frame = (_: number) => {};
class Path {
  loops: [number, number][][] = [];
  moveTo(x: number, y: number) { this.loops.push([[x, y]]); }
  lineTo(x: number, y: number) { this.loops.at(-1)!.push([x, y]); }
  closePath() {}
  /** By how often a line to the right crosses the outline. */
  has(x: number, y: number) {
    let isIn = false;
    for (const loop of this.loops) {
      loop.forEach(([ax, ay], i) => {
        const [bx, by] = loop[(i + 1) % loop.length]!;
        if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) isIn = !isIn;
      });
    }
    return isIn;
  }
}
/** The outlines in the last frame, by their colour. */
let zones = new Map<string, Path>();
let line = "";
const pen = new Proxy({} as Record<string, unknown>, {
  set: (_, name, value) => (name === "strokeStyle" && (line = value), true),
  get: (_, name) => ({
    stroke: (path?: Path) => path && zones.set(line, path),
    createPattern: () => ({ setTransform() {} }),
    measureText: () => ({ width: 10 }),
  } as Record<string | symbol, unknown>)[name] ?? (() => {}),
});
Object.assign(globalThis, {
  matchMedia: () => ({ matches: false }),
  ResizeObserver: class { observe() {} },
  Path2D: Path,
  devicePixelRatio: 1,
  document: { createElement: () => ({ getContext: () => pen }) },
  requestAnimationFrame: (next: typeof frame) => (frame = next),
});
performance.now = () => clock;
const { HOT, Painter } = await import("./painter.ts");

const CELL = 5 * SIDE + 5;
/** Which cells are drawn as this player's at that time, and in what shape. */
function drawn(time: number) {
  clock = time;
  zones = new Map();
  frame(time);
  const zone = zones.get(HOT) ?? new Path();
  const cells = Array.from({ length: SIDE * SIDE }, (_, cell) => cell).filter((cell) => zone.has((cell % SIDE) + 0.501, Math.floor(cell / SIDE) + 0.502));
  return { cells, shape: JSON.stringify(zone.loops) };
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
  // Until it stands out in full.
  for (let time = 0; time < 1000; time += 100) frame(time);
  clock = 1000;
  return { painter, answered: painter.sow(0, CELL, around(CELL, 1)) };
}

test("a seed is drawn from the press on, and does not start over when the garden has it", () => {
  const { painter, answered } = start();
  assert.deepEqual(drawn(1100).cells, around(CELL, 1));
  const full = drawn(1300).shape;
  answered(true);
  // A board from just before it was planted.
  painter.show(garden(1));
  assert.equal(drawn(1310).shape, full);
  painter.show(planted(garden(1)));
  assert.equal(drawn(1311).shape, full);
  assert.equal(drawn(1900).shape, full);
});

test("a seed that was refused goes at once", () => {
  const { answered } = start();
  assert.deepEqual(drawn(1100).cells, around(CELL, 1));
  answered(false);
  assert.deepEqual(drawn(1101).cells, []);
});

test("the garden's word stands also while a seed has no answer", () => {
  const { painter } = start();
  painter.show(planted(garden(1)));
  // Somebody took it all back.
  clock = 1250;
  painter.show(garden(1));
  assert.equal(drawn(1900).cells.length, 0);
});

test("a seed that is never heard of does not stay", () => {
  const { painter } = start();
  clock = 2900;
  painter.show(garden(1));
  assert.deepEqual(drawn(2901).cells, around(CELL, 1));
  clock = 3100;
  painter.show(garden(1));
  assert.deepEqual(drawn(3101).cells, []);
});

test("a neighbour's growth on an older board does not end it", () => {
  const { painter, answered } = start();
  answered(true);
  const grown = garden(1);
  grown[around(CELL, 1)[0]!] = 1;
  clock = 1300;
  painter.show(grown);
  assert.deepEqual(drawn(1301).cells, around(CELL, 1));
});
