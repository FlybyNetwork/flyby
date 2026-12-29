import assert from "node:assert/strict";
import { test } from "node:test";
import { file, type Result, resultOf, sums } from "./panel.ts";

const one = (column: number, row: number, stake = 1, paid = 0): Result => ({ column, row, height: 10, stake, paid });

test("the history has each square once, the newest first", () => {
  let list: Result[] = [];
  for (const next of [one(10, 1), one(12, 1), one(11, 4), one(12, 2)]) list = file(list, next)!;
  assert.deepEqual(list.map(({ column, row }) => [column, row]), [[12, 2], [12, 1], [11, 4], [10, 1]]);
  assert.equal(file(list, one(11, 4)), undefined, "read back from the session after it was seen live");
  for (let i = 0; i < 200; i++) list = file(list, one(20 + i, 0)) ?? list;
  assert.equal(list.length, 100);
  assert.equal(list[0]!.column, 219);
});

test("a result says what it brought, and the sums add up", () => {
  const list = [one(3, 0, 1, 4.31), one(2, 0, 5), one(1, 0, 0.1, 0.1)];
  assert.deepEqual(list.map(resultOf), ["+$4.31", "−$5.00", "returned"]);
  assert.equal(sums(list), "3 squares. Staked $6.10, got back $4.41.");
  assert.equal(sums([one(1, 0)]), "1 square. Staked $1.00, got back $0.00.");
});
