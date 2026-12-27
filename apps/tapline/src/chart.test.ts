import assert from "node:assert/strict";
import { test } from "node:test";
import { ROWS, rowsFor } from "./chart.ts";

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
