import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CHANCES, CLOSED, FAIR, FASTEST, LEAST, LEVELS, MARKED, MOST, multiplier, PERCENTS, REACH, TOUCH, WAITS, WEIGHTS } from "./odds.ts";

const rust = readFileSync(new URL("../contract/src/odds.rs", import.meta.url), "utf8");
const numbers = (name: string) => {
  const body = rust.match(new RegExp(`const ${name}: [^=]*= ([^;]*);`))![1]!;
  return body.replaceAll("_", "").match(/\d+/g)!.map(BigInt);
};

test("the tables are the contract's", () => {
  assert.deepEqual(TOUCH, numbers("TOUCH"));
  assert.deepEqual(WEIGHTS, numbers("WEIGHTS"));
  assert.deepEqual(CHANCES.flat(2), numbers("CHANCES"));
  assert.deepEqual([PERCENTS, WAITS, LEVELS], ["PERCENTS", "WAITS", "LEVELS"].map(numbers));
  assert.deepEqual([FAIR, LEAST, MOST, REACH, FASTEST, CLOSED].map(BigInt), ["FAIR", "LEAST", "MOST", "REACH", "FASTEST", "CLOSED"].flatMap(numbers));
  assert.deepEqual([...MARKED], numbers("MARKED"));
});

/** Price, level, the range of five seconds, column, wait in ms, row, and what `odds::multiplier` returned. */
const PRICED = [
  [5194112110882, 128750838, 5193988913663, 5194855085671, 121, 27215, 10389, 530],
  [5580371856689, 137578663, 5579819899419, 5580515341735, 121, 8821, 11159, 528],
  [5532658100128, 245778106, 5532585112263, 5532852887393, 121, 10902, 11059, 0],
  [5215749561786, 1253564806, 5214239397819, 5215750580663, 121, 35924, 10430, 471],
  [5061172485351, 504903333, 5058901067940, 5063623960284, 132, 37363, 10124, 446],
  [4494775772094, 827889048, 4490019447567, 4499239037795, 180, 26273, 8994, 387],
  [4562723696231, 1196764174, 4557441435342, 4564219351605, 121, 26230, 9133, 670],
  [5580371856689, 81578663, 5580219899419, 5580515341735, 121, 31821, 11160, 129],
  [5580371856689, 31578663, 5580319899419, 5580415341735, 121, 31821, 11161, 482],
  [5580371856689, 0, 5580371856689, 5580371856689, 121, 8821, 11160, 0],
  [5194112110882, 128750838, 5193988913663, 5194855085671, 360, 27215, 10389, 0],
] as const;

test("squares are priced as the contract prices them", () => {
  for (const [price, level, low, high, column, wait, row, pays] of PRICED) {
    assert.equal(multiplier({ price, level, low, high }, column, wait, row), pays);
  }
});

test("nothing is sold while the price races", () => {
  const price = 5e12;
  const at = (level: number) => multiplier({ price, level, low: price, high: price }, 121, 9000, 10_002);
  assert.ok(at(40e8) > 0);
  assert.equal(at(41e8), 0);
});
