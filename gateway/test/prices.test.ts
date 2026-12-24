import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import type { Wallet } from "@flyby/sdk";
import { binance, EACH_SECOND_MS, postPrices } from "../src/prices.ts";

test("a price is not passed on once its source has been quiet for half a second", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const sockets: Partial<WebSocket>[] = [];
  t.mock.property(globalThis, "WebSocket", class { constructor() { sockets.push(this); } close() {} } as never);
  const source = binance("btcusdt");
  t.after(() => source.stop());
  const say = (b: string, a: string) =>
    sockets[0]!.onmessage!.call(null as never, { data: JSON.stringify({ b, a }) } as MessageEvent);

  assert.equal(source.latest(), undefined);
  say("100", "102");
  t.mock.timers.tick(499);
  assert.equal(source.latest()?.price, 101);
  t.mock.timers.tick(1);
  assert.equal(source.latest(), undefined);
  say("104", "106");
  assert.equal(source.latest()?.price, 105);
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
