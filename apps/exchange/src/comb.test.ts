import assert from "node:assert/strict";
import { test } from "node:test";
import { CELL, perRow, rowOf, slabs } from "./comb.ts";

const rowsOf = (cells: { row: number }[]) => [...new Set(cells.map((c) => c.row))];

test("the scale takes in what is far, and goes back only with room to spare", () => {
  assert.equal(perRow(20, 22), 1);
  assert.equal(perRow(23, 22), 1.5);
  assert.equal(perRow(21, 22, 1.5), 1.5, "it fits by a hair, and the next price would send it back");
  assert.equal(perRow(15, 22, 1.5), 1);
  assert.equal(perRow(1e9, 22), 1000);
});

test("the two sides of the book never share a row", () => {
  for (const ticks of [1, 1.5, 2, 5]) {
    for (let bid = 100; bid < 130; bid++) assert(rowOf(bid, true, ticks) < rowOf(bid + 1, false, ticks));
  }
});

test("an offer has a cell for each 100 XLM that it is, or a part of it", () => {
  const [one, part] = slabs([{ price: 101, lots: 3 * CELL }, { price: 110, lots: CELL / 10 }], [], false, 1, 10, 15 * CELL);
  assert.deepEqual([one!.cells.length, part!.cells.length], [3, 1]);
});

test("large offers go on away from the price, in as many rows each", () => {
  const asks = slabs([{ price: 101, lots: 15 * CELL }, { price: 106, lots: 12 * CELL }], [], false, 1, 10, 15 * CELL);
  assert.deepEqual(asks.map((s) => [s.cells.length, rowsOf(s.cells)]), [[15, [101, 102]], [12, [106, 107]]]);
  const bids = slabs([{ price: 99, lots: 15 * CELL }], [], true, 1, 10, 15 * CELL);
  assert.deepEqual(rowsOf(bids[0]!.cells), [99, 98]);
});

test("the largest offer of both sides sets the rows, so that the sides compare", () => {
  const rows = (most: number) => rowsOf(slabs([{ price: 101, lots: 9 * CELL }], [], false, 1, 10, most)[0]!.cells).length;
  assert.deepEqual([rows(9 * CELL), rows(11 * CELL)], [1, 2]);
});

test("a large offer goes around a small one, and no cell is drawn twice", () => {
  const all = slabs([{ price: 101, lots: 12 * CELL }, { price: 102, lots: CELL }], [], false, 1, 10, 15 * CELL);
  assert.deepEqual(all.map((s) => s.cells.length), [12, 1]);
  const cells = all.flatMap((s) => s.cells.map((c) => `${c.row}:${c.col}`));
  assert.equal(new Set(cells).size, cells.length);
});

test("an own offer counts once, whether the book has it yet or not", () => {
  const own = { buy: true, price: 99, lots: 2 * CELL };
  const [before] = slabs([], [{ ...own, isNew: true }], true, 1, 10, 15 * CELL);
  const [after] = slabs([{ price: 99, lots: 2 * CELL }], [{ ...own, isNew: false }], true, 1, 10, 15 * CELL);
  for (const slab of [before!, after!]) assert.deepEqual([slab.lots, slab.mine, slab.cells.length], [2 * CELL, 2 * CELL, 2]);
  assert.deepEqual(slabs([], [{ ...own, isNew: true }], false, 1, 10, 15 * CELL), []);
});
