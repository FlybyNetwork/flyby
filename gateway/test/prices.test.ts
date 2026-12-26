import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { gas, type Wallet } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { binance, EACH_SECOND_MS, postPrices } from "../src/prices.ts";

test("a price is not passed on once its source has been quiet for half a second", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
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

test("a pair whose offers stand still has a price for as long as a busy one is heard", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const sockets: Partial<WebSocket>[] = [];
  const urls: string[] = [];
  t.mock.property(globalThis, "WebSocket", class { constructor(url: string) { sockets.push(this); urls.push(url); } close() {} } as never);
  const source = binance("ethusdt");
  t.after(() => source.stop());
  const say = (s: string, b: string, a: string) =>
    sockets.at(-1)!.onmessage!.call(null as never, { data: JSON.stringify({ s, b, a }) } as MessageEvent);
  assert.match(urls[0]!, /\/ethusdt@bookTicker\/btcusdt@bookTicker\/solusdt@bookTicker\/xrpusdt@bookTicker$/);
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

test("Bitcoin's price stands for two seconds at most while only others are heard", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let socket!: Partial<WebSocket>;
  t.mock.property(globalThis, "WebSocket", class { constructor() { socket = this; } close() {} } as never);
  const source = binance("btcusdt");
  t.after(() => source.stop());
  const say = (s: string) => socket.onmessage!.call(null as never, { data: JSON.stringify({ s, b: "3", a: "5" }) } as MessageEvent);
  say("BTCUSDT");
  const heard = (times: number) => {
    for (let i = 0; i < times; i++) t.mock.timers.tick(400), say("ETHUSDT");
    return source.latest();
  };
  assert.deepEqual(heard(4), { price: 4, at: Date.now() });
  // The last word that renewed it was at 1.6 s.
  assert.equal(heard(2), undefined);
  say("BTCUSDT");
  assert.equal(source.latest()?.price, 4);
});

test("a price says until when it is worth taking", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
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
  assert.deepEqual(sent.pop(), push(1_000_010, 996_010, 1_000_410));
});

test("a feed whose price stands still has a post in every second", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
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

test("a pair that says nothing for a minute has no price, as its trade may have been halted", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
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
