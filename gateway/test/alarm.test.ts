import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { startAlarm } from "../src/alarm.ts";
import { postPrices } from "../src/prices.ts";

/** A session at rest whose prices are posted and watched as in main.ts, and the time in it. */
function resting(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_400 });
  const it = { hears: true, takes: true, isDoubted: false, posts: 0 };
  const source = { latest: () => (it.hears ? { price: 100, at: Date.now(), isDoubted: it.isDoubted } : undefined), stop: () => {} };
  let at: number | undefined;
  const join = async () => {
    it.posts++;
    if (it.takes) at = Date.now();
  };
  const said: string[] = [];
  const { noticed, taken, stop } = startAlarm(({ kind, why }) => said.push(`${kind}: ${why}`), assert.ifError);
  noticed("BTC/USD", source, "not posted", "posted again");
  taken("BTC/USD", source, async () => at);
  const pace = { blockMs: () => 1000, resting: () => true };
  t.after(postPrices({ execute: () => assert.fail("not at rest"), join } as never, new Uint8Array(32) as ContractAddress, source, pace, assert.ifError));
  t.after(stop);
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds * 10; i++) {
      t.mock.timers.tick(100);
      await Promise.resolve();
    }
  };
  return { it, said, pass };
}

test("an hour of rest raises no alarm", async (t) => {
  const { it, said, pass } = resting(t);
  await pass(3600);
  assert(it.posts >= 3600 && it.posts <= 3602, `${it.posts} posts`);
  assert.deepEqual(said, []);
});

test("a source that dies while the session rests is told of within eleven seconds, once, and so is its return", async (t) => {
  const { it, said, pass } = resting(t);
  await pass(600);
  it.hears = false;
  await pass(9);
  assert.deepEqual(said, []);
  await pass(2);
  assert.deepEqual(said, ["warning: BTC/USD is not posted"]);
  await pass(300);
  it.hears = true;
  await pass(2);
  assert.deepEqual(said, ["warning: BTC/USD is not posted", "note: BTC/USD is posted again"]);
});

test("a source that warns of its own price is told of like a silent one, and so is the end of it", async (t) => {
  const { it, said, pass } = resting(t);
  await pass(20);
  it.isDoubted = true;
  await pass(9);
  assert.deepEqual(said, []);
  await pass(2);
  assert.deepEqual(said, ["warning: BTC/USD is not posted"]);
  it.isDoubted = false;
  await pass(2);
  assert.deepEqual(said, ["warning: BTC/USD is not posted", "note: BTC/USD is posted again"]);
});

test("a contract that takes no more prices while the session rests is told of within two minutes", async (t) => {
  const { it, said, pass } = resting(t);
  await pass(600);
  it.takes = false;
  await pass(120);
  assert.deepEqual(said, ["warning: The contract for BTC/USD has taken no price for a minute"]);
  it.takes = true;
  await pass(61);
  assert.equal(said.at(-1), "note: The contract for BTC/USD takes prices again");
});
