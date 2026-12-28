import assert from "node:assert/strict";
import { test } from "node:test";
import { exact, typed } from "./money.ts";

test("what is typed is what is meant, to the last place, or refused", () => {
  assert.equal(typed("1"), 10_000_000n);
  assert.equal(typed(" 0.0000001 "), 1n);
  assert.equal(typed(".5"), 5_000_000n);
  assert.equal(typed("123456789.1234567"), 1_234_567_891_234_567n);
  for (const text of ["", ".", "0", "0.00000001", "1.00000009", "-1", "1e3", "1,5", "2000000000", "x"]) {
    assert.throws(() => typed(text), /Enter an amount|decimal places/, text);
  }
});

test("a rate reads as it was typed", () => {
  for (const text of ["0.0185", "0.005", "0.0000001", "1", "20.5"]) assert.equal(exact(typed(text)), text);
});
