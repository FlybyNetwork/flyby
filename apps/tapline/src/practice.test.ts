import assert from "node:assert/strict";
import { mock, test } from "node:test";

const { Book, UNIT } = await import("./feed.ts");
const NOW = 1_700_000_000_000;
let end: "won" | "lost" | "back" | undefined;
let tap: (column: number, row: number) => void;
mock.module("./feed.ts", {
  namedExports: {
    Book, UNIT,
    Prices: class { source = "finding"; readings = []; now = () => NOW; step() {} market() {} outcome = () => end; },
  },
});
mock.module("./chart.ts", {
  namedExports: {
    ROWS: 8, firstOnSale: () => 0, payAt: () => 340,
    Chart: class { constructor(_canvas: unknown, _pair: unknown, _heights: unknown, onTap: typeof tap) { tap = onTap; } draw() {} moved() {} describe() {} },
  },
});
mock.module("./sounds.ts", { namedExports: { startSounds: () => () => {} } });
const { Heights } = await import("./market.ts");
const { startPractice } = await import("./practice.ts");
const { COSTS, START, Trial } = await import("./trial.ts");

const kept = new Map<string, string>();
let page: Record<string, any>;
let frame: (at: number) => void;
let comeBack: () => void;
Object.assign(globalThis, {
  document: { getElementById: (id: string) => (page[id] ??= { textContent: "", dataset: {}, addEventListener() {} }) },
  IntersectionObserver: class { observe() {} },
  requestAnimationFrame: (next: typeof frame) => void (frame = next),
  addEventListener: (_name: string, listener: () => void) => void (comeBack = listener),
});
Object.defineProperty(globalThis, "sessionStorage", {
  configurable: true,
  value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) },
});
const load = () => {
  page = {};
  startPractice();
};
const points = () => Number(page.points.textContent);

test("a reload keeps the points and gives back what was on open squares, here and on the main board", () => {
  load();
  assert.deepEqual([points(), kept.size], [START, 0]);
  tap(1, 5);
  end = "lost";
  frame(0);
  end = undefined;
  tap(2, 5);
  tap(3, 5);
  assert.equal(points(), START - 3 * COSTS);
  load();
  assert.equal(points(), START - COSTS);
  end = "won";
  frame(0);
  assert.equal(points(), START - COSTS, "a square of the page before pays nothing");
  end = undefined;

  const board = new Trial(new Heights(1n));
  board.resume();
  assert.equal(board.points, START - COSTS);
  tap(4, 5);
  board.tap(9, 5, 340);
  board.points -= COSTS;
  board.keep();
  comeBack();
  assert.equal(points(), START - 2 * COSTS, "the other board played on");
  frame(0);
  assert.equal(page.again.hidden, true);
});

test("points that have run out stay so after a reload, until they start again", () => {
  kept.set([...kept.keys()][0]!, "0");
  load();
  assert.deepEqual([points(), page.again.hidden], [0, false]);
  page.again.onclick();
  load();
  assert.deepEqual([points(), page.again.hidden], [START, true]);
});
