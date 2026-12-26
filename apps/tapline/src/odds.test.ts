import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as fitted from "./fitted.ts";
import * as odds from "./odds.ts";
import { isSold, LOOKS, type Market, multiplier, price, whyUnsold } from "./odds.ts";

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
    const got = price(market, starts / 5, wait, row);
    assert.equal(got.pays, pays, line);
    assert.ok(got.chance * got.pays < 100 / 1.015, `${line} pays more than its chance`);
    assert.equal(multiplier(market, starts / 5, wait, row), pays);
  }
});

/** A price in the middle of a row, that moves so many dollars on average and went nowhere. */
const market = (dollars: number): Market => {
  const now = 6_000_250_000_000;
  return { price: now, fast: dollars * 1e8, slow: dollars * 1e8, low: now, high: now, then: LOOKS.map(() => now) };
};

test("nothing is sold while the price races", () => {
  assert.ok(multiplier(market(40), 121, 9000, 12_002) > 0);
  assert.equal(multiplier(market(41), 121, 9000, 12_002), 0);
});

test("it says why nothing is sold just after an hour, and only then", () => {
  const at = (second: number) => whyUnsold(Math.floor(second / 5) + 1, second * 1000);
  assert.equal(at(3600 - 6), undefined);
  assert.match(at(3600 - 5)!, /Back in 25 s/);
  assert.match(at(3600 + 19)!, /Back in 1 s/);
  assert.equal(at(3600 + 20), undefined);
});

test("nothing is sold as US shares start and stop trading, on weekdays", () => {
  // Days 4 and 2 were a Monday and a Saturday.
  const sold = (day: number, minute: number) => isSold((day * 86_400 + minute * 60) / 5);
  for (const minute of [811, 812, 871, 872, 1199, 1259]) assert.deepEqual([sold(4, minute), sold(2, minute)], [false, true], `${minute}`);
  assert.ok(sold(4, 813) && sold(4, 1198));
});
