import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as fitted from "./fitted.ts";
import { PAIRS } from "./market.ts";
import * as odds from "./odds.ts";
import { isSold, LOOKS, type Market, multiplier, price, whyUnsold } from "./odds.ts";

/** What the odds were fitted on, as `backtest/model.py` has it. */
const FITTED = { row: 500_000_000n, more: 0n };
const read = (path: string) => readFileSync(new URL(`../contract/${path}`, import.meta.url), "utf8");
/** The numbers in each constant of a file of the contract. */
const constants = (path: string) =>
  Object.fromEntries([...read(path).matchAll(/const (\w+): [^=]*= ([^;]*);/g)].map(([, name, body]) => [name, body!.replaceAll("_", "").match(/-?\d+/g)?.map(BigInt)]));

test("the numbers are the contract's", () => {
  const theirs = constants("src/fitted.rs");
  assert.equal(Object.keys(theirs).length, Object.keys(fitted).length);
  for (const [name, value] of Object.entries(fitted)) assert.deepEqual([value].flat(4).map(BigInt), theirs[name], name);
  const rules = constants("src/odds.rs");
  const ours = Object.entries(odds).filter(([name]) => name in rules);
  assert.equal(ours.length, 19);
  for (const [name, value] of ours) assert.deepEqual([value].flat(2).map((n) => BigInt(n as number)), rules[name], name);
});

test("squares are priced as the contract prices them", () => {
  const squares = read("tests/squares.txt").trim().split("\n");
  assert.ok(squares.length >= 100);
  for (const line of squares) {
    const n = line.split(" ").map(Number);
    const [now, fast, slow, low, high] = n as [number, number, number, number, number];
    const [starts, wait, row, pays] = n.slice(11) as [number, number, number, number];
    const market = { price: now, fast, slow, low, high, then: n.slice(5, 11) };
    const got = price(market, starts / 5, wait, row, FITTED);
    assert.equal(got.pays, pays, line);
    assert.ok(got.chance * got.pays < 100 / 1.015, `${line} pays more than its chance`);
    assert.equal(multiplier(market, starts / 5, wait, row, FITTED), pays);
  }
});

for (const pair of ["btc", "xlm"] as const) test(`squares of the ${pair} market, with a row and a margin of its own, are priced as the contract prices them`, () => {
  const squares = read(`tests/${pair}.txt`).trim().split("\n").map((line) => line.split(" ").map(Number));
  assert.ok(squares.length >= 100);
  for (const n of squares) {
    const [now, fast, slow, low, high] = n as [number, number, number, number, number];
    const [starts, wait, row, height, more, pays] = n.slice(11) as [number, number, number, number, number, number];
    assert.equal(BigInt(height), PAIRS[pair].row, "write them anew: backtest/replay.ts");
    const got = multiplier({ price: now, fast, slow, low, high, then: n.slice(5, 11) }, starts / 5, wait, row, { row: BigInt(height), more: BigInt(more) });
    assert.equal(got, pays, n.join(" "));
  }
});

/** A price in the middle of a row, that moves so many dollars on average and went nowhere. */
const market = (dollars: number): Market => {
  const now = 6_000_500_000_000;
  return { price: now, fast: dollars * 1e8, slow: dollars * 1e8, low: now, high: now, then: LOOKS.map(() => now) };
};

test("squares are priced as the contract prices them where some of the past is not known", () => {
  const squares = read("tests/unknown.txt").trim().split("\n").map((line) => line.split(" "));
  assert.ok(squares.length >= 90);
  for (const n of squares) {
    const [now, fast, slow, low, high] = n.map(Number) as [number, number, number, number, number];
    const [starts, wait, row, pays] = n.slice(11).map(Number) as [number, number, number, number];
    const then = n.slice(5, 11).map((p) => (p === "-" ? undefined : Number(p)));
    assert.equal(multiplier({ price: now, fast, slow, low, high, then }, starts / 5, wait, row, FITTED), pays, n.join(" "));
  }
});

test("no square pays more than its chance for a past that is not known", () => {
  for (const dollars of [0.5, 1, 2, 3, 6, 12, 20]) for (const known of [2, 3, 5]) for (const part of [0, 0.25, 0.5, 0.75, 1]) {
    const calm = market(dollars);
    const least = calm.slow + calm.price / Number(fitted.FLOOR);
    const then = calm.then.map((p, i) => (i < 2 ? p : Math.round(calm.price - least * Number(odds.UNKNOWN[i - 2]!) * part)));
    const some = then.map((p, i) => (i < known ? p : undefined));
    for (const wait of [2500, 9000, 16_000, 36_000]) for (const row of [-3, -1, 0, 1, 2, 5]) {
      const { chance } = price({ ...calm, then }, odds.ORDINARY, wait, 6_000 + row);
      const { pays } = price({ ...calm, then: some }, odds.ORDINARY, wait, 6_000 + row);
      assert.ok(chance * pays < 100, `$${dollars}, ${known} known, ${part} of the most, ${wait} ms, row ${row}: ${chance * pays}`);
    }
  }
});

test("nothing is sold right after a gap, when others may know which way the price went", () => {
  const rests = market(3);
  assert.ok(multiplier(rests, 121, 9000, 6_002) > 0);
  for (const look of [0, 1]) assert.equal(multiplier({ ...rests, then: rests.then.map((p, i) => (i === look ? undefined : p)) }, 121, 9000, 6_002), 0);
});

test("nothing is sold while the price races", () => {
  assert.ok(multiplier(market(80), 121, 9000, 6_002) > 0);
  assert.equal(multiplier(market(81), 121, 9000, 6_002), 0);
});

test("it says why nothing is sold just after an hour, and only then", () => {
  const at = (second: number) => whyUnsold(Math.floor(second / 5) + 1, second * 1000);
  assert.equal(at(3600 - 6), undefined);
  assert.match(at(3600 - 5)!, /Back in 25 s/);
  assert.match(at(3600 + 19)!, /Back in 1 s/);
  assert.equal(at(3600 + 20), undefined);
  // Where sales end later than a column ahead, the first column to ask for is a later one.
  const early = (second: number) => whyUnsold(Math.floor((second + 6) / 5) + 1, second * 1000);
  assert.equal(early(3600 - 12), undefined);
  assert.match(early(3600 - 11)!, /Back in 31 s/);
  assert.match(early(3600 + 19)!, /Back in 1 s/);
  assert.equal(early(3600 + 20), undefined);
});

test("nothing is sold as US shares start and stop trading, on weekdays", () => {
  // Days 4 and 2 were a Monday and a Saturday.
  const sold = (day: number, minute: number) => isSold((day * 86_400 + minute * 60) / 5);
  for (const minute of [811, 812, 871, 872, 1199, 1259]) assert.deepEqual([sold(4, minute), sold(2, minute)], [false, true], `${minute}`);
  assert.ok(sold(4, 813) && sold(4, 1198));
});
