import assert from "node:assert/strict";
import { test } from "node:test";
import { places } from "./grid.ts";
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
