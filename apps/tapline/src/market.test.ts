import assert from "node:assert/strict";
import { test } from "node:test";
import { cents, DOLLAR, inUnits, STAKES } from "./market.ts";

test("every stake is a whole number of units, and shown as it is", () => {
  assert.deepEqual(STAKES.map(inUnits), [DOLLAR / 10n, DOLLAR, 5n * DOLLAR]);
  assert.deepEqual(STAKES.map((stake) => cents(inUnits(stake))), STAKES);
});

test("a square promises no cent that it does not pay", () => {
  assert.equal(cents((inUnits(0.1) * 106n) / 100n), 0.1);
  assert.equal(cents((inUnits(0.1) * 119n) / 100n), 0.11);
  assert.equal(cents((inUnits(1) * 115n) / 100n), 1.15);
});
