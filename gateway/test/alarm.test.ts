import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { startAlarm } from "../src/alarm.ts";
import { postPrices } from "../src/prices.ts";
import { bothClocks } from "./clocks.ts";

/** A session at rest whose prices are posted and watched as in main.ts, and the time in it. */
function resting(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_400 });
  const set = bothClocks(t);
  const it = { hears: true, takes: true, isDoubted: false, posts: 0, answers: true, isStopped: false };
  const source = { latest: () => (it.hears ? { price: 100, at: Date.now(), isDoubted: it.isDoubted } : undefined), stop: () => {} };
  let at: number | undefined;
  const join = async () => {
    it.posts++;
    if (it.takes) at = Date.now();
  };
  const said: string[] = [];
  const { noticed, taken, noPrice, stop } = startAlarm(({ kind, why }) => said.push(`${kind}: ${why}`), (e) => { if (it.answers) assert.ifError(e); });
  noticed("BTC/USD", source, "not posted", "posted again");
  taken("BTC/USD", source, async () => { if (!it.answers) throw new Error("no answer"); return at; }, () => it.isStopped);
  const pace = { blockMs: () => 1000, resting: () => true };
  t.after(postPrices({ execute: () => assert.fail("not at rest"), join } as never, new Uint8Array(32) as ContractAddress, source, pace, assert.ifError));
  t.after(stop);
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds * 10; i++) {
      t.mock.timers.tick(100);
      await Promise.resolve();
    }
  };
  return { it, said, pass, set, noPrice };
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

test("a source that stays silent and a contract that goes on taking no price are told of each day", async (t) => {
  const { it, said } = resting(t);
  it.hears = false;
  for (let i = 0; i < 1470; i++) t.mock.timers.tick(60_000);
  assert.deepEqual(said, Array(2).fill("warning: BTC/USD is not posted"));
  [it.hears, it.takes] = [true, false];
  for (let i = 0; i < 1470; i++, await Promise.resolve()) t.mock.timers.tick(60_000);
  assert.deepEqual(said.filter((one) => one.includes("has taken no price")).length, 2);
});

test("a clock that is set right by an hour hides no silence, and is no silence itself", async (t) => {
  const { it, said, pass, set } = resting(t);
  set(3_600_000);
  await pass(60);
  set(-3_600_000);
  await pass(5);
  assert.deepEqual(said, []);
  set(3_600_000);
  await pass(5);
  it.hears = false;
  set(-3_600_000);
  await pass(12);
  assert.deepEqual(said, ["warning: BTC/USD is not posted"]);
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

test("what goes wrong is told of within a minute, once a day, and so is its end", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const said: string[] = [];
  let wrong: string | undefined;
  let who = "a";
  const { going, stop } = startAlarm(({ kind, why }) => said.push(`${kind}: ${why}`), assert.ifError);
  t.after(stop);
  going(() => wrong, "paid again", undefined, () => who);
  const minutes = (n: number) => { for (let i = 0; i < n; i++) t.mock.timers.tick(60_000); };
  minutes(5);
  assert.deepEqual(said, []);
  wrong = "nobody is paid";
  minutes(5);
  assert.deepEqual(said, ["warning: nobody is paid"]);
  minutes(1440);
  assert.deepEqual(said.splice(1), ["warning: nobody is paid"]);
  // Another number in it is none, but somebody else is, though the first one was never over.
  wrong = "nobody is paid 2";
  minutes(5);
  assert.deepEqual(said.splice(0), ["warning: nobody is paid"]);
  who = "a,b";
  minutes(5);
  assert.deepEqual(said.splice(0), ["warning: nobody is paid 2"]);
  wrong = undefined;
  minutes(5);
  assert.deepEqual(said, ["note: paid again"]);
});

test("what grows tenfold is told of again, and what shrinks and comes back after a day at the latest", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const said: string[] = [];
  let refused = 0;
  const { going, stop } = startAlarm(({ kind, why }) => said.push(`${kind}: ${why}`), assert.ifError);
  t.after(stop);
  going(() => (refused ? `${refused} refused` : undefined), "none refused", () => refused);
  for (refused of [0, 3, 9, 10, 11, 9, 99, 1000, 5, 1200, 0, 0, 2]) t.mock.timers.tick(60_000);
  assert.deepEqual(said, ["warning: 3 refused", "warning: 10 refused", "warning: 1000 refused", "note: none refused", "warning: 2 refused"]);
  for (refused of [12, 1, 90]) t.mock.timers.tick(60_000);
  for (let i = 0; i < 1440; i++) t.mock.timers.tick(60_000);
  assert.deepEqual(said.slice(5), ["warning: 12 refused", "warning: 90 refused"]);
});

test("a look that fails is an error like any other, and the next one is made", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const [said, errors]: [string[], unknown[]] = [[], []];
  const { going, stop } = startAlarm(({ why }) => said.push(why), (e) => errors.push(e));
  t.after(stop);
  let looks = 0;
  going(() => {
    if (++looks === 1) throw new Error("disk I/O error");
    return "nobody is paid";
  }, "paid again");
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(60_000);
    await Promise.resolve();
  }
  assert.deepEqual([errors.map(String), said], [["Error: disk I/O error"], ["nobody is paid"]]);
});

test("a contract without a price from the last minute is named, whoever is to blame, until it has one again", async (t) => {
  const { it, pass, noPrice } = resting(t);
  await pass(600);
  assert.deepEqual(noPrice(), []);
  for (const trouble of ["hears", "takes"] as const) {
    it[trouble] = false;
    await pass(130);
    assert.deepEqual(noPrice(), ["BTC/USD"], trouble);
    it[trouble] = true;
    await pass(70);
    assert.deepEqual(noPrice(), [], trouble);
  }
  // One look that failed is no news.
  // One that the operator stopped is missed by nobody.
  Object.assign(it, { hears: false, isStopped: true });
  await pass(300);
  assert.deepEqual(noPrice(), []);
  Object.assign(it, { hears: true, isStopped: false });
  await pass(120);
  assert.deepEqual(noPrice(), []);
  it.answers = false;
  await pass(60);
  assert.deepEqual(noPrice(), []);
  await pass(60);
  assert.deepEqual(noPrice(), ["BTC/USD"]);
  it.answers = true;
  await pass(60);
  assert.deepEqual(noPrice(), []);
});
