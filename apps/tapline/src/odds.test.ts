import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as fitted from "./fitted.ts";
import { PAIRS } from "./market.ts";
import * as odds from "./odds.ts";
import { BARE, isWild, LOOKS, type Market, multiplier, price } from "./odds.ts";

/** What the odds were fitted on, as `backtest/model.py` has it. */
const FITTED = { row: 500_000_000n, ...BARE, thin: 15n };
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
  assert.equal(ours.length, 23);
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
    const [starts, wait, row, height, more, thin, lean, near, likely, jumpy, most, wild, cut, pays] = n.slice(11) as [number, number, number, number, number, number, number, number, number, number, number, number, number, number];
    assert.ok(BigInt(height) >= PAIRS[pair].row, "write them anew: backtest/replay.ts");
    const ask = (likely: number) => multiplier({ price: now, fast, slow, low, high, then: n.slice(5, 11) }, starts / 5, wait, row, { row: BigInt(height), more: BigInt(more), thin: BigInt(thin), lean: BigInt(lean), near: BigInt(near), likely: BigInt(likely), jumpy: BigInt(jumpy), most: BigInt(most), wild: BigInt(wild), cut: BigInt(cut), apart: 0n });
    assert.equal(ask(likely), pays, n.join(" "));
    const plain = ask(0), less = plain < 200 ? Math.floor((plain * 93) / 100) : plain;
    assert.equal(ask(7), less >= 105 ? less : 0, n.join(" "));
  }
});

test("rows are as high as the contract makes them", () => {
  const cases = [[0, 10], [18, 10], [19, 20], [31, 20], [32, 30], [48, 30], [49, 50], [88, 50], [89, 100], [177, 100], [178, 200]];
  for (const [slow, wanted] of cases) assert.equal(odds.heightOf(slow!, 10), wanted, `${slow}`);
  assert.deepEqual([[38, 20], [39, 20], [18, 20], [17, 20]].map(([slow, had]) => odds.heightOf(slow!, 10, had)), [20, 30, 20, 10]);
  assert.deepEqual([odds.heightOf(0, 3000), odds.heightOf(5626, 3000, 3000), odds.heightOf(5700, 3000, 3000)], [3000, 3000, 5000]);
  assert.deepEqual([odds.heightOf(300, 150), odds.heightOf(60, 150)], [200, 200]);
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
  assert.ok(multiplier(rests, 121, 9000, 6_002, { ...FITTED, row: 1_000_000_000n }) > 0);
  for (const look of [0, 1]) assert.equal(multiplier({ ...rests, then: rests.then.map((p, i) => (i === look ? undefined : p)) }, 121, 9000, 6_002, { ...FITTED, row: 1_000_000_000n }), 0);
});

test("the board never closes, and pays less for far squares in the minutes in which prices often jump", () => {
  const rests = market(7);
  const pays = (day: number, minute: number, wait = 7000) => multiplier(rests, (day * 86_400 + minute * 60) / 5, wait, 6_003, { ...FITTED, row: 1_000_000_000n });
  // Days 4 and 2 were a Monday and a Saturday.
  const usual = pays(4, 765);
  for (const minute of [720, 750, 810, 870, 1199, 1259]) assert.ok(pays(4, minute) > 100 && pays(4, minute) < 0.9 * usual, `${minute}`);
  assert.ok(pays(4, 870) < 0.8 * pays(2, 870));
  assert.ok(multiplier(market(200), 121, 9000, 302, { ...FITTED, row: 20_000_000_000n }) > 0, "nor while it races");
});

test("squares pay less while the price is wild, by the market's own share", () => {
  const move = 25_000_000, now = 60_002_500_000 * 100;
  const market: Market = { price: now, fast: move * 50, slow: move * 50, low: now, high: now, then: LOOKS.map(() => now) };
  const pays = (wild: bigint, cut: bigint) => multiplier(market, 8_800, 12_000, 12_000, { ...FITTED, wild, cut });
  const slow = BigInt(Math.floor((market.slow * 1e6) / now)), whole = pays(1_000_000n, 15n);
  assert.ok(whole > 200);
  assert.equal(pays(slow + 1n, 15n), whole);
  assert.ok(Math.abs(pays(slow - 1n, 15n) - 0.85 * whole) <= 1);
  assert.deepEqual([isWild(market, slow + 1n), isWild(market, slow - 1n)], [false, true]);
});
