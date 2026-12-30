import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { allTook, catchUp, OLDEST_MS } from "../src/catch-up.ts";
import { postPrices } from "../src/prices.ts";
import { bothClocks } from "./clocks.ts";

/** The oldest price that an app of ours takes a bet at, in milliseconds. */
const TAKEN_MS = 700;

/** A session of some feeds, whose engine makes blocks like the real one: their time never goes back. A feed refuses what the real one does. */
async function session(t: TestContext, { ahead = 0, feeds: names = ["BTC"] } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  const set = bothClocks(t);
  let last = Date.now() + ahead, reads = 0;
  const away = { engine: false, late: 260 };
  const block = () => (last = Math.max(last, Date.now()));
  const errors: unknown[] = [];
  /** `heard` is when the price was, by a clock that nobody sets. */
  const feeds = names.map(() => ({ at: -Infinity, seen: 0n, heard: -Infinity, away: false }));
  let ends: (() => void)[] = [];
  /** Starts the gateway, or another one after it. */
  const start = async () => {
    for (const end of ends) end();
    const posting = feeds.map((feed) => {
      const execute = async ({ invocation }: { invocation: { calldata: Uint8Array } }) => {
        const { seen, until } = FlybyFeed.v0_1.push.decodeArgs(invocation.calldata), at = block(), capped = seen < BigInt(at) * 1_000_000n ? seen : BigInt(at) * 1_000_000n;
        if (BigInt(at) * 1_000_000n > until || capped < feed.seen) return;
        Object.assign(feed, { at, seen: capped, heard: performance.now() - away.late });
      };
      const source = { latest: () => (feed.away ? undefined : { price: 1, at: Date.now() - away.late }), stop: () => {} };
      return postPrices({ execute } as never, new Uint8Array(32) as ContractAddress, source, { blockMs: () => 10 }, assert.ifError);
    });
    const catching = await catchUp(async () => {
      reads++;
      if (away.engine) throw new Error("away");
      return block();
    }, async (since) => feeds.length > 0 && feeds.every(({ at }) => at > since), (e) => errors.push(e));
    ends = [...posting, catching.stop];
    it.ms = catching.ms;
  };
  t.after(() => ends.forEach((end) => end()));
  const pass = async (ms: number, each = () => {}) => {
    for (let i = 0; i < ms; i += 10) {
      t.mock.timers.tick(10);
      for (let k = 0; k < 10; k++) await Promise.resolve();
      block();
      each();
    }
  };
  /** Passes the time, with a look each 10 ms at whether somebody who may call finds an old price that looks new. Gives how long nobody might. */
  const watch = async (ms: number) => {
    let waited = 0;
    await pass(ms, () => {
      if (it.ms()) return void (waited += 10);
      for (const { at, heard } of feeds) {
        const looks = block() - at, is = performance.now() - heard;
        assert(looks > TAKEN_MS || is <= looks + away.late + 20, `looks ${looks} ms old, and is ${is}`);
      }
    });
    return waited;
  };
  const it = { set, feeds, block, errors, away, start, pass, watch, ms: () => 0, reads: () => reads };
  await start();
  await pass(3000);
  return it;
}

test("nobody calls while the time of blocks stands still, nor until the feed has a price from after it", async (t) => {
  const { set, watch, ms } = await session(t);
  assert.equal(ms(), 0);
  for (const by of [110, 300, 600, 2900, 60_000]) {
    set(-by);
    assert(ms() > by - 120, "at once, before it looks again");
    const waited = await watch(by + 3000);
    assert(waited > by - 120 && waited < by + 350, `${by} ms back, ${waited} ms waited`);
  }
});

test("it goes on until then after another start of the gateway too, whenever that is, and if prices come later than before", async (t) => {
  for (const [at, late] of [[1000, 260], [1000, 390], [2800, 390], [2890, 260], [2990, 390], [3010, 390]] as const) await t.test(`${at} ms after it was set back, ${late} ms late`, async (t) => {
    const it = await session(t);
    it.set(-3000);
    await it.watch(at);
    it.away.late = late;
    await it.start();
    assert(await it.watch(6000) < 3000 - at + 800);
  });
});

test("without a price by then, it goes on until the old one is too old for any app, and no longer", async (t) => {
  for (const stopped of [["BTC", "XLM"], ["XLM"]]) await t.test(`${stopped} away`, async (t) => {
    const it = await session(t, { feeds: ["BTC", "XLM"] });
    it.set(-10_000);
    await it.watch(5000);
    stopped.forEach((name) => (it.feeds[["BTC", "XLM"].indexOf(name)]!.away = true));
    const waited = await it.watch(20_000);
    assert(Math.abs(waited - 5000 - OLDEST_MS) <= 120, `${waited}`);
    // Nor does the one that is away hold up anybody without a cause.
    assert.equal(await it.watch(20_000), 0);
  });
});

test("a session without prices waits no longer than that either", async (t) => {
  const it = await session(t, { feeds: [] });
  assert.equal(it.ms(), 0);
  it.set(-5000);
  assert(Math.abs(await it.watch(20_000) - 5000 - OLDEST_MS) <= 120);
});

test("one feed's new price doesn't make up for another's old one, or for one that never had any", async (t) => {
  const at: Record<number, bigint | undefined> = { 1: 5_000_999_999n, 2: 5_001_000_000n, 3: 9_000_000_000n };
  t.mock.method(FlybyFeed.v0_1.quote, "view", (async ({ address }: { address: Uint8Array }) => ({ value: at[address[0]!] && { at: at[address[0]!] } })) as never);
  const took = (...feeds: number[]) => allTook({} as never, feeds.map((n) => new Uint8Array(32).fill(n) as ContractAddress), 5000);
  assert.deepEqual(await Promise.all([took(1), took(2), took(2, 3), took(1, 3), took(3, 1), took(3, 4)]), [false, true, true, false, false, false]);
});

test("it waits after a start also if the engine's first answer fails", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  bothClocks(t);
  let isAway = true;
  const catching = await catchUp(async () => (isAway ? Promise.reject(new Error("away")) : 999_950), async () => false, () => {});
  t.after(catching.stop);
  isAway = false;
  let waited = 0;
  for (let i = 0; i < 300; i++) {
    if (catching.ms()) waited += 10;
    t.mock.timers.tick(10);
    for (let k = 0; k < 8; k++) await Promise.resolve();
  }
  assert(Math.abs(waited - OLDEST_MS) <= 60, `${waited}`);
});

test("no contract of ours takes a bet at a price that still looks new after the wait", () => {
  const read = (app: string) => readFileSync(new URL(`../../apps/${app}/contract/src/lib.rs`, import.meta.url), "utf8");
  assert.match(read("tapline"), /^const STALE: u64 = SECOND \/ 2;$/m);
  assert.match(read("predict"), new RegExp(`^pub const STALE_MS: u64 = ${TAKEN_MS};$`, "m"));
  assert(OLDEST_MS > 2 * TAKEN_MS);
});

test("a session waits also if the clock was set back before it began, and goes on waiting if its engine gives no answer", async (t) => {
  const it = await session(t, { ahead: 8000 });
  assert.equal(it.ms(), 5000);
  it.away.engine = true;
  await it.watch(4000);
  assert.equal(it.ms(), 1000);
  assert.deepEqual(it.errors.length > 0, true);
  assert(await it.watch(5000) < 1350);
  assert.equal(it.ms(), 0);
});

test("nobody waits because a block has the time of just now, and the engine is hardly asked", async (t) => {
  const it = await session(t), reads = it.reads();
  assert.equal(await it.watch(60_000), 0);
  assert(it.reads() - reads <= 21, `${it.reads() - reads}`);
  assert.deepEqual(it.errors, []);
  // The gateway can look at the clock a little before the engine does.
  const { ms, stop } = await catchUp(async () => Date.now() + 20, async () => true, assert.ifError);
  t.after(stop);
  await it.pass(200);
  assert.equal(ms(), 0);
});

test("a clock that was ahead for less than a look is noticed too, if a block has that time", async (t) => {
  const it = await session(t);
  it.set(60_000);
  it.block();
  it.set(-60_000);
  await it.pass(3200);
  assert(it.ms() > 56_000);
});

test("a wait is over once the clock is there again, also if no block was made meanwhile", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  bothClocks(t);
  const catching = await catchUp(async () => 1_005_000, async () => true, assert.ifError);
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
  const catching = await catchUp(async () => (isAway ? Promise.reject(new Error("away")) : last), async () => true, () => {});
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
  const catching = await catchUp(async () => 1_000_000, async () => true, assert.ifError);
  t.after(catching.stop);
  const pass = async () => {
    t.mock.timers.tick(100);
    for (let k = 0; k < 6; k++) await Promise.resolve();
  };
  set(60_000);
  await pass();
  set(-60_000);
  await pass();
  await pass();
  assert.equal(catching.ms(), 0);
});
