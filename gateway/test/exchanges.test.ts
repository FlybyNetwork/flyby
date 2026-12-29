import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { average, EXCHANGES, exchanges } from "../src/exchanges.ts";
import { bothClocks } from "./clocks.ts";

test("an exchange that is far from the others does not count, and one alone is no price", () => {
  /** Each heard a millisecond after the one before. */
  const of = (...prices: number[]) => average(prices.map((price, at) => ({ price, at })));
  const near = (now: ReturnType<typeof of>, wanted: number, at: number) => assert(Math.abs(now!.price - wanted) < 1e-12 && now!.at === at, JSON.stringify(now));
  near(of(0.1, 0.1002, 0.1001), 0.1001, 1);
  near(of(0.1, 0.1002, 0.2), 0.1001, 0);
  near(of(0.1, 0.1002, 0.1001, 0), 0.1001, 1);
  assert.equal(of(0.1, 0.11), undefined, "nobody can tell which is right");
  assert.equal(of(0.1, 0.1005), undefined, "half a percent apart");
  assert.equal(of(0.1, 0.1, 0.1005, 0.1005), undefined, "two against two");
  assert.equal(of(0.1), undefined);
  assert.equal(of(), undefined);
});

/** What each says when it is asked for its offers, as recorded. */
const says: Record<string, (bid: string, bids: string, ask: string, asks: string) => object> = {
  binance: (b, B, a, A) => ({ u: 1, s: "XLMUSDT", b, B, a, A }),
  okx: (b, B, a, A) => ({ arg: { channel: "bbo-tbt", instId: "XLM-USDT" }, data: [{ asks: [[a, A, "0", "1"]], bids: [[b, B, "0", "2"]], ts: "1", seqId: 1 }] }),
  bybit: (b, B, a, A) => ({ topic: "orderbook.1.XLMUSDT", ts: 1, type: "snapshot", data: { s: "XLMUSDT", b: [[b, B]], a: [[a, A]], u: 1, seq: 1 } }),
  kraken: (b, B, a, A) => ({ channel: "ticker", type: "update", data: [{ symbol: "XLM/USD", bid: Number(b), bid_qty: Number(B), ask: Number(a), ask_qty: Number(A) }] }),
  bitstamp: (b, B, a, A) => ({ event: "data", channel: "order_book_xlmusd", data: { timestamp: "1", bids: [[b, B], ["0.01", "1"]], asks: [[a, A]] } }),
};

function lines(t: TestContext) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
  bothClocks(t);
  const sockets: (Partial<WebSocket> & { url: string; sent: string[] })[] = [];
  t.mock.property(globalThis, "WebSocket", class {
    sent: string[] = [];
    url: string;
    readyState = 1;
    constructor(url: string) {
      this.url = url;
      sockets.push(this as never);
    }
    send(text: string) { this.sent.push(text); }
    close() {}
  } as never);
  const source = exchanges("XLM");
  t.after(() => source.stop());
  const names = Object.keys(EXCHANGES);
  /** The newest line to that exchange. */
  const to = (name: string) => sockets.findLast(({ url }) => url === EXCHANGES[name]!.url("XLM"))!;
  const hear = (name: string, message: unknown) => to(name).onmessage!.call(null as never, { data: typeof message === "string" ? message : JSON.stringify(message) } as MessageEvent);
  const say = (name: string, bid: string, bids: string, ask: string, asks: string) => hear(name, says[name]!(bid, bids, ask, asks));
  const price = () => source.latest() && Math.round(source.latest()!.price * 1e6) / 1e6;
  return { sockets, names, to, hear, say, price };
}

test("each exchange is understood, and the price leans to the side with less on offer", (t) => {
  const { names, to, say, price } = lines(t);
  for (const name of names) {
    say(name, "0.1000", "300", "0.1002", "100");
    // It takes two.
    say(name === "okx" ? "kraken" : "okx", "0.1000", "100", "0.1002", "300");
    assert.equal(price(), 0.1001, name);
    say(name, "0.1000", "0", "0.1002", "100");
    assert.equal(price(), undefined, `${name} without a side`);
    say(name === "okx" ? "kraken" : "okx", "0.1000", "0", "0.1002", "0");
  }
  say("binance", "0.1000", "300", "0.1002", "100");
  say("bybit", "0.1000", "300", "0.1002", "100");
  assert.equal(price(), 0.10015);
  to("bybit").onopen!.call(null as never, {} as Event);
  assert.match(to("bybit").sent[0]!, /"orderbook.1.XLMUSDT","orderbook.1.BTCUSDT"/);
  t.mock.timers.tick(15_000);
  assert.equal(to("bybit").sent.at(-1), '{"op":"ping"}');
});

test("offers stand while the exchange is heard, a minute at most, and end with the line", (t) => {
  const { sockets, hear, say, price, to } = lines(t);
  const quiet = () => {
    for (const name of ["binance", "kraken"]) hear(name, { s: "BTCUSDT", channel: "heartbeat" });
  };
  for (const name of ["binance", "kraken"]) say(name, "0.1000", "1", "0.1002", "1");
  for (const odd of ["<html>", "null", "7", "{}"]) hear("binance", odd);
  for (let i = 0; i < 59; i++) t.mock.timers.tick(1000), quiet();
  assert.equal(price(), 0.1001);
  // The same offers again are no news.
  for (const name of ["binance", "kraken"]) say(name, "0.1000", "1", "0.1002", "1");
  t.mock.timers.tick(1000);
  quiet();
  assert.equal(price(), undefined, "a minute without a change");
  for (const name of ["binance", "kraken"]) say(name, "0.1000", "2", "0.1002", "2");
  assert.equal(price(), 0.1001);
  t.mock.timers.tick(499);
  hear("binance", { s: "BTCUSDT" });
  assert.equal(price(), 0.1001);
  t.mock.timers.tick(1);
  assert.equal(price(), undefined, "half a second with a word from only one");
  quiet();
  assert.equal(price(), 0.1001);
  const before = sockets.length;
  to("kraken").onclose!.call(null as never, {} as CloseEvent);
  assert.equal(price(), undefined, "one line is gone");
  t.mock.timers.tick(1000);
  assert.equal(sockets.length, before + 1);
  quiet();
  assert.equal(price(), undefined, "a new line starts from nothing");
  say("kraken", "0.1000", "2", "0.1002", "2");
  assert.equal(price(), 0.1001);
});

test("a line that stays open without a word is opened anew", (t) => {
  const { sockets, names, hear } = lines(t);
  t.mock.timers.tick(5000);
  hear("kraken", { channel: "heartbeat" });
  t.mock.timers.tick(5000);
  assert.equal(sockets.length, 2 * names.length - 1, "all but the one that was heard");
  t.mock.timers.tick(5000);
  assert.equal(sockets.length, 2 * names.length);
});

test("an exchange that is not heard for a second is left out, though its line is open", (t) => {
  const { say, price } = lines(t);
  say("kraken", "0.0999", "1", "0.1001", "1");
  const others = () => ["okx", "binance"].forEach((name, i) => say(name, "0.1001", `${1 + i}`, "0.1003", `${1 + i}`));
  t.mock.timers.tick(999);
  others();
  assert.equal(price(), 0.100133);
  t.mock.timers.tick(1);
  others();
  assert.equal(price(), 0.1002);
});

test("a price is never older than the one told before", (t) => {
  const { hear, say, price, to } = lines(t);
  for (const name of ["okx", "kraken", "binance"]) {
    say(name, "0.1000", "1", "0.1002", "1");
    t.mock.timers.tick(100);
  }
  assert.equal(price(), 0.1001);
  to("binance").onclose!.call(null as never, {} as CloseEvent);
  assert.equal(price(), undefined);
  hear("okx", { arg: { instId: "BTC-USDT" }, data: [] });
  assert.equal(price(), 0.1001);
});

test("a clock that ran ahead for a moment does not silence what follows", (t) => {
  const { say, price } = lines(t);
  const right = Date.now();
  const all = (n: number) => ["okx", "kraken", "binance"].forEach((name) => say(name, "0.1000", `${n}`, "0.1002", `${n}`));
  t.mock.timers.setTime(right + 60_000);
  all(1);
  assert.equal(price(), 0.1001);
  t.mock.timers.setTime(right + 100);
  assert.equal(price(), undefined, "nor does what was heard then count");
  all(2);
  assert.equal(price(), 0.1001);
});
