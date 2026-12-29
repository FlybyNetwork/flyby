import assert from "node:assert/strict";
import { test } from "node:test";
import type { Mark } from "./chart.ts";
import { type decodeTap, undone } from "./taps.ts";

const open = (column: number, opened: number, state: Mark["state"] = "open"): [string, Mark] => [
  `${column}/1`,
  { column, row: 1, stake: 5, payout: 9, state, opened },
];
const taps = (...columns: number[]) =>
  columns.map((column) => ({ name: "TapEvent", fields: { column: BigInt(column), row: 1n } }) as ReturnType<typeof decodeTap>);

test("a tap the session lost is undone, and no other", () => {
  const marks = new Map([
    open(100, 1000), // known
    open(101, 1000), // lost
    open(102, 9500), // too new to be in the history
    open(103, 1000, "won"),
    open(60, 1000), // further back than the history goes
  ]);
  assert.deepEqual(undone(marks, taps(100), 10_000), [["101/1"], []]);
});

test("an only tap that was lost is undone", () => {
  assert.deepEqual(undone(new Map([open(100, 1000)]), [], 10_000), [["100/1"], []]);
});

test("a tap from before what the session still has is not called undone", () => {
  const marks = new Map([open(99, 1000), open(100, 1000, "hit"), open(101, 1000), open(102, 1000)]);
  assert.deepEqual(undone(marks, taps(102), 10_000, 101), [["101/1"], ["99/1", "100/1"]]);
});
