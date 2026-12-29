import assert from "node:assert/strict";
import { test } from "node:test";
import { shares } from "../src/held.ts";

const sum = (given: Map<string, bigint>) => [...given.values()].reduce((a, b) => a + b, 0n);

test("everybody gets what a contract holds for them, and what it has for nobody stays its own", () => {
  assert.deepEqual([...shares(100n, new Map([["alice", 60n], ["bob", 30n]]))], [["alice", 60n], ["bob", 30n]]);
  assert.equal(shares(100n, new Map()).size, 0);
});

test("a contract that says more than it has takes that from its own users only, each in the same part", () => {
  assert.deepEqual([...shares(100n, new Map([["alice", 150n], ["bob", 50n]]))], [["alice", 75n], ["bob", 25n]]);
  assert.deepEqual([...shares(0n, new Map([["alice", 5n]]))], [["alice", 0n]]);
  // One unit too much costs nobody more than a unit.
  assert.deepEqual([...shares(99n, new Map([["alice", 50n], ["bob", 50n]]))], [["alice", 49n], ["bob", 49n]]);
});

test("whatever a contract says, no more counts than it has, and no owner gets more than was said", () => {
  let seed = 7;
  const roll = (n: number) => BigInt((seed = (seed * 48271) % 2147483647) % n);
  for (let i = 0; i < 2000; i++) {
    const holds = new Map(Array.from({ length: Number(roll(20)) }, (_, at) => [String(at), roll(1000) ** (roll(12) + 1n)]));
    const has = roll(1000) ** (roll(12) + 1n);
    const given = shares(has, holds);
    assert.ok(sum(given) <= has && sum(given) >= (sum(holds) < has ? sum(holds) : has - BigInt(holds.size)));
    for (const [owner, amount] of given) assert.ok(amount >= 0n && amount <= holds.get(owner)!);
  }
});
