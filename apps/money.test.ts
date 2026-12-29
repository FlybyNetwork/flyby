import assert from "node:assert/strict";
import { test } from "node:test";
import { exact, plain, typed } from "./money.ts";

test("what is typed is what is meant, to the last place, or refused", () => {
  assert.equal(typed("1"), 10_000_000n);
  assert.equal(typed(" 0.0000001 "), 1n);
  assert.equal(typed(".5"), 5_000_000n);
  assert.equal(typed("123456789.1234567"), 1_234_567_891_234_567n);
  for (const text of ["", ".", "0", "0.00000001", "1.00000009", "-1", "1e3", "3,5 XLM", "2000000000", "x"]) {
    assert.throws(() => typed(text), /Enter an amount|decimal places/, text);
  }
});

test("a page can take no more places than it shows", () => {
  assert.equal(typed("4,99", 2), 49_900_000n);
  assert.equal(typed("5", 2), 50_000_000n);
  for (const text of ["1.2345678", "0.005", "0,005", "4.999"]) assert.throws(() => typed(text, 2), /two decimal places|without a comma/, text);
  assert.throws(() => typed("4.999", 2), /two decimal places/);
});

test("a comma is a point, unless it may be part of a thousand", () => {
  assert.equal(typed("3,5"), 35_000_000n);
  assert.equal(typed("0,25"), 2_500_000n);
  for (const text of ["1,000", "1,500", "1,000.5", "1,000,000", "1.000,5"]) assert.throws(() => typed(text), /without a comma/, text);
});

test("a rate reads as it was typed", () => {
  for (const text of ["0.0185", "0.005", "0.0000001", "1", "20.5"]) assert.equal(exact(typed(text)), text);
});

test("an amount that the page fills in is read back as the same", () => {
  for (const amount of [0n, 1n, 10n, 10_000_000n, 1_000_000_000n, 12_345_678_901_234n, 10_000_000_001n]) {
    if (amount) assert.equal(typed(plain(amount)), amount);
    assert.doesNotMatch(plain(amount), /,|\.$|\.\d*0$/);
  }
  assert.deepEqual([plain(0n), plain(1_000_000_000n), plain(15_000_000n)], ["0", "100", "1.5"]);
});
