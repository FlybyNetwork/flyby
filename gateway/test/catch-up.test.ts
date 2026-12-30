import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { catchUp } from "../src/catch-up.ts";
import { postPrices } from "../src/prices.ts";
import { bothClocks } from "./clocks.ts";

/** A session whose engine makes blocks like the real one, whose time never goes back, and whose feed refuses a price that lands too late.
 * Gives the time of the last price it took, by its blocks and by the source. */
async function session(t: TestContext, ahead = 0) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  const set = bothClocks(t);
  let last = Date.now() + ahead, isAway = false;
  const block = () => (last = Math.max(last, Date.now()));
  const taken = { at: 0, heard: 0 }, errors: unknown[] = [];
  const execute = async ({ invocation }: { invocation: { calldata: Uint8Array } }) => {
    const until = Number(FlybyFeed.v0_1.push.decodeArgs(invocation.calldata).until / 1_000_000n);
    // What was heard counts by the time that goes on evenly.
    if (block() <= until) Object.assign(taken, { at: last, heard: performance.now() - 260 });
  };
  t.after(postPrices({ execute } as never, new Uint8Array(32) as ContractAddress, { latest: () => ({ price: 1, at: Date.now() - 260 }), stop: () => {} }, { blockMs: () => 10 }, assert.ifError));
  const catching = await catchUp(async () => {
    if (isAway) throw new Error("away");
    return last;
  }, (e) => errors.push(e));
  t.after(catching.stop);
  const pass = async (ms: number, each = () => {}) => {
    for (let i = 0; i < ms; i += 10) {
      t.mock.timers.tick(10);
      for (let k = 0; k < 6; k++) await Promise.resolve();
      each();
    }
  };
  return { set, catching, taken, block, errors, pass, away: (is: boolean) => void (isAway = is) };
}

test("nobody calls while the time of blocks stands still, and after it the feed has a price from just now", async (t) => {
  const { set, catching, taken, block, pass } = await session(t);
  await pass(1000);
  assert.equal(catching.ms(), 0);
  for (const by of [110, 300, 600, 2900, 60_000]) {
    set(-by);
    assert.equal(catching.ms() > by - 120, true, "at once, before it looks again");
    let waited = 0;
    await pass(by + 1000, () => {
      if (catching.ms()) return void waited++;
      // What an app would sell on: it's as new as it looks, or the block says that it's old.
      const looks = block() - taken.at;
      assert(looks > 500 || performance.now() - taken.heard <= 260 + 500, `${by} ms back, ${performance.now() - taken.heard} ms old`);
    });
    assert(Math.abs(waited * 10 - by) <= 120, `${by} ms back, ${waited * 10} ms waited`);
  }
});

test("a session waits also if the clock was set back before it began, and goes on waiting if its engine gives no answer", async (t) => {
  const { catching, errors, pass, away } = await session(t, 5000);
  assert.equal(catching.ms(), 5000);
  away(true);
  await pass(4000);
  assert.equal(catching.ms(), 1000);
  assert(errors.length);
  await pass(1000);
  assert.equal(catching.ms(), 0);
});

test("nobody waits because a block has the time of just now", async (t) => {
  const { catching, block, pass, errors } = await session(t);
  let looks = 0;
  await pass(60_000, () => {
    block();
    looks++;
    assert.equal(catching.ms(), 0);
  });
  assert.deepEqual([looks, errors], [6000, []]);
  // The gateway can look at the clock a little before the engine does.
  const { ms, stop } = await catchUp(async () => Date.now() + 20, assert.ifError);
  t.after(stop);
  assert.equal(ms(), 0);
});

test("a wait is over once the clock is there again, also if no block was made meanwhile", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  bothClocks(t);
  const catching = await catchUp(async () => 1_005_000, assert.ifError);
  t.after(catching.stop);
  const seen = [];
  for (let i = 0; i < 60; i++) {
    seen.push(catching.ms());
    t.mock.timers.tick(100);
    for (let k = 0; k < 6; k++) await Promise.resolve();
  }
  assert.deepEqual(seen, Array.from({ length: 60 }, (_, i) => Math.max(0, 5000 - 100 * i)));
});

test("a gateway starts also if its engine gives no answer at first, and learns then that its clock was set back", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  bothClocks(t);
  let last: number | undefined, isAway = true;
  const catching = await catchUp(async () => (isAway ? Promise.reject(new Error("away")) : last), () => {});
  t.after(catching.stop);
  const pass = async () => {
    t.mock.timers.tick(100);
    for (let k = 0; k < 8; k++) await Promise.resolve();
  };
  await pass();
  isAway = false;
  await pass();
  last = 1_030_000;
  await pass();
  assert.equal(catching.ms(), 29_700);
});

test("a clock that was ahead for a while without a block of that time holds nobody up", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const set = bothClocks(t);
  const catching = await catchUp(async () => 1_000_000, assert.ifError);
  t.after(catching.stop);
  const pass = async () => {
    t.mock.timers.tick(100);
    for (let k = 0; k < 6; k++) await Promise.resolve();
  };
  set(60_000);
  await pass();
  set(-60_000);
  await pass();
  assert.equal(catching.ms(), 0);
});
