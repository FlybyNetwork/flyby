import assert from "node:assert/strict";
import { test } from "node:test";
import { binance } from "../src/prices.ts";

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
