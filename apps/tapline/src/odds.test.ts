import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CURVE, LEAST, LEVELS, MOST, multiplier, REACH, TOUCH, WEIGHTS } from "./odds.ts";

const rust = readFileSync(new URL("../contract/src/odds.rs", import.meta.url), "utf8");
const numbers = (name: string) => {
  const body = rust.match(new RegExp(`const ${name}: [^=]*= ([^;]*);`))![1]!;
  return body.match(/\d+/g)!.map(BigInt);
};

test("the tables are the contract's", () => {
  assert.deepEqual(TOUCH, numbers("TOUCH"));
  assert.deepEqual(WEIGHTS, numbers("WEIGHTS"));
  assert.deepEqual(CURVE.flat(2), numbers("CURVE"));
  assert.deepEqual(LEVELS, numbers("LEVELS"));
  assert.deepEqual([LEAST, MOST, REACH].map(BigInt), ["LEAST", "MOST", "REACH"].flatMap(numbers));
});

/** Price, level, wait in ms, row, and what `odds::multiplier` returned. */
const PRICED = [
  [4007575888327, 1952051652, 3743, 8010, 300],
  [5502095420092, 1711612905, 28938, 11002, 484],
  [4766376891602, 390711803, 14500, 9531, 401],
  [4203584156890, 216955251, 1733, 8396, 0],
  [5454201759791, 1970751231, 22186, 10900, 550],
  [4179543944712, 462885268, 6215, 8360, 348],
  [5827651246354, 5411678752, 6252, 11660, 239],
  [4800000000000, 9900000000, 9000, 9601, 263],
  [4800200000000, 1200000000, 9000, 9600, 286],
] as const;

test("squares are priced as the contract prices them", () => {
  for (const [price, level, wait, row, pays] of PRICED) {
    assert.equal(multiplier({ price, level }, wait, row), pays);
  }
});
