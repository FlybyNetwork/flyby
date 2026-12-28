import assert from "node:assert/strict";
import { test } from "node:test";
import { firstOnSale, follow, ROWS, rowsFor } from "./chart.ts";
import { countdown } from "./panel.ts";

/** In rows of five dollars. */
const line = (...prices: number[]) => prices.map((price) => price / 5);
const board = (...rows: [number, number][]) => {
  const pays = Array<number>(ROWS).fill(0);
  for (const [row, times] of rows) pays[row - 100] = times;
  return { column: 1, row: 100, pays };
};

test("the chart shows as many rows as there is something to see in", () => {
  // The price is 542.5, in the middle of row 108.
  assert.equal(rowsFor(108.5, line(541, 543), undefined, []), 7, "a still market fills it with a few");
  assert.equal(rowsFor(108.5, line(541, 543), board([104, 900], [112, 900]), []), 9, "a fair square is in view");
  assert.equal(rowsFor(108.5, line(541, 543), board([101, 2400]), []), 7, "a far one need not be");
  assert.equal(rowsFor(108.5, line(541, 543), undefined, [{ row: 103 }]), 11, "but a bet is");
  assert.equal(rowsFor(108.5, line(512.5, 543), undefined, []), 12, "and so is the line");
  assert.equal(rowsFor(108.5, line(100, 543), undefined, []), ROWS, "up to all of them");
});

test("the board rests until the price is far from its middle, and then goes there without a jerk", () => {
  for (const rate of [30, 60, 120]) {
    const view = { middle: 1000, centre: 1000, speed: 0 };
    /** The board shows $100 from top to bottom. */
    const run = (price: number, seconds: number) => Array.from({ length: Math.round(seconds * rate) }, () => (follow(view, price, 100, 1 / rate), view.middle));
    assert.deepEqual([...new Set([...run(1017, 2), ...run(983, 2)])], [1000], "squares hold still under a finger");
    const way = [1000, ...run(1030, 1.5)];
    const steps = way.slice(1).map((middle, i) => (middle - way[i]!) * rate);
    assert.ok(steps.every((speed) => speed >= 0 && speed < 60), `${rate} frames: it neither turns back nor races`);
    assert.ok(Math.abs(way.at(-1)! - 1030) < 0.6, `${rate} frames: it is there in time`);
  }
  const view = { middle: 1000, centre: 1000, speed: 0 };
  follow(view, 1200, 100, 1 / 60);
  assert.equal(view.middle, 1200, "far off the board it jumps");
  follow(view, 1210, 100, 5);
  assert.equal(view.middle, 1210, "and after a pause");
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
