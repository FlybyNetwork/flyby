import assert from "node:assert/strict";
import { test } from "node:test";
import { typed } from "./money.ts";

test("what is typed is what is meant, to the last place, or refused", () => {
  assert.equal(typed("1"), 10_000_000n);
  assert.equal(typed(" 0.0000001 "), 1n);
  assert.equal(typed(".5"), 5_000_000n);
  assert.equal(typed("123456789.1234567"), 1_234_567_891_234_567n);
  for (const text of ["", ".", "0", "0.00000001", "1.00000009", "-1", "1e3", "3,5 XLM", "2000000000", "x"]) {
    assert.throws(() => typed(text), /Enter an amount|decimal places/, text);
  }
});

test("a comma is a point, unless it may be part of a thousand", () => {
  assert.equal(typed("3,5"), 35_000_000n);
  assert.equal(typed("0,25"), 2_500_000n);
  for (const text of ["1,000", "1,500", "1,000.5", "1,000,000", "1.000,5"]) assert.throws(() => typed(text), /without a comma/, text);
});
