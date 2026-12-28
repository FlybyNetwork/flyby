import assert from "node:assert/strict";
import { test } from "node:test";
import { type Board, Chart, eased, firstOnSale, follow, ROWS, squaresOn } from "./chart.ts";
import { COLUMN, COLUMNS, leastOf, PAIRS } from "./market.ts";
import { countdown } from "./panel.ts";

test("a square keeps its size to the pixel while somebody plays", () => {
  for (const [all, tall, dots] of [[1440, 730, 1], [1280, 550, 2], [390, 480, 3], [844, 390, 2], [821, 640, 1.5]] as const) {
    const right = all < 640 ? 54 : 76;
    const one = squaresOn(all, tall, right, 28, dots);
    for (const size of [one.width, one.height, one.now]) assert.equal(size * dots, Math.round(size * dots), "whole pixels of the screen");
    const columns = (all - right - one.now) / one.width;
    assert.ok(columns >= (all < 640 ? 5 : COLUMNS) && columns < COLUMNS + 0.5, `${columns} columns fit`);
    assert.deepEqual(squaresOn(all, tall, right, 28, dots, one), one);
    assert.deepEqual(squaresOn(all, tall - 50, right, 28, dots, one), one, "a phone's address bar comes and goes");
    assert.notEqual(squaresOn(all, 2 * tall, right, 28, dots, one).height, one.height, "another window has its own size");
  }
});

test("the board rests until the price is far from its middle, and then goes there without a jerk", () => {
  for (const rate of [30, 60, 120]) {
    const view = { middle: 1000, centre: 1000, speed: 0 };
    /** The board shows $100 from top to bottom. */
    const run = (price: number, seconds: number) => Array.from({ length: Math.round(seconds * rate) }, () => (follow(view, price, 100, 1 / rate), view.middle));
    assert.deepEqual([...new Set([...run(1017, 2), ...run(983, 2)])], [1000], "squares hold still under a finger");
    const way = [1000, ...run(1030, 2.5)];
    const steps = way.slice(1).map((middle, i) => (middle - way[i]!) * rate);
    assert.ok(steps.every((speed) => speed >= 0 && speed < 30), `${rate} frames: it neither turns back nor races`);
    assert.ok(Math.abs(way.at(-1)! - 1030) < 0.6, `${rate} frames: it is there in time`);
  }
  const view = { middle: 1000, centre: 1000, speed: 0 };
  follow(view, 1200, 100, 1 / 60);
  assert.equal(view.middle, 1200, "far off the board it jumps");
  follow(view, 1210, 100, 5);
  assert.equal(view.middle, 1210, "and after a pause");
});

test("the tip of the line smooths ticks, is quick over a real move, and never goes where the price was not", () => {
  const walk = (from: number, price: number, ms: number) => {
    let tip = from;
    for (let t = 0; t < ms; t += 16) {
      const next = eased(tip, price, 10, 16);
      assert.ok(next >= tip && next <= price);
      tip = next;
    }
    return (tip - from) / (price - from);
  };
  assert.ok(walk(1000, 1000.2, 100) < 0.5, "a tick");
  assert.ok(walk(1000, 1010, 100) > 0.75, "a row");
  assert.ok(walk(1000, 1010, 600) > 0.97);
});

test("a column goes off sale as long before it starts as the market says", () => {
  assert.equal(firstOnSale(100_000, 0), 20, "the one that starts now");
  assert.equal(firstOnSale(103_999, 1000), 21);
  assert.equal(firstOnSale(104_001, 1000), 22);
  assert.equal(firstOnSale(100_001, 5000), 22, "five seconds: the whole next one is closed");
  assert.equal(firstOnSale(104_999, 6000), 23);
});

test("a square counts down to its start and then to its end", () => {
  assert.deepEqual([92_100, 99_999, 100_000, 104_100, 106_000].map((now) => countdown(20, now)), ["in 8 s", "in 1 s", "5 s left", "1 s left", "0 s left"]);
});

test("a tap goes by the odds that were seen or read out, so they fall by a tenth at most in all", (t) => {
  const were = Object.fromEntries(["getComputedStyle", "ResizeObserver", "matchMedia", "document", "devicePixelRatio"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => { for (const [name, was] of Object.entries(were)) was ? Object.defineProperty(globalThis, name, was) : Reflect.deleteProperty(globalThis, name); });
  for (const [name, value] of Object.entries({
    getComputedStyle: () => ({ getPropertyValue: () => "#101010" }), ResizeObserver: class { observe() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }),
    document: { fonts: { load: async () => {} } }, devicePixelRatio: 1,
  })) Object.defineProperty(globalThis, name, { value, configurable: true });
  const hears: Record<string, (e: object) => void> = {};
  const canvas = { clientWidth: 1200, clientHeight: 600, style: {}, getContext: () => ({}), addEventListener: (name: string, hear: (e: object) => void) => (hears[name] = hear) };
  const taps: number[][] = [];
  const chart = new Chart(canvas as unknown as HTMLCanvasElement, PAIRS.btc, (...tap) => taps.push(tap));
  const step = Number(PAIRS.btc.row) / 1e8;
  const column = 340_000_002;
  const board = (pays: number) => ({ column, row: 5992, pays: Array(COLUMNS * ROWS).fill(pays) }) as unknown as Board;
  /** What the canvas shows. */
  const draws = (pays: number) => Object.assign(chart, { board: board(pays) });
  Object.assign(chart, { now: (column * COLUMN - 3) * 1000, lead: 1000, view: { middle: 6000 * step, centre: 6000 * step, speed: 0 } });
  const press = (key: string) => hears.keydown!({ key, preventDefault() {} });

  draws(200);
  const { x, y } = chart.middleOf(column, 6001);
  hears.click!({ offsetX: x, offsetY: y });
  assert.deepEqual(taps, [[column, 6001, 200]], "with the mouse");

  taps.length = 0;
  press("ArrowUp");
  assert.match(chart.describe(board(200)), /pays 2.00 times/);
  draws(180);
  press("Enter");
  assert.equal(chart.moved(), false);
  assert.equal(taps.length, 1);
  assert.equal(leastOf(taps[0]![2]!), 180n, "with the keyboard");
  draws(179);
  press("Enter");
  assert.deepEqual([taps.length, chart.moved()], [1, true]);
  chart.describe(board(179));
  press("Enter");
  assert.deepEqual([taps.length, taps[1]![2]], [2, 179], "it was read out anew");
});
