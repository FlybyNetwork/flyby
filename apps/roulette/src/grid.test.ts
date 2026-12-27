import assert from "node:assert/strict";
import { test } from "node:test";
import { nextTo, places } from "./grid.ts";
import { SPOTS } from "./table.ts";

test("no two spots lie on each other, on a wide page or on a phone", () => {
  for (const [way, rows, columns] of [["wide", 5, 14], ["tall", 14, 5]] as const) {
    const taken = new Set<string>();
    for (let spot = 0; spot < SPOTS; spot++) {
      const [row, column, toRow, toColumn] = places(spot)[way].split(" / ").map(Number) as [number, number, number, number];
      for (let r = row; r < toRow; r++) {
        for (let c = column; c < toColumn; c++) {
          assert.ok(r <= rows && c <= columns && !taken.has(`${r}/${c}`), `${way} ${spot}`);
          taken.add(`${r}/${c}`);
        }
      }
    }
    assert.equal(taken.size, rows * columns - 4, way);
  }
});

test("arrow keys go to the spot that lies there, and stay at the edge", () => {
  const walk = (from: number, keys: string, way: "wide" | "tall") =>
    [...keys].reduce((spot, key) => nextTo(spot, { u: "ArrowUp", d: "ArrowDown", l: "ArrowLeft", r: "ArrowRight" }[key]!, way), from);
  assert.deepEqual(["r", "u", "d", "l"].map((key) => walk(5, key, "wide")), [8, 6, 4, 2]);
  assert.deepEqual(["r", "u", "d", "l"].map((key) => walk(5, key, "tall")), [6, 2, 8, 4]);
  // From the lowest row over the dozen to the half, and from red to its neighbours.
  assert.deepEqual([walk(1, "d", "wide"), walk(1, "dd", "wide"), walk(37, "r", "wide"), walk(37, "l", "wide")], [43, 41, 38, 40]);
  assert.deepEqual([walk(36, "r", "wide"), walk(36, "rr", "wide"), walk(3, "l", "wide"), walk(0, "u", "wide")], [48, 48, 0, 0]);
  assert.equal(walk(0, "d", "tall"), 2);
});

test("every spot can be reached from red by arrow keys alone", () => {
  for (const way of ["wide", "tall"] as const) {
    const seen = new Set([37]);
    for (const spot of seen) for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) seen.add(nextTo(spot, key, way));
    assert.equal(seen.size, SPOTS, way);
  }
});
