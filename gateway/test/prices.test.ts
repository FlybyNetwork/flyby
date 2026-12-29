import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { gas, type Wallet } from "@flyby/sdk";
import { FlybyFeed, FlybyMoments } from "@flyby/sdk/bindings/flyby_feed.ts";
import { startAlarm } from "../src/alarm.ts";
import { calm, EACH_SECOND_MS, postPrices, stoppedIn, together, unless } from "../src/prices.ts";
import { bothClocks } from "./clocks.ts";

test("a stopped price is not posted, and is again once it's no longer stopped", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  bothClocks(t);
  let isOff = false;
  let posts = 0;
  const source = unless(() => isOff, { latest: () => ({ price: 100 + posts, at: Date.now() }), stop: () => {} });
  t.after(postPrices({ execute: async () => void posts++ } as never, new Uint8Array(32) as ContractAddress, source, { blockMs: () => 10 }, assert.ifError));
  const pass = async () => {
    for (let i = 0; i < 100; i++) {
      t.mock.timers.tick(10);
      await Promise.resolve();
    }
  };
  await pass();
  const before = posts;
  assert(before > 5, `${before} posts`);
  isOff = true;
  await pass();
  assert.equal(posts, before);
  isOff = false;
  await pass();
  assert(posts > before);
});

test("a wrong name in the list of stopped prices doesn't keep the others going", () => {
  const known = ["BTC/USD", "XLM/USD"];
  assert.deepEqual(stoppedIn('["XLM/USD","BTC-USD"]', known), { stopped: ["XLM/USD"], unknown: ["BTC-USD"] });
  assert.deepEqual(stoppedIn("[]", known), { stopped: [], unknown: [] });
  assert.throws(() => stoppedIn('"BTC/USD"', known), /should be a list such as \["BTC\/USD"\]/);
  assert.throws(() => stoppedIn('["BTC/USD"', known));
});

test("a clock that is set right by an hour doesn't hold up the next post", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000_000 });
  const set = bothClocks(t);
  let posts = 0;
  const source = { latest: () => ({ price: Date.now(), at: Date.now() }), stop: () => {} };
  t.after(postPrices({ execute: async () => void posts++ } as never, new Uint8Array(32) as ContractAddress, source, { blockMs: () => 10 }, assert.ifError));
  const pass = async () => {
    for (let ms = 0; ms < 3000; ms += 10) {
      t.mock.timers.tick(10);
      await Promise.resolve();
    }
  };
  set(3_600_000);
  await pass();
  const usual = posts;
  assert(usual > 20, `${usual} posts`);
  set(-3_600_000);
  await pass();
  assert(posts >= 2 * usual - 1, `${usual} posts, then ${posts - usual}`);
});


test("a price says until when it is worth taking", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  bothClocks(t);
  const feed = new Uint8Array(32) as ContractAddress;
  const sent: Uint8Array[] = [];
  const wallet = { execute: async ({ invocation }: { invocation: { calldata: Uint8Array } }) => sent.push(invocation.calldata) } as unknown as Wallet;
  const push = (price: number, seen: number, until: number) =>
    FlybyFeed.v0_1.push.invocation(feed, gas(), { price: BigInt(price * 1e8), seen: BigInt(seen * 1e6), until: BigInt(until * 1e6) }).calldata;
  let blockMs = 10;
  const source = { latest: () => ({ price: Date.now(), at: Date.now() - 400 }), stop: () => {} };
  const stop = postPrices(wallet, feed, source, { blockMs: () => blockMs }, assert.ifError);
  // It has as long to land as others, though it was said a while ago.
  assert.deepEqual(sent.pop(), push(1_000_000, 999_600, 1_000_350));
  // The next block of a session at rest is half a second away.
  t.mock.timers.tick(90);
  blockMs = 500;
  t.mock.timers.tick(10);
  assert.deepEqual(sent.pop(), push(1_000_100, 999_700, 1_001_100));
  stop();
  // A source that speaks every few seconds: good until it is posted again.
  blockMs = 10;
  const slow = { latest: () => ({ price: Date.now(), at: Date.now() - 4000 }), stop: () => {} };
  postPrices(wallet, feed, slow, { blockMs: () => blockMs }, assert.ifError, EACH_SECOND_MS)();
  assert.deepEqual(sent.pop(), push(1_000_100, 996_100, 1_000_450));
});

test("a price is unsettled at a start and for five seconds after it was or there was none, also if its source calls it settled", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  bothClocks(t);
  let now: { price: number; at: number; isUnsettled?: boolean } | undefined = { price: 1, at: 0 };
  const source = calm({ latest: () => now, stop: () => {} });
  const settles = (why: string) => {
    assert.equal(source.latest()?.isUnsettled, true, why);
    t.mock.timers.tick(4999);
    assert.equal(source.latest()?.isUnsettled, true, why);
    t.mock.timers.tick(1);
    assert.equal(source.latest()?.isUnsettled, false, why);
  };
  settles("at a start");
  now = undefined;
  assert.equal(source.latest(), undefined);
  now = { price: 1, at: 0 };
  settles("after there was none");
  now = { price: 1, at: 0, isUnsettled: true };
  assert.equal(source.latest()?.isUnsettled, true);
  now = { price: 1, at: 0 };
  settles("after its source said so");
});

test("a source that throws costs its own posts only, and is told of once", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  bothClocks(t);
  let isBroken = false, sent = 0;
  const source = { latest: () => { if (isBroken) throw new Error("broken"); return { price: Date.now(), at: Date.now() }; }, stop: () => {} };
  const wallet = { execute: async () => void sent++ } as unknown as Wallet;
  const errors: unknown[] = [], said: string[] = [];
  const stop = postPrices(wallet, new Uint8Array(32) as ContractAddress, source, { blockMs: () => 10 }, (error) => errors.push(error));
  const { noticed, stop: stopAlarm } = startAlarm(({ why }) => said.push(why), (error) => errors.push(error));
  t.after(() => (stop(), stopAlarm()));
  noticed("BTC/USD", source, "not posted", "posted again");
  isBroken = true;
  const before = sent;
  for (let i = 0; i < 70; i++) t.mock.timers.tick(1000);
  assert.deepEqual([sent - before, errors.map(String), said], [0, ["Error: broken", "Error: broken"], ["BTC/USD is not posted"]], "once for the posts and once for the watch");
  isBroken = false;
  t.mock.timers.tick(1000);
  assert.ok(sent > before);
  assert.equal(said.at(-1), "BTC/USD is posted again");
});

test("a feed whose price stands still has a post in every second", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  bothClocks(t);
  for (const blockMs of [10, 13, 30, 500]) {
    const start = Math.ceil(Date.now() / 1000) + 1;
    const seconds = new Set<number>();
    const wallet = { execute: async () => seconds.add(Math.floor(Date.now() / 1000)) } as unknown as Wallet;
    const source = { latest: () => ({ price: 0.4, at: Date.now() }), stop: () => {} };
    const stop = postPrices(wallet, new Uint8Array(32) as ContractAddress, source, { blockMs: () => blockMs }, assert.ifError, EACH_SECOND_MS);
    for (let ms = 0; ms < 180_000; ms++) t.mock.timers.tick(1);
    stop();
    const missed = Array.from({ length: 170 }, (_, i) => start + i).filter((s) => !seconds.has(s));
    assert.deepEqual(missed, [], `with blocks of ${blockMs} ms`);
  }
});

test("a price that stands still is posted within half a second, also if each look comes late", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  bothClocks(t);
  for (let look = 100; look < 150; look++) {
    const at: number[] = [];
    const wallet = { execute: async () => at.push(Date.now()) } as unknown as Wallet;
    const source = { latest: () => ({ price: 0.4, at: Date.now() }), stop: () => {} };
    const stop = postPrices(wallet, new Uint8Array(32) as ContractAddress, source, { blockMs: () => look }, assert.ifError, EACH_SECOND_MS);
    for (let ms = 0; ms < 3000; ms++) t.mock.timers.tick(1);
    stop();
    assert.ok(at.length > 5 && at.slice(1).every((ms, i) => ms - at[i]! < 500), `with ${look} ms between looks`);
  }
});

test("a new price is posted at once after a quiet moment, and else as soon as the last is a tenth of a second old", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  bothClocks(t);
  let price = 100;
  const at: number[] = [];
  const wallet = { execute: async () => at.push(Date.now() - 1_000_000) } as unknown as Wallet;
  // Said again after 350 ms if it stands still.
  t.after(postPrices(wallet, new Uint8Array(32) as ContractAddress, { latest: () => ({ price, at: Date.now() }), stop: () => {} }, { blockMs: () => 10 }, assert.ifError, EACH_SECOND_MS));
  const until = (ms: number, isMoving = false) => { while (Date.now() < 1_000_000 + ms) { if (isMoving) price++; t.mock.timers.tick(10); } };
  until(200);
  price++;
  until(220);
  price++;
  until(330);
  assert.deepEqual(at, [0, 210, 310]);
  until(1330, true);
  assert.equal(at.length, 13, "ten a second while it moves");
});

test("at rest each second has a price, soon after it began, and all feeds share one call", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_400 });
  bothClocks(t);
  const calls: [second: number, ms: number][] = [];
  const pace = { blockMs: () => 1000, resting: () => true };
  const sent: Uint8Array[] = [];
  const join = async ({ invocation: { calldata } }: { invocation: { calldata: Uint8Array } }) => (calls.push([Math.floor(Date.now() / 1000), Date.now() % 1000]), void sent.push(calldata));
  const wallet = { execute: () => assert.fail("not one by one"), join };
  const source = { latest: () => ({ price: 100, at: Date.now() }), stop: () => {} };
  const stops = [100, EACH_SECOND_MS].map((repeat) => postPrices(wallet as never, new Uint8Array(32) as ContractAddress, source, pace, assert.ifError, repeat));
  calls.length = 0;
  for (let ms = 0; ms < 60_000; ms++) t.mock.timers.tick(1);
  stops.forEach((stop) => stop());
  // The feed starts over after three seconds without a price.
  assert.deepEqual([...new Set(calls.map(([second]) => second))], Array.from({ length: 60 }, (_, i) => 1001 + i));
  assert.equal(calls.length, 120);
  assert.deepEqual(new Set(calls.map(([, ms]) => ms)), new Set([100]));
  // One that comes in later than half a second is refused, or it would look new.
  const [seen, until] = [1_060_100_000_000n, 1_060_600_000_000n];
  assert.deepEqual(sent.at(-1), FlybyFeed.v0_1.push.invocation(new Uint8Array(32) as ContractAddress, gas(), { price: 10_000_000_000n, seen, until }).calldata);
});

test("whoever wakes the session has the price of now posted at once, though it did not change", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_400 });
  bothClocks(t);
  let waker!: () => Promise<unknown>;
  let rests = true;
  const pace = { blockMs: () => (rests ? 1000 : 10), resting: () => rests, onWake: (w: typeof waker) => ((waker = w), () => {}) };
  const joined: number[] = [];
  const alone: number[] = [];
  let woken: Uint8Array | undefined;
  const join = async ({ invocation: { calldata } }: { invocation: { calldata: Uint8Array } }) => ((woken = calldata), void joined.push(Date.now()));
  const wallet = { execute: async () => alone.push(Date.now()), join };
  const source = { latest: () => ({ price: 100, at: Date.now() }), stop: () => {} };
  const stop = postPrices(wallet as never, new Uint8Array(32) as ContractAddress, source, pace, assert.ifError);
  t.after(stop);
  t.mock.timers.tick(50);
  rests = false;
  await waker();
  assert.deepEqual(joined, [1_000_400, 1_000_450]);
  // One that is held up must not come in as new.
  const [price, seen, until] = [100n * 100_000_000n, 1_000_450_000_000n, 1_000_950_000_000n];
  assert.deepEqual(woken, FlybyFeed.v0_1.push.invocation(new Uint8Array(32) as ContractAddress, gas(), { price, seen, until }).calldata);
  // It then goes on at the usual pace, not at that of the rest.
  t.mock.timers.tick(200);
  assert.ok(alone.length >= 1);
});

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

test("a price says that it is unsettled, and a change of that alone is posted at once", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  bothClocks(t);
  const feed = new Uint8Array(32) as ContractAddress;
  const sent: [number, string][] = [];
  const entrypointOf = (method: typeof FlybyFeed.v0_1.push | typeof FlybyMoments.v0_1.pushApart) =>
    toHex(method.invocation(feed, gas(), { price: 0n, seen: 0n, until: 0n }).entrypoint);
  const names = { [entrypointOf(FlybyFeed.v0_1.push)]: "settled", [entrypointOf(FlybyMoments.v0_1.pushApart)]: "apart" };
  const wallet = { execute: async ({ invocation }: { invocation: { entrypoint: Uint8Array } }) => void sent.push([Date.now() - 1_000_000, names[toHex(invocation.entrypoint)]!]) } as unknown as Wallet;
  let isUnsettled: boolean | undefined;
  t.after(postPrices(wallet, feed, { latest: () => ({ price: 1, at: 1_000_000, isUnsettled }), stop: () => {} }, { blockMs: () => 10 }, assert.ifError, EACH_SECOND_MS));
  for (let i = 0; i < 12; i++) t.mock.timers.tick(10);
  isUnsettled = true;
  for (let i = 0; i < 12; i++) t.mock.timers.tick(10);
  isUnsettled = false;
  t.mock.timers.tick(10);
  assert.deepEqual(sent, [[0, "settled"], [130, "apart"], [250, "settled"]]);
});

test("prices asked for together are one call, and one that is refused does not cost the others theirs", async () => {
  let refuses = false;
  const batches: number[] = [];
  const singles: unknown[] = [];
  const wallet = {
    executeCallsAndWait: async ({ calls }: { calls: unknown[] }) => (batches.push(calls.length), refuses ? Promise.reject(new Error("no")) : {}),
    execute: async ({ invocation }: { invocation: unknown }) => singles.push(invocation),
  };
  const join = together(wallet as never), push = (invocation: string) => ({ invocation }) as never;
  await Promise.all([join(push("a")), join(push("b"))]);
  assert.deepEqual([batches, singles], [[2], []]);
  refuses = true;
  await Promise.all([join(push("a")), join(push("b"))]);
  assert.deepEqual([batches, singles], [[2, 2], ["a", "b"]]);
  // Alone it is no error either: a newer one is in, or the watch over the contract tells.
  await join(push("c"));
  assert.equal(singles.at(-1), "c");
  wallet.execute = async () => Promise.reject(new Error("the engine is away"));
  await assert.rejects(join(push("d")), /away/);
});
