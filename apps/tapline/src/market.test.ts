import assert from "node:assert/strict";
import { test } from "node:test";
import { DOLLAR, exactly, inUnits, STAKES } from "./market.ts";

test("every stake is a whole number of units", () => {
  assert.deepEqual(STAKES.map(inUnits), [DOLLAR / 10n, DOLLAR, 5n * DOLLAR]);
});

test("a square says exactly what it pays, at every stake and multiplier", () => {
  for (const stake of STAKES)
    for (let pays = 105n; pays <= 2500n; pays++) {
      const won = (inUnits(stake) * pays) / 100n;
      assert.equal(inUnits(Number(exactly(Number(won) / Number(DOLLAR)))), won);
    }
  assert.equal(exactly(0.109), "0.109");
  assert.equal(exactly(1.1), "1.10");
});
