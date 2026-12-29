import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { gas, type Wallet } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { binance, EACH_SECOND_MS, postPrices, stoppedIn, together, unless } from "../src/prices.ts";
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
  assert(before > 50, `${before} posts`);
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

test("a clock that is set right by an hour neither keeps a dead price nor holds up the next post", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000_000 });
  const set = bothClocks(t);
  let socket!: Partial<WebSocket>;
  t.mock.property(globalThis, "WebSocket", class { constructor() { socket = this; } close() {} } as never);
  const source = binance("btcusdt");
  const say = () => socket.onmessage!.call(null as never, { data: '{"s":"BTCUSDT","b":"99","a":"101"}' } as MessageEvent);
  let posts = 0;
  t.after(source.stop);
  t.after(postPrices({ execute: async () => void posts++ } as never, new Uint8Array(32) as ContractAddress, source, { blockMs: () => 10 }, assert.ifError));
  const pass = async (ms: number, isHeard: boolean) => {
    for (let i = 0; i < ms; i += 10) {
      if (isHeard) say();
      t.mock.timers.tick(10);
      await Promise.resolve();
    }
  };
  set(3_600_000);
  await pass(3000, true);
  const usual = posts;
  assert(usual > 0);
  set(-3_600_000);
  assert.equal(source.latest(), undefined);
  await pass(3000, true);
  assert(posts >= 2 * usual - 1, `${usual} posts, then ${posts - usual}`);
});

test("a price is not passed on once its source has been quiet for half a second", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  bothClocks(t);
  const sockets: Partial<WebSocket>[] = [];
  t.mock.property(globalThis, "WebSocket", class { constructor() { sockets.push(this); } close() {} } as never);
  const source = binance("btcusdt");
  t.after(() => source.stop());
  const say = (b: string, a: string) =>
    sockets[0]!.onmessage!.call(null as never, { data: JSON.stringify({ s: "BTCUSDT", b, a }) } as MessageEvent);

  assert.equal(source.latest(), undefined);
  say("100", "102");
  t.mock.timers.tick(499);
  assert.equal(source.latest()?.price, 101);
  t.mock.timers.tick(1);
  assert.equal(source.latest(), undefined);
  say("104", "106");
  assert.equal(source.latest()?.price, 105);
  // None of these is a price, and none may stop the session.
  for (const data of ["<html>", "null", "{}", "7", new Blob(["x"]), JSON.stringify({ s: "BTCUSDT", b: "104", a: "0" }), JSON.stringify({ s: "BTCUSDT", b: "0", a: "106" }), JSON.stringify({ s: "BTCUSDT", b: "107", a: "106" })]) {
    sockets[0]!.onmessage!.call(null as never, { data } as MessageEvent);
  }
  assert.equal(source.latest()?.price, 105);
  t.mock.timers.tick(500);
  assert.equal(source.latest(), undefined);
});

test("a pair whose offers stand still has a price for as long as the busiest one is heard", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  bothClocks(t);
  const sockets: Partial<WebSocket>[] = [];
  const urls: string[] = [];
  t.mock.property(globalThis, "WebSocket", class { constructor(url: string) { sockets.push(this); urls.push(url); } close() {} } as never);
  const source = binance("ethusdt");
  t.after(() => source.stop());
  const say = (s: string, b: string, a: string) =>
    sockets.at(-1)!.onmessage!.call(null as never, { data: JSON.stringify({ s, b, a }) } as MessageEvent);
  assert.match(urls[0]!, /\/ethusdt@bookTicker\/btcusdt@bookTicker$/);
  say("BTCUSDT", "100", "102");
  assert.equal(source.latest(), undefined);
  say("ETHUSDT", "3", "5");
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(400);
    say("BTCUSDT", "100", "102");
  }
  assert.deepEqual(source.latest(), { price: 4, at: Date.now() });
  // On a new connection the old offers may be gone.
  sockets[0]!.onclose!.call(null as never, {} as CloseEvent);
  t.mock.timers.tick(1000);
  assert.equal(sockets.length, 2);
  say("BTCUSDT", "100", "102");
  assert.equal(source.latest(), undefined);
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
  assert.deepEqual(sent.pop(), push(1_000_000, 999_600, 1_000_100));
  // The next block of a session at rest is half a second away.
  blockMs = 500;
  t.mock.timers.tick(10);
  assert.deepEqual(sent.pop(), push(1_000_010, 999_610, 1_001_010));
  stop();
  // A source that speaks every few seconds: good until it is posted again.
  blockMs = 10;
  const slow = { latest: () => ({ price: Date.now(), at: Date.now() - 4000 }), stop: () => {} };
  postPrices(wallet, feed, slow, { blockMs: () => blockMs }, assert.ifError, EACH_SECOND_MS)();
  assert.deepEqual(sent.pop(), push(1_000_010, 996_010, 1_000_360));
});

test("a feed whose price stands still has a post in every second", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  bothClocks(t);
  for (const [blockMs, leastMs] of [[10, 0], [13, 0], [30, 0], [10, 100], [500, 0], [500, 100]] as const) {
    const start = Math.ceil(Date.now() / 1000) + 1;
    const seconds = new Set<number>();
    const wallet = { execute: async () => seconds.add(Math.floor(Date.now() / 1000)) } as unknown as Wallet;
    const source = { latest: () => ({ price: 0.4, at: Date.now() }), stop: () => {} };
    const stop = postPrices(wallet, new Uint8Array(32) as ContractAddress, source, { blockMs: () => blockMs }, assert.ifError, EACH_SECOND_MS, leastMs);
    for (let ms = 0; ms < 180_000; ms++) t.mock.timers.tick(1);
    stop();
    const missed = Array.from({ length: 170 }, (_, i) => start + i).filter((s) => !seconds.has(s));
    assert.deepEqual(missed, [], `with blocks of ${blockMs} ms and posts ${leastMs} ms apart`);
  }
});

test("a price that stands still is posted within half a second, also if each look comes late", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  bothClocks(t);
  for (let look = 100; look < 150; look++) {
    const at: number[] = [];
    const wallet = { execute: async () => at.push(Date.now()) } as unknown as Wallet;
    const source = { latest: () => ({ price: 0.4, at: Date.now() }), stop: () => {} };
    const stop = postPrices(wallet, new Uint8Array(32) as ContractAddress, source, { blockMs: () => 10 }, assert.ifError, EACH_SECOND_MS, look);
    for (let ms = 0; ms < 3000; ms++) t.mock.timers.tick(1);
    stop();
    assert.ok(at.length > 5 && at.slice(1).every((ms, i) => ms - at[i]! < 500), `with ${look} ms between looks`);
  }
});

test("a pair that says nothing for a minute has no price, as its trade may have been halted", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  bothClocks(t);
  let socket!: Partial<WebSocket>;
  t.mock.property(globalThis, "WebSocket", class { constructor() { socket = this; } close() {} } as never);
  const source = binance("ethusdt");
  t.after(() => source.stop());
  const say = (s: string) => socket.onmessage!.call(null as never, { data: JSON.stringify({ s, b: "3", a: "5" }) } as MessageEvent);
  say("ETHUSDT");
  const heard = (seconds: number) => {
    for (let i = 0; i < seconds; i++) t.mock.timers.tick(1000), say("BTCUSDT");
    return source.latest()?.price;
  };
  assert.equal(heard(59), 4);
  assert.equal(heard(1), undefined);
  say("ETHUSDT");
  assert.equal(source.latest()?.price, 4);
});

test("at rest each second has a price, soon after it began, and all feeds share one call", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_400 });
  bothClocks(t);
  const calls: [second: number, ms: number][] = [];
  const pace = { blockMs: () => 1000, resting: () => true };
  const sent: Uint8Array[] = [];
  const join = async ({ calldata }: { calldata: Uint8Array }) => (calls.push([Math.floor(Date.now() / 1000), Date.now() % 1000]), void sent.push(calldata));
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
  const join = async ({ calldata }: { calldata: Uint8Array }) => ((woken = calldata), void joined.push(Date.now()));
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

test("prices asked for together are one call, and one that is refused does not cost the others theirs", async () => {
  let refuses = false;
  const batches: number[] = [];
  const singles: unknown[] = [];
  const wallet = {
    executeCallsAndWait: async ({ calls }: { calls: unknown[] }) => (batches.push(calls.length), refuses ? Promise.reject(new Error("no")) : {}),
    execute: async ({ invocation }: { invocation: unknown }) => singles.push(invocation),
  };
  const join = together(wallet as never);
  await Promise.all([join("a" as never), join("b" as never)]);
  assert.deepEqual([batches, singles], [[2], []]);
  refuses = true;
  await Promise.all([join("a" as never), join("b" as never)]);
  assert.deepEqual([batches, singles], [[2, 2], ["a", "b"]]);
  // Alone it is no error either: a newer one is in, or the watch over the contract tells.
  await join("c" as never);
  assert.equal(singles.at(-1), "c");
  wallet.execute = async () => Promise.reject(new Error("the engine is away"));
  await assert.rejects(join("d" as never), /away/);
});
