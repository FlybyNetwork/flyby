import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { blend, exchanges, MARKETS, middle, together, worth } from "../src/exchanges.ts";
import { CLOCKS } from "../src/watch-clock.ts";
import { calm, FRESH_MS, type PriceSource, SILENT_MS } from "../src/prices.ts";

// Both clocks go by the mocked time. A mock of this one would keep a list of its million calls.
performance.now = () => Date.now();
const NAMES = Object.keys(MARKETS);
/** Longer than a market is waited for that says nothing on a coin. */
const ANSWERED = 2500;
const isFuture = (name: string) => !!MARKETS[name]!.isFuture;
const near = (now: number | undefined, wanted: number, by = 1e-9) => assert(now !== undefined && Math.abs(now / wanted - 1) < by, `${now}, not ${wanted}`);
const of = (...prices: number[]) => middle(prices.map((price, at) => ({ price, at })));

test("the two highest and two lowest don't count, and four are too few", () => {
  near(of(1, 100, 100.02, 100.04, 9000)?.price, 100.02);
  near(of(0, 0, 100, 100.02, 100.04, 9000, 9000)?.price, 100.02);
  near(of(100, 100.1, 100, 100.1, 100, 100.1)?.price, 100.05);
  assert.equal(of(100, 100, 100, 100), undefined);
});

test("five or six that disagree are far apart, though only one or two of them make the price", () => {
  near(of(97, 98, 99, 101, 102)?.apart, 101 / 98 - 1);
  near(of(95, 98, 100, 103, 106, 107)?.apart, 106 / 98 - 1);
  near(of(1, 100, 100, 100, 9000)?.apart, 1e-12, 2);
  const price = blend(), said = (prices: number[]) => new Map(prices.map((one, i) => [NAMES[i]!, { price: one, at: 0 }]));
  assert(price(said([100, 100, 100, 100, 100])));
  assert.equal(price(said([97, 98, 99, 101, 102])), undefined);
});

test("a price is as old as the oldest one that it needs", () => {
  const said = [[90, 1], [91, 2], [100, 50], [100.1, 40], [100.2, 60], [110, 3], [111, 4]].map(([price, at]) => ({ price: price!, at: at! }));
  assert.equal(middle(said)?.at, 40);
});

test("no exchange has more markets than are left out at one end", () => {
  const each = Map.groupBy(NAMES, (name) => name.split(" ")[0]);
  assert.equal(each.size, 11);
  assert([...each.values()].every((markets) => markets.length <= 2));
});

/** What USDT is worth after a minute at 0.999, looked at once a second while each that trades in dollars says so much more or less. */
function dollar(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const now = worth();
  const after = (seconds: number, ...off: number[]) => {
    let last: ReturnType<typeof now>;
    for (let i = 0; i < seconds; i++) t.mock.timers.tick(1000), (last = now(off.map((one) => 99.9 * (1 + one)), [100, 100, 100.01, 100, 100]));
    return last && { off: Math.round(1e5 * (last.rate / 0.999 - 1)) / 1e5 + 0, isSure: last.isSure };
  };
  after(60, 0, 0, 0);
  return { now, after };
}
const [SURE, UNSURE] = [true, false].map((isSure) => ({ off: 0, isSure }));

test("what USDT is worth starts once two agree, beside a third that doesn't", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const now = worth(), usdt = [100, 100, 100];
  for (const few of [[], [99.9], [99.9, 99.98], [99.8, 99.9, 100]]) assert.equal(now(few, usdt), undefined, few.join());
  assert.equal(now([99.9, 99.9, 99.9], [100, 100]), undefined, "two in USDT are too few");
  for (const third of [98, 102]) near(worth()([third, 99.9, 99.9], usdt)?.rate, 0.999);
  near(now([99.9, 99.92], usdt)?.rate, 0.9991);
});

test("three heard: what USDT is worth goes towards the middle one, and there is a price while that one agrees", (t) => {
  const { after } = dollar(t);
  for (const off of [0.0006, 0.002, -0.5]) assert.deepEqual(after(600, 0, off, 0), SURE, "one alone counts for nothing");
  assert.deepEqual(after(1, -0.003, 0, 0.003), SURE);
  assert.deepEqual(after(600, 0.0006, 0.0006, 0), { off: 0.00038, isSure: true }, "two take it along slowly");
  assert.deepEqual(after(3600, 0, 0, 0), SURE);
  assert.equal(after(1, 0.002, 0.002, 0)?.isSure, false);
  assert(after(58, 0.002, 0.002, 0));
  assert.equal(after(1, 0.002, 0.002, 0), undefined, "a minute after the middle one agreed");
  after(3600, 0, 0, 0);
  assert.equal(after(1, 0.0031, 0.0031, 0), undefined, "so far away it is plain at once");
});

test("two heard: what USDT is worth goes towards the nearer one, and there is a price while one of them agrees", (t) => {
  const { after } = dollar(t);
  assert.deepEqual(after(600, 0, 0.0006), SURE);
  assert.deepEqual(after(600, 0.0004, -0.0006), SURE, "it lies between them");
  for (const off of [0.0008, 0.05, -0.5]) assert.deepEqual(after(600, 0, off), UNSURE, "one alone takes nothing along, but nobody knows which");
  assert.deepEqual(after(600, 0.0002, 0.0006), { off: 0.00013, isSure: true });
  after(3600, 0, 0, 0);
  assert.deepEqual(after(59, 0.005, -0.005), UNSURE);
  assert.equal(after(1, 0.005, -0.005), undefined, "nobody agrees, though it lies between them");
});

test("one heard: what USDT is worth stands, for as long as that one agrees", (t) => {
  const { after } = dollar(t);
  assert.deepEqual(after(2, 0.0006), SURE, "the others are only missed for a moment");
  assert.deepEqual(after(7200, 0.0006), UNSURE);
  assert.deepEqual(after(59, 0.0008), UNSURE);
  assert.equal(after(1, 0.0008), undefined);
  assert.deepEqual(after(1, 0.0006), UNSURE);
  assert.deepEqual(after(1, 0, 0), SURE);
});

test("none heard: what USDT is worth stands for a minute", (t) => {
  const { now, after } = dollar(t);
  assert.deepEqual(after(2), SURE);
  assert.deepEqual(after(57), UNSURE);
  assert.equal(after(1), undefined);
  assert.deepEqual(after(1, 0, 0, 0), SURE);
  t.mock.timers.tick(60_000);
  assert.equal(now([99.9, 99.9, 99.9], [100, 100]), undefined, "nor do two in USDT say anything");
});

/** Says each second what every market says in dollars, by its usual distance and by who is pushed how far. Returns the last price. */
function market(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const price = blend();
  /** Futures are up to 0.1% below the coin, and exchanges up to 0.02% apart. */
  const usually = (name: string) => 1 + ((NAMES.indexOf(name) % 3) - 1) * 0.0001 - (isFuture(name) ? 0.0009 : 0);
  return (seconds: number, { real = 100, pushed = {} as Record<string, number>, silent = [] as string[] } = {}) => {
    let now: ReturnType<typeof price>;
    for (let i = 0; i < seconds; i++) {
      t.mock.timers.tick(1000);
      now = price(new Map(NAMES.filter((name) => !silent.includes(name)).map((name) => [name, { price: real * usually(name) * (1 + (pushed[name] ?? 0)), at: 0 }])));
    }
    return now?.price;
  };
}

test("the price is that of the coin itself, whoever is heard just now", (t) => {
  const after = market(t);
  near(after(120), 100, 0.0001);
  for (let i = 0; i < NAMES.length; i++) {
    const silent = NAMES.filter((_, j) => (j - i + NAMES.length) % NAMES.length < 11), now = after(1, { silent });
    if (NAMES.filter((name) => !silent.includes(name) && !isFuture(name)).length < 3) assert.equal(now, undefined, "futures alone are none");
    else near(now, 100, 0.0001);
  }
  near(after(1, { real: 103 }), 103, 0.0001);
  assert.equal(after(1, { silent: NAMES.slice(0, 12) }), undefined, "four are too few");
});

test("one exchange that is pushed moves the price no further than the others are apart, however long, nor when it is let go, whoever is missing", (t) => {
  for (const [first, second] of [["bybit", "bybit futures"], ["kraken"], ["coinbase"], ["binance", "binance futures"]] as const) {
    for (const silent of [[], ["bitstamp"], ["bitstamp", "gate", "gate futures"]]) {
      for (const by of [0.001, 0.005, 0.05, -0.05]) {
        const after = market(t), pushed = { [first]: by, ...(second && { [second]: by }) };
        near(after(1, { silent }), 100, 0.0002);
        near(after(1, { pushed, silent }), 100, 0.0002);
        // An hour, over which its usual distance is learned.
        near(after(3600, { pushed, silent }), 100, 0.0002);
        near(after(1, { silent }), 100, 0.0002);
        t.mock.timers.reset();
      }
    }
  }
});

test("while the markets are split there is no price, also at a start, and it is back as soon as they agree", (t) => {
  const half = Object.fromEntries(NAMES.filter((_, i) => i % 4 > 1).map((name) => [name, 0.02]));
  for (const before of [0, 900]) {
    for (const long of [5, 60, 1800]) {
      const after = market(t);
      after(before);
      for (let i = 0; i < long; i++) assert.equal(after(1, { pushed: half }), undefined, `after ${i} of ${long} seconds`);
      near(after(1), 100, 0.0003);
      t.mock.timers.reset();
    }
  }
});

test("if hardly any that are heard are known, the others are learned at once", (t) => {
  const after = market(t), known = ["kraken", "bitstamp", "coinbase", "bitget", "gate"];
  near(after(1, { silent: NAMES.filter((name) => !known.includes(name)) }), 100, 0.0002);
  const pushed = Object.fromEntries(NAMES.filter(isFuture).map((name) => [name, -0.005]));
  near(after(1, { silent: known.slice(1), pushed }), 100, 0.0002);
});

test("usual distances that are wrong by now don't keep the price away while the markets agree", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const price = blend(new Map(NAMES.map((name, i) => [name, { share: i % 4 > 1 ? 1.005 : 1, times: 60 }])));
  const said = (half: number) => price(new Map(NAMES.map((name, i) => [name, { price: i % 4 > 1 ? half : 100, at: 0 }])));
  assert.equal(said(101), undefined);
  near(said(100)?.price, 100);
});

test("two exchanges that jump away with both markets leave no price, and don't wipe what was learned", (t) => {
  const after = market(t);
  const two = Object.fromEntries(NAMES.filter((name) => /^(binance|bybit)/.test(name)).map((name) => [name, 0.004]));
  after(900);
  for (let i = 0; i < 600; i++) assert.equal(after(1, { pushed: two }), undefined, `after ${i} seconds`);
  near(after(1), 100, 0.0002);
});

test("learned from nothing, the price is unsettled for a minute", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  for (const shares of [new Map(), new Map(NAMES.map((name, i) => [name, { share: i % 4 > 1 ? 1.005 : 1, times: 60 }]))]) {
    const price = blend(shares), now = () => (t.mock.timers.tick(1000), price(new Map(NAMES.map((name) => [name, { price: 100, at: 0 }])))!.isUnsettled);
    for (let i = 1; i < 60; i++) assert(now(), `after ${i} seconds`);
    assert(!now());
  }
  const known = blend(new Map(NAMES.map((name) => [name, { share: 1, times: 60 }])));
  assert(!known(new Map(NAMES.map((name) => [name, { price: 100, at: 0 }])))!.isUnsettled, "but not if it was kept");
  const barely = blend(new Map(NAMES.map((name) => [name, { share: 1, times: 5 }])));
  assert(barely(new Map(NAMES.map((name) => [name, { price: 100, at: 0 }])))!.isUnsettled, "or if hardly anything was");
});

test("futures count only while they agree with the markets for the coin itself, and else the price is unsettled", () => {
  const all = (price: number, n: number) => Array.from({ length: n }, () => ({ price, at: 0 }));
  const close = together(all(100, 8), all(99.94, 8))!, far = together(all(100, 8), all(99.92, 8))!;
  near(close.price, 99.97);
  assert.deepEqual([close.isUnsettled, far.price, far.isUnsettled], [false, 100, true]);
  assert.equal(together(all(100, 2), all(100, 8)), undefined, "futures alone are none");
  assert.equal(together(all(100, 4), all(99, 8)), undefined, "and four are too few");
});

test("futures that leave the coin for long never take its price along", (t) => {
  for (const by of [-0.0012, -0.004, 0.02]) {
    const after = market(t), pushed = Object.fromEntries(NAMES.filter(isFuture).map((name) => [name, by]));
    after(900);
    for (let i = 0; i < 5400; i++) near(after(1, { pushed }), 100, 0.0005);
    near(after(1), 100, 0.0005);
    t.mock.timers.reset();
  }
});

/** How many milliseconds the lines are late. */
let late = 0;
let now = () => Date.now();
const then = () => now() - late;
/** What each says when it is asked for its offers, as recorded. */
const binance = (b: string, B: string, a: string, A: string, coin: string) => ({ u: 1, s: `${coin}USDT`, b, B, a, A });
const futures = (b: string, B: string, a: string, A: string, coin: string) => ({ e: "depthUpdate", E: then(), s: `${coin}USDT`, b: [[b, B], ["0.01", "1"]], a: [[a, A], ["9", "1"]] });
const okx = (end: string) => (b: string, B: string, a: string, A: string, coin: string) => ({ arg: { channel: "bbo-tbt", instId: `${coin}-USDT${end}` }, data: [{ asks: [[a, A, "0", "1"]], bids: [[b, B, "0", "2"]], ts: String(then()), seqId: 1 }] });
const bybit = (b: string, B: string, a: string, A: string, coin: string) => ({ topic: `orderbook.1.${coin}USDT`, ts: then(), type: "snapshot", data: { s: `${coin}USDT`, b: [[b, B]], a: [[a, A]], u: 1, seq: 1 } });
const bitget = (instType: string) => (b: string, B: string, a: string, A: string, coin: string) => ({ action: "snapshot", arg: { instType, channel: "books1", instId: `${coin}USDT` }, data: [{ asks: [[a, A]], bids: [[b, B]], ts: String(then()), seq: 1 }], ts: then() });
const gate = (channel: string) => (b: string, B: string, a: string, A: string, coin: string) => ({ time: 1, channel, event: "update", result: { t: then(), u: 1, s: `${coin}_USDT`, b, B: Number(B), a, A: Number(A) } });
const says: Record<string, (bid: string, bids: string, ask: string, asks: string, coin: string) => object> = {
  binance,
  "binance futures": futures,
  okx: okx(""),
  "okx futures": okx("-SWAP"),
  bybit,
  "bybit futures": bybit,
  bitget: bitget("SPOT"),
  "bitget futures": bitget("USDT-FUTURES"),
  gate: gate("spot.book_ticker"),
  "gate futures": gate("futures.book_ticker"),
  kraken: (b, B, a, A, coin) => ({ channel: "ticker", type: "update", data: [{ symbol: `${coin}/USD`, bid: Number(b), bid_qty: Number(B), ask: Number(a), ask_qty: Number(A), timestamp: new Date(then()).toISOString() }] }),
  bitstamp: (b, B, a, A, coin) => ({ event: "data", channel: `order_book_${coin.toLowerCase()}usd`, data: { timestamp: "1", microtimestamp: String(1000 * then()), bids: [[b, B], ["0.01", "1"]], asks: [[a, A]] } }),
  coinbase: (b, B, a, A, coin) => ({ channel: "ticker", timestamp: new Date(then()).toISOString(), sequence_num: 0, events: [{ type: "update", tickers: [{ type: "ticker", product_id: `${coin}-USD`, best_bid: b, best_bid_quantity: B, best_ask: a, best_ask_quantity: A }] }] }),
  hyperliquid: (b, B, a, A, coin) => ({ channel: "bbo", data: { coin, time: then(), bbo: [{ px: b, sz: B, n: 1 }, { px: a, sz: A, n: 1 }] } }),
  lighter: (b, B, a, A, s) => ({ channel: "ticker:119", ticker: { s, a: { price: a, size: A }, b: { price: b, size: B } }, timestamp: then(), type: "update/ticker" }),
  aster: futures,
};

/** Bitcoin, XLM and what else is asked for, each heard once a second or as a test says. */
function lines(t: TestContext, coins = ["BTC", "XLM"], file?: string, on: (socket: { url: string; close(): void }, text: string) => void = () => {}) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
  t.after(() => void (late = 0));
  // Nobody says what time it is, unless a test does.
  t.mock.method(globalThis, "fetch", async () => Promise.reject(new Error("away")));
  type Mine = Partial<WebSocket> & { url: string; sent: string[] };
  const sockets: Mine[] = [];
  t.mock.property(globalThis, "WebSocket", class {
    sent: string[] = [];
    url: string;
    readyState = 1;
    constructor(url: string) {
      this.url = url;
      sockets.push(this as never);
    }
    send(text: string) { this.sent.push(text); on(this as never, text); }
    close() {}
  } as never);
  let all = exchanges(coins, file, assert.ifError);
  t.after(() => all.stop());
  /** Two markets of one exchange can have the same address, and are opened in the order of the list. */
  const to = (name: string) => {
    const url = MARKETS[name]!.url, twins = NAMES.filter((one) => MARKETS[one]!.url === url);
    const those = sockets.filter((one) => one.url === url);
    return those.at(twins.indexOf(name) - twins.length)!;
  };
  const hear = (name: string, message: unknown) => to(name).onmessage!.call(null as never, { data: typeof message === "string" ? message : JSON.stringify(message) } as MessageEvent);
  const say = (name: string, bid: string, bids: string, ask: string, asks: string, coin = "XLM") => hear(name, says[name]!(bid, bids, ask, asks, coin));
  const price = (coin = "XLM") => { const now = all.of(coin).latest()?.price; return now && Math.round(now * 1e6) / 1e6; };
  let n = 0;
  /** Those say what Bitcoin costs in dollars, and three what it costs in USDT, and it is looked at. */
  const rate = (worth: number, names = ["kraken", "coinbase"]) => {
    n++;
    for (const name of ["binance", "bybit", "gate"]) say(name, "48000", `${n}`, "48000", "1", "BTC");
    for (const name of names) say(name, String(48000 * worth), `${n}`, String(48000 * worth), "1", "BTC");
    t.mock.timers.tick(1000);
  };
  const again = async (now: number) => {
    await all.stop();
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now });
    all = exchanges(coins, file, assert.ifError);
  };
  const five = ["binance", "kraken", "bybit", "gate", "coinbase"];
  return { sockets, to, hear, say, price, rate, again, five, get all() { return all; }, latest: () => all.of("XLM").latest() };
}

test("each market is asked for each coin and understood, and how much is on offer moves nothing", (t) => {
  const all = lines(t), { sockets, to, say } = all;
  assert.equal(sockets.length, NAMES.length);
  for (const name of NAMES) to(name).onopen!.call(null as never, {} as Event);
  t.mock.timers.tick(500), t.mock.timers.tick(500);
  for (const name of NAMES) {
    assert.equal(to(name).sent.length, name === "coinbase" ? 2 : 1, `${name} has not answered yet`);
    say(name, "48000", "300", "48002", "100", "BTC");
    assert.deepEqual([all.all.heard("BTC"), all.all.heard("XLM")], [1, 0], name);
    say(name, "0.1000", "300", "0.1002", "100");
    assert.equal(all.all.heard("XLM"), 1, name);
    for (const wrong of [["0.1000", "0", "0.1002", "100"], ["0.1000", "300", "0.1002", "0"], ["0.1003", "300", "0.1002", "100"]] as const) {
      say(name, wrong[0], wrong[1], wrong[2], wrong[3]);
      assert.equal(all.all.heard("XLM"), 0, `${name} without a side`);
    }
    say(name, "48000", "0", "48002", "0", "BTC");
  }
  for (let i = 0; i < 14; i++) t.mock.timers.tick(1000);
  assert.deepEqual(["okx", "bybit"].map((name) => to(name).sent.at(-1)), ["ping", '{"op":"ping"}']);
});

test("nobody is asked faster than it takes, and a coin that a market hangs up on is not asked of it again", (t) => {
  const asked = new Map<object, number[]>(), ended = new Set<object>();
  const coins = ["BTC", "XLM", "ETH", "TRX", "SOL", "XRP"];
  const { sockets, to, say } = lines(t, coins, undefined, (socket, text) => {
    const times = asked.get(socket) ?? [];
    asked.set(socket, [...times, Date.now()]);
    // As these two do.
    const isTooFast = socket.url === MARKETS.binance!.url && times.filter((at) => Date.now() - at < 1000).length >= 5;
    const isUnknown = socket.url === MARKETS.hyperliquid!.url && text.includes("TRX");
    if (isTooFast || isUnknown) ended.add(socket), queueMicrotask(() => (socket as unknown as WebSocket).onclose!({} as CloseEvent));
  });
  const opened = new Set<object>();
  const open = () => { for (const one of sockets) if (!opened.has(one)) opened.add(one), one.onopen!.call(null as never, {} as Event); };
  return (async () => {
    for (let ms = 0; ms < 20_000; ms += 100) {
      open();
      for (const name of ["binance", "hyperliquid"]) if (!ended.has(to(name))) say(name, "48000", String(ms), "48002", "1", "BTC");
      t.mock.timers.tick(100);
      await Promise.resolve();
    }
    const of = (name: string) => sockets.filter(({ url }) => url === MARKETS[name]!.url).length;
    assert.deepEqual([of("binance"), of("hyperliquid")], [1, 3]);
    assert.deepEqual(to("binance").sent.map((text) => JSON.parse(text).params[0]), coins.map((coin) => `${coin.toLowerCase()}usdt@bookTicker`));
    assert.deepEqual(to("hyperliquid").sent.filter((text) => text.includes("bbo")).map((text) => JSON.parse(text).subscription.coin), coins.filter((coin) => coin !== "TRX"));
  })();
});

/** All markets say both coins ten times a second for so long, by their usual distances. Gives back the last prices of both. */
function world(t: TestContext) {
  const { say, all } = lines(t);
  let n = 0;
  const usually = (name: string) => 1 + ((NAMES.indexOf(name) % 3) - 1) * 0.0001 - (isFuture(name) ? 0.0005 : 0);
  const [btc, xlm] = ["BTC", "XLM"].map((coin) => calm(all.of(coin)));
  return (seconds: number, { usdt = 1, silent = [] as string[], pushed = {} as Record<string, number>, coins = ["BTC", "XLM"], look = undefined as ((second: number, one: ReturnType<PriceSource["latest"]>) => void) | undefined } = {}) => {
    for (let i = 0; i < seconds; i++) {
      n++;
      for (const name of NAMES) {
        if (silent.includes(name)) continue;
        for (const [coin, real] of [["BTC", 48000], ["XLM", 0.1]] as const) {
          const price = String((real * usually(name) * (1 + (coins.includes(coin) ? pushed[name] ?? 0 : 0))) / (MARKETS[name]!.inDollars ? 1 : usdt));
          say(name, price, `${n}`, price, "1", coin);
        }
      }
      btc!.latest();
      const now = xlm!.latest();
      look?.(i, now);
      if (i < seconds - 1) t.mock.timers.tick(1000);
    }
    const now = [btc!.latest(), xlm!.latest()];
    t.mock.timers.tick(1000);
    return now;
  };
}

for (const pushed of [["kraken"], ["binance", "binance futures"], ["coinbase"]]) {
  for (const silent of [[], ["bitstamp"]]) {
    for (const by of [0.0006, -0.02]) {
      test(`Bitcoin pushed by ${by} at ${pushed[0]} alone moves neither it nor XLM, with ${silent[0] ?? "nobody"} missing`, (t) => {
        const after = world(t);
        after(60);
        const now = after(900, { silent, pushed: Object.fromEntries(pushed.map((name) => [name, by])), coins: ["BTC"] });
        near(now[0]?.price, 48000, 0.0002);
        near(now[1]?.price, 0.1, 0.0001);
        assert.equal(now[1]!.isUnsettled, silent.length > 0 && by < -0.0007 && !pushed.includes("binance"), "of two that disagree nobody knows which is right");
      });
    }
  }
}

test("Bitcoin pushed for ten seconds at two exchanges that trade it in dollars moves XLM by no more than 0.005%", (t) => {
  const after = world(t);
  const before = after(60)[1]!.price;
  const pushed = { kraken: 0.02, coinbase: 0.02 };
  assert.equal(after(10, { pushed, coins: ["BTC"] })[1], undefined);
  near(after(1)[1]?.price, before, 0.00006);
});

for (const usdt of [0.998, 0.992, 0.98]) {
  for (const silent of [[], ["coinbase"], ["coinbase", "kraken"], ["coinbase", "kraken", "bitstamp"]]) {
    test(`USDT that falls to ${usdt} leaves no wrong price that seems settled, and none after a minute, with ${silent.length} missing that trade in dollars`, (t) => {
      const after = world(t);
      after(60);
      after(300, { usdt, silent, look: (second, now) => {
        if (!now) return;
        assert(now.isUnsettled, `settled after ${second} seconds`);
        assert(second < 60, `a price after ${second} seconds`);
        assert(usdt > 0.997 || silent.length > 1, "it is plain at once if two say so");
      } });
    });
  }
}

for (const [usdt, minutes] of [[0.995, 21], [0.98, 71]] as const) {
  test(`a price is back ${minutes} minutes after USDT fell to ${usdt}, and it is right`, (t) => {
    const after = world(t);
    after(60);
    let first = 0;
    after(60 * minutes + 900, { usdt, look: (second, now) => {
      if (second < 60 || !now) return;
      first ||= second;
      near(now.price, 0.1, 0.0009);
    } });
    near(first / 60, minutes, 0.04);
  });
}

test("what comes late counts as old, as much as it is later than usual", (t) => {
  const { say, latest, rate } = lines(t);
  let n = 0;
  const all = (price: string) => { n++; for (const name of NAMES) say(name, price, `${n}`, price, "1"); };
  late = 60;
  rate(1);
  for (let i = 0; i < 20; i++) all("0.1"), t.mock.timers.tick(100);
  all("0.1");
  assert.equal(latest()!.at, Date.now(), "every one has some way to go");
  // The network stood still, and brings all of it at once.
  t.mock.timers.tick(3000);
  late = 3060;
  all("0.2");
  assert.equal(latest(), undefined);
  late = 360;
  all("0.2");
  near(Date.now() - latest()!.at, 300, 0.02);
  late = 60;
  all("0.2");
  assert.deepEqual([latest()!.at, Math.round(1e6 * latest()!.price)], [Date.now(), 200_000]);
});

test("what comes late still counts as old on a new line, and a computer that slept is on time again", (t) => {
  const { say, latest, rate, to } = lines(t);
  let n = 0;
  const all = () => { n++; for (const name of NAMES) say(name, "0.1", `${n}`, "0.1", "1"), say(name, "48000", `${n}`, "48000", "1", "BTC"); };
  const anew = () => { for (const name of NAMES) to(name).onclose!.call(null as never, {} as CloseEvent); t.mock.timers.tick(1000); };
  rate(1);
  for (let i = 0; i < 20; i++) all(), t.mock.timers.tick(100);
  late = 3000;
  anew();
  for (let i = 0; i < 600; i++) all(), assert.equal(latest(), undefined), t.mock.timers.tick(100);
  // Its clock for waits stood still meanwhile, so all seems to come an hour too early.
  late = -3_600_000;
  anew();
  for (let i = 0; i < 20; i++) all(), t.mock.timers.tick(100);
  all();
  near(latest()?.price, 0.1);
});

/** All say both coins ten times a second, and servers say what time it is there. The clock for waits is `ahead` here and the time of day
 * is `off`, and what comes is `slow`. Gives back how old a price is taken for, in all its looks from `after` seconds on. */
function clocks(t: TestContext) {
  const it = { isSilent: false, every: 1, asks: 100, ahead: 0, off: 0, slow: 0, one: {} as Record<string, number>, wrong: {} as Record<string, number>, gone: [] as string[] };
  const all = lines(t), told: number[] = [];
  let n = 0;
  const [right, before] = [Date.now, [now, performance.now] as const];
  now = right;
  // Mocks would keep a list of all calls.
  Date.now = () => right() + it.off;
  performance.now = () => right() + it.ahead;
  t.after(() => void ([now, performance.now] = before, Date.now = right));
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (it.gone.includes(url)) throw new Error("away");
    await new Promise((done) => setTimeout(done, it.asks));
    const time = right() + (it.wrong[url] ?? 0);
    // The question is given up after half a second.
    await new Promise((done) => setTimeout(done, Math.min(400, 100 + it.slow)));
    if (it.slow > 300) throw new Error("too late");
    return { json: async () => ({ serverTime: time, data: [{ ts: `${time}` }], time, iso: new Date(time).toISOString() }) };
  });
  const pass = async (seconds: number, after = 0, each = () => {}) => {
    told.length = 0;
    for (let i = 0; i < seconds * 10; i++) {
      n++;
      if (!it.isSilent && i % it.every === 0) for (const name of NAMES) late = 60 + it.slow + (it.one[name] ?? 0), all.say(name, "48000", `${n}`, "48000", "1", "BTC"), all.say(name, "0.1", `${n}`, "0.1", "1");
      const now = all.latest();
      if (i >= after * 10) told.push(now ? Date.now() - now.at : NaN);
      each();
      t.mock.timers.tick(100);
      for (let k = 0; k < 12; k++) await Promise.resolve();
    }
    return [...told];
  };
  const anew = () => { for (const name of NAMES) all.to(name).onclose!.call(null as never, {} as CloseEvent); };
  return { it, pass, anew, all };
}
const URLS = Object.keys(CLOCKS);

for (const by of [600, 2900, 60_000, 300_000, -600, -2900, -60_000, -300_000]) {
  test(`three seconds after this computer's clock jumped by ${by} ms there are prices again, also with new lines and if two of the servers are away`, async (t) => {
    const { it, pass, anew } = clocks(t);
    await pass(15);
    for (const isNew of [false, true]) {
      it.ahead += by;
      if (isNew) anew(), it.gone = URLS.slice(2);
      const ages = await pass(20, 3);
      assert(ages.every((age) => Math.abs(age) <= 200), `${[...new Set(ages)]}`);
    }
  });
}

test("a network that is late is not taken for a jump, however late, for how long, and with new lines", async (t) => {
  const { it, pass, anew } = clocks(t);
  await pass(15);
  for (const slow of [450, 900, 2900, 60_000]) {
    for (const isNew of [false, true]) {
      it.slow = slow;
      if (isNew) anew();
      assert((await pass(60, 1)).every((age) => !(age < slow - 10)), `${slow} ms`);
    }
    it.slow = 0;
    assert((await pass(20, 3)).every((age) => age <= 200));
  }
  // A little late, it is as old as it is.
  it.slow = 250;
  assert((await pass(30, 1)).every((age) => age > 200 && age < 300));
});

test("lines that stay late stay so for an hour", async (t) => {
  const { it, pass } = clocks(t);
  await pass(15);
  [it.slow, it.every] = [900, 5];
  assert((await pass(3600, 1)).every((age) => Number.isNaN(age)));
});

for (const gain of [2, -2]) {
  test(`prices go on for an hour on a clock that gains ${gain} ms in 100, and whose time of day is set right by half a second every 32 s`, async (t) => {
    const { it, pass } = clocks(t);
    await pass(15);
    let ticks = 0;
    it.every = 3;
    const ages = await pass(3600, 15, () => { it.ahead += gain, it.off = ++ticks % 320 ? it.off + gain : 0; });
    // Offers come every 300 ms, and after each correction those from before don't count.
    let missed = 0;
    for (const age of ages) assert((missed = age <= 300 ? 0 : missed + 1) <= 3);
    // What is late then is still late, though no server answers in time.
    it.slow = 900;
    assert((await pass(30, 1, () => void (it.ahead += gain))).every((age) => Number.isNaN(age)));
  });
}

test("one exchange that is late is left out before the others' price comes too late to land", async (t) => {
  const { it, pass, all } = clocks(t);
  await pass(15);
  for (const name of ["okx", "bybit", "kraken"]) {
    for (const by of [250, 390, 410, 480, 700, 3000]) {
      it.one = { [name]: by, [`${name} futures`]: by };
      const ages = await pass(5);
      for (const land of [30, 60, 100]) assert(ages.every((age) => age + land <= SILENT_MS), `${name} ${by} ms late`);
      assert.equal(all.all.heard("BTC"), by < FRESH_MS ? 16 : name === "kraken" ? 15 : 14, "who is late isn't counted as heard");
    }
    // Nobody can tell it from a wrong clock there, so it stays out.
    await pass(600);
    assert.equal(all.all.heard("BTC"), name === "kraken" ? 15 : 14);
    it.one = {};
    await pass(1);
    assert.equal(all.all.heard("BTC"), 16);
  }
});

test("an exchange whose clock is ahead for a while counts again once it is right, also if that is how a line begins", async (t) => {
  const { it, pass, anew, all } = clocks(t);
  await pass(15);
  for (const by of [-5000, -600_000]) {
    for (const isNew of [false, true]) {
      it.one = { kraken: by };
      if (isNew) anew();
      await pass(2);
      assert.equal(all.all.heard("BTC"), NAMES.length - (isNew ? 1 : 0), "for some seconds it counts with what it said before");
      it.one = {};
      await pass(1);
      assert.equal(all.all.heard("BTC"), NAMES.length);
    }
  }
  // Set back, it looks like one that is late, and is missing.
  it.one = { kraken: 5000 };
  await pass(5);
  assert.equal(all.all.heard("BTC"), NAMES.length - 1);
});

test("while no server says what time it is, a clock that falls behind stops nothing, and is made up for once they do", async (t) => {
  const { it, pass } = clocks(t);
  await pass(15);
  it.gone = URLS;
  await pass(5);
  it.ahead -= 2900;
  assert((await pass(60, 5)).every((age) => age <= 200));
  it.gone = [];
  // Nor is a jump taken for a clock that goes on falling behind.
  it.ahead -= 2900;
  await pass(3);
  it.gone = URLS;
  assert((await pass(60, 5)).every((age) => age <= 200));
  it.gone = [];
  assert((await pass(60, 5)).every((age) => age <= 200));
});

test("a jump before two servers ever answered is made up for once they do", async (t) => {
  for (const some of [[], URLS.slice(0, 1)]) await t.test(`${some.length} answered`, async (t) => {
    const { it, pass, anew } = clocks(t);
    it.gone = URLS.filter((url) => !some.includes(url));
    await pass(15);
    it.ahead += 2900;
    assert((await pass(20, 1)).every((age) => Number.isNaN(age)));
    it.gone = some;
    assert((await pass(20, 3)).every((age) => age <= 200));
    anew();
    assert((await pass(20, 3)).every((age) => age <= 200));
  });
});

test("other servers than before are no reason to take what is late for the usual", async (t) => {
  const { it, pass } = clocks(t);
  it.gone = URLS.slice(2);
  await pass(15);
  it.gone = URLS;
  await pass(5);
  [it.gone, it.one] = [URLS.slice(0, 2), Object.fromEntries(NAMES.map((name) => [name, 3000]))];
  assert((await pass(30, 1)).every((age) => Number.isNaN(age) || age > 2900));
});

test("a clock that was slow and is right again stops no price while no server answers", async (t) => {
  const { it, pass } = clocks(t);
  await pass(15);
  await pass(10, 0, () => void (it.ahead -= 1.5));
  it.gone = URLS;
  assert((await pass(600, 1)).every((age) => age < FRESH_MS));
});

test("of a question that is quicker and an answer that is slower, the clock is only taken to have moved by the smaller part", async (t) => {
  const { it, pass } = clocks(t);
  it.asks = 200;
  await pass(15);
  [it.asks, it.slow] = [100, 200];
  assert((await pass(10, 1)).every((age) => age > 90));
});

test("one server that sets its clock is not believed, nor a jump while the network is late", async (t) => {
  const { it, pass } = clocks(t);
  await pass(15);
  for (const wrong of [-5000, 5000]) {
    it.wrong = { [URLS[0]!]: wrong };
    const ages = await pass(30);
    assert(ages.every((age) => age <= 100), `${ages}`);
  }
  [it.ahead, it.slow] = [2900, 2900];
  assert((await pass(30, 1)).every((age) => Number.isNaN(age)));
  it.slow = 0;
  assert((await pass(20, 3)).every((age) => age <= 200));
});

test("one message with a wrong time costs its market no more than a moment", (t) => {
  const { say, latest, rate } = lines(t);
  let n = 0;
  const all = () => { n++; for (const name of NAMES) say(name, "0.1", `${n}`, "0.1", "1"); };
  rate(1);
  for (let i = 0; i < 10; i++) all(), t.mock.timers.tick(100);
  late = -5000;
  all();
  late = 0;
  for (let i = 0; i < 10; i++) t.mock.timers.tick(100), all();
  near(Date.now() - latest()!.at, 100, 0.02);
});

test("those that stall while Bitcoin falls don't take the price along, as only what is new says what a dollar is", (t) => {
  const { say, all } = lines(t);
  const xlm = all.of("XLM");
  let n = 0;
  for (let ms = 0; ms < 70_000; ms += 100) {
    n++;
    const isFalling = ms >= 65_000, coin = isFalling ? 48000 * (1 - Math.min(1, (ms - 65_000) / 1000) * 0.005) : 48000;
    for (const name of NAMES) {
      if (isFalling && ms < 68_000 && ["kraken", "coinbase"].includes(name)) continue;
      say(name, String(coin), `${n}`, String(coin), "1", "BTC"), say(name, "0.1", `${n}`, "0.1", "1");
    }
    if (ms > 100) assert(xlm.latest(), `after ${ms} ms`);
    t.mock.timers.tick(100);
  }
});

test("a word that is no offer doesn't make an old one fresh", (t) => {
  const { say, hear, price, rate, five } = lines(t);
  rate(1);
  for (const name of five) say(name, "0.1", "7", "0.1", "7");
  assert.equal(price(), 0.1);
  for (let i = 0; i < 20; i++) {
    t.mock.timers.tick(500);
    hear("binance", { result: null, id: 1 }), hear("bybit", { op: "pong", success: true }), hear("gate", { channel: "spot.pong", event: "", result: null });
    hear("kraken", { channel: "heartbeat" }), hear("coinbase", { channel: "heartbeats", timestamp: new Date().toISOString(), events: [{ heartbeat_counter: i }] });
    assert.equal(price(), undefined);
  }
});

test("fewer than half of the markets that a coin has are few, and of all 16 if it is traded everywhere", (t) => {
  const { all, say } = lines(t, ["BTC", "XLM", "TRX"]);
  let n = 0;
  const few = (coin: string, names: string[]) => {
    n++, t.mock.timers.tick(4000);
    for (const name of names) say(name, "0.1", `${n}`, "0.1", "1", coin);
    return all.isFew(coin, coin !== "TRX");
  };
  assert.deepEqual([few("XLM", NAMES.slice(0, 7)), few("XLM", NAMES.slice(0, 8)), few("XLM", [])], [true, false, true]);
  assert.deepEqual([few("TRX", []), few("TRX", NAMES.slice(0, 6)), few("TRX", NAMES.slice(0, 3)), few("TRX", NAMES.slice(0, 2))], [false, false, false, true]);
});

test("a coin with USD in its name is told from the pair", (t) => {
  const { say, price, rate, five } = lines(t, ["BTC", "PYUSD", "USDC"]);
  rate(1);
  for (const coin of ["PYUSD", "USDC"]) for (const name of five) say(name, "0.9998", "1", "1.0000", "1", coin);
  assert.deepEqual([price("PYUSD"), price("USDC")], [0.9999, 0.9999]);
});

test("a coin is asked for again after a line that ended for other reasons, and an hour after it was refused", (t) => {
  const { sockets, to, say } = lines(t);
  const asks = () => to("kraken").sent.filter((text) => text.includes("XLM")).length;
  const open = () => { to("kraken").onopen!.call(null as never, {} as Event), say("kraken", "48000", "1", "48000", "1", "BTC"); };
  const end = () => (to("kraken").onclose!.call(null as never, {} as CloseEvent), t.mock.timers.tick(1000));
  // Nothing at all is heard on it, so it ends right after XLM was asked for in Bitcoin's place.
  for (let i = 0; i < 3; i++) {
    to("kraken").onopen!.call(null as never, {} as Event);
    for (let k = 0; k < 5; k++) t.mock.timers.tick(500);
    assert.equal(asks(), 1);
    end();
  }
  // It ends long after it was asked, and then doesn't open at all.
  open(), t.mock.timers.tick(ANSWERED), t.mock.timers.tick(ANSWERED), t.mock.timers.tick(ANSWERED);
  assert.equal(asks(), 1);
  end(), end(), end();
  for (const asked of [1, 1, 0]) {
    open(), t.mock.timers.tick(500), t.mock.timers.tick(500), t.mock.timers.tick(500), t.mock.timers.tick(500), t.mock.timers.tick(100);
    assert.equal(asks(), asked);
    end();
  }
  const before = sockets.length;
  t.mock.timers.tick(3_600_000);
  assert(sockets.length > before);
  open(), t.mock.timers.tick(500), t.mock.timers.tick(500), t.mock.timers.tick(500), t.mock.timers.tick(500);
  assert.equal(asks(), 1);
});

test("a coin is asked for again at once if nothing was heard on the lines, or if most of them end", (t) => {
  const { to, say } = lines(t);
  let n = 0;
  for (const isHeard of [false, true, true]) {
    for (let i = 0; i < 3; i++) {
      n++;
      for (const name of NAMES) {
        to(name).onopen!.call(null as never, {} as Event);
        if (isHeard) say(name, "48000", `${n}`, "48000", "1", "BTC");
      }
      for (let k = 0; k < (isHeard ? 1 : 5); k++) t.mock.timers.tick(500);
      assert.deepEqual(NAMES.filter((name) => !to(name).sent.some((text) => /xlm|119/i.test(text))), [], isHeard ? "Bitcoin was heard" : "nothing was heard");
      for (const name of NAMES) to(name).onclose!.call(null as never, {} as CloseEvent);
      t.mock.timers.tick(1000);
    }
  }
});

test("a coin that a market answers after all costs it no new line an hour later", (t) => {
  const { sockets, to, say } = lines(t);
  const open = () => { to("kraken").onopen!.call(null as never, {} as Event), say("kraken", "48000", `${sockets.length}`, "48000", "1", "BTC"); };
  open(), t.mock.timers.tick(500), t.mock.timers.tick(500);
  to("kraken").onclose!.call(null as never, {} as CloseEvent), t.mock.timers.tick(1000);
  open(), t.mock.timers.tick(500), say("kraken", "0.1", "1", "0.1", "1");
  const mine = to("kraken");
  for (let s = 0; s < 3700; s++) t.mock.timers.tick(1000), say("kraken", "48000", `${s}`, "48000", "1", "BTC");
  assert.equal(to("kraken"), mine);
});

test("a coin that nothing is heard of for a minute is asked for again on the same line", (t) => {
  const { to, say } = lines(t);
  const asks = () => to("kraken").sent.filter((text) => text.includes("XLM")).length;
  to("kraken").onopen!.call(null as never, {} as Event);
  const pass = (seconds: number, hasXlm: boolean) => {
    for (let s = 0; s < 2 * seconds; s++) {
      say("kraken", "48000", `${s + 1}`, "48000", "1", "BTC");
      if (hasXlm) say("kraken", "0.1", `${s + 1}`, "0.1", "1");
      t.mock.timers.tick(500);
    }
  };
  pass(200, true);
  assert.equal(asks(), 1);
  pass(125, false);
  assert(asks() > 1);
});

test("there is no price until two exchanges say what Bitcoin costs in dollars and agree", (t) => {
  const { say, price, rate, five } = lines(t);
  let n = 0;
  const all = () => { n++; for (const name of five) { const now = MARKETS[name]!.inDollars ? "0.0990" : "0.1000"; say(name, now, `${n}`, now, "1"); } };
  all();
  t.mock.timers.tick(1000);
  all();
  assert.equal(price(), undefined, "none");
  rate(0.99, ["kraken"]);
  all();
  assert.equal(price(), undefined, "one");
  rate(0.97, ["coinbase"]);
  all();
  assert.equal(price(), undefined, "two that disagree");
  rate(0.99);
  all();
  assert.equal(price(), 0.099, "in dollars");
});

test("what was learned is kept over a restart, for a day", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  const file = join(dir, "usual-prices.json");
  const { say, price, rate, again, five } = lines(t, ["BTC", "XLM"], file);
  let n = 0;
  // Two of them come to be so far above the others that nobody could start with it.
  const all = (above: number) => { n++; for (const name of five) { const now = String(name === "binance" || name === "bybit" ? 0.1 * (1 + above) : 0.1); say(name, now, `${n}`, now, "1"); } return price(); };
  for (let minute = 0; minute < 11; minute++) {
    for (let i = 0; i < 61; i++) rate(1), all(minute ? 0.0025 : 0);
    await again(Date.now());
  }
  const kept = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(kept.XLM.shares.length, 5);
  for (const [name, old, isKept] of [["an hour", 3_600_000, true], ["over a day", 90_000_000, false]] as const) {
    await again(kept.XLM.at + old);
    assert.equal(all(0.0025), undefined, `${name}, and nobody says what USDT is worth`);
    rate(1);
    const now = all(0.0025);
    if (isKept) near(now, 0.1, 0.0005);
    else assert.equal(now, undefined, name);
  }
  // What changed meanwhile is learned in a minute or two, not in ten.
  const above = ({ XLM }: typeof kept) => XLM.shares.find(([name]: [string]) => name === "binance")[1] - 1;
  writeFileSync(file, JSON.stringify(kept));
  await again(kept.XLM.at);
  for (let i = 0; i < 61; i++) rate(1), all(0);
  await again(Date.now());
  assert.ok(above(JSON.parse(readFileSync(file, "utf8"))) < above(kept) * 0.6, "half of it is gone after a minute");
  // Bitcoin's price says nothing of how old XLM's distances are.
  writeFileSync(file, JSON.stringify(kept));
  await again(kept.XLM.at);
  for (let i = 0; i < 61; i++) { for (const name of five) say(name, "48000", `${i + 1}`, "48000", "1", "BTC"); price("BTC"), t.mock.timers.tick(1000); }
  await again(kept.XLM.at + 86_420_000);
  const now = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual([now.XLM.at, now.BTC.at > kept.XLM.at + 50_000], [kept.XLM.at, true]);
  rate(1);
  assert.equal(all(0.0025), undefined);
  writeFileSync(file, "{");
  await again(kept.XLM.at);
  rate(1);
  assert.equal(all(0.0025), undefined);
  assert.equal(all(0), 0.1);
  rmSync(dir, { recursive: true });
});

test("offers stand while the exchange is heard, a minute at most, and end with the line", (t) => {
  const { sockets, hear, say, price, to, rate, five } = lines(t);
  rate(1);
  const all = (sizes: string) => { for (const name of five) say(name, "0.1000", sizes, "0.1002", sizes); };
  const quiet = () => { for (const name of five) say(name, "48000", String(Date.now()), "48002", "1", "BTC"); };
  all("1");
  for (const odd of ["<html>", "null", "7", "{}"]) hear("binance", odd);
  for (let i = 0; i < 59; i++) t.mock.timers.tick(1000), quiet();
  assert.equal(price(), 0.1001);
  // The same offers again are no news.
  all("1");
  t.mock.timers.tick(1000);
  quiet();
  assert.equal(price(), undefined, "a minute without a change");
  all("2");
  assert.equal(price(), 0.1001);
  const before = sockets.length;
  to("kraken").onclose!.call(null as never, {} as CloseEvent);
  assert.equal(price(), undefined, "one line is gone, and four are too few");
  t.mock.timers.tick(1000);
  assert.equal(sockets.length, before + 1);
  quiet();
  assert.equal(price(), undefined, "a new line starts from nothing");
  say("kraken", "0.1000", "2", "0.1002", "2");
  assert.equal(price(), 0.1001);
});

test("a line that stays open without an offer is opened anew", (t) => {
  const { sockets, hear, say, five, all } = lines(t);
  for (const name of five) say(name, "0.1000", "1", "0.1002", "1");
  t.mock.timers.tick(2999);
  assert.equal(all.heard("XLM"), 5);
  t.mock.timers.tick(1);
  assert.equal(all.heard("XLM"), 0);
  t.mock.timers.tick(5000);
  say("kraken", "0.1000", "1", "0.1002", "1");
  hear("coinbase", { channel: "heartbeats", events: [] });
  t.mock.timers.tick(2000);
  assert.equal(sockets.length, 2 * NAMES.length - 1, "all but the one with an offer since");
});

test("when most lines stall at once their old prices are not told as new, whoever goes on", (t) => {
  const { say, latest, rate } = lines(t);
  rate(1);
  let n = 0;
  const from = (names: string[], price: string) => { n++; for (const name of names) say(name, price, `${n}`, price, "1"); };
  from(NAMES, "0.1");
  const at = Date.now();
  assert.equal(latest()!.at, at);
  const live = ["kraken", "coinbase"];
  for (let ms = 50; ms < 3000; ms += 50) {
    t.mock.timers.tick(50);
    from(live, "0.101");
    const now = latest();
    if (ms < SILENT_MS) assert.equal(now!.at, at, `after ${ms} ms`);
    else assert.equal(now, undefined, `after ${ms} ms`);
  }
  from(NAMES, "0.101");
  assert.deepEqual([latest()!.at, Math.round(latest()!.price * 1e6)], [Date.now(), 101_000]);
});

test("a price that needs an older offer than the last one did leaves the last one standing, with its own time", (t) => {
  const { say, rate, latest, five } = lines(t);
  rate(1);
  let n = 0;
  const each = (...prices: string[]) => { n++; prices.forEach((price, i) => say([...five, "okx"][i]!, price, `${n}`, price, "1")); };
  each("0.1", "0.1", "0.1", "0.1", "0.1", "0.1");
  t.mock.timers.tick(100);
  assert(latest());
  // The first two are outside, and only the last four are heard from here on.
  each("0.09995", "0.10005", "0.1", "0.1", "0.1", "0.1");
  t.mock.timers.tick(300);
  const others = (...prices: string[]) => { n++; prices.forEach((price, i) => say([...five, "okx"][i + 2]!, price, `${n}`, price, "1")); };
  others("0.1", "0.1", "0.1", "0.1");
  const told = latest()!;
  assert.equal(told.at, Date.now());
  t.mock.timers.tick(20);
  others("0.0999", "0.0999", "0.1001", "0.1001");
  assert.deepEqual(latest(), told);
  t.mock.timers.tick(20);
  each("0.1001", "0.1001", "0.1001", "0.1001", "0.1001", "0.1001");
  assert.deepEqual([latest()!.at, Math.round(1e6 * latest()!.price)], [Date.now(), 100_100]);
});

for (const [back, isLonger] of [[600, false], [3000, false], [3000, true], [6000, true]] as const) {
  test(`what was heard before this computer's clock was set back by ${back} ms never looks new again${isLonger ? ", also if nothing is heard for longer" : ""}`, async (t) => {
    const { it, pass } = clocks(t);
    await pass(15);
    // The lines say nothing until the clock is there again, or for longer.
    [it.off, it.isSilent] = [-back, true];
    assert((await pass(back / 1000)).every(Number.isNaN));
    if (isLonger) assert((await pass(2)).every(Number.isNaN));
    // What was posted before doesn't come back with their first new word either, though that is a little late and so seems older.
    it.isSilent = false;
    for (const name of NAMES) it.one[name] = 200;
    const ages = await pass(1);
    assert(ages.every((age) => Math.abs(age - 200) < 1), `${ages}`);
  });
}

test("a clock that is set back by half a second again and again stops prices only until the next word", async (t) => {
  const { it, pass } = clocks(t);
  await pass(15);
  for (const by of [150, 400, 500, 590]) {
    it.off -= by;
    const ages = await pass(3);
    assert(ages.every((age) => Math.abs(age) <= 200), `${by}: ${ages}`);
  }
});

test("a clock that ran ahead for a moment does not silence what follows", (t) => {
  const { say, five, rate, latest } = lines(t);
  rate(1);
  let n = 0;
  const all = () => { n++; for (const name of five) say(name, "0.1000", `${n}`, "0.1002", `${n}`); };
  const right = Date.now();
  all();
  t.mock.timers.setTime(right + 60_000);
  rate(1), all();
  assert(latest());
  t.mock.timers.setTime(right + 100);
  assert.equal(latest(), undefined, "nor does what was heard then count");
  rate(1), all();
  assert(Date.now() - latest()!.at < 100);
});

test("a price is unsettled at a start, while those that count are unusually far apart or too few, and five seconds more", (t) => {
  const { say, all, rate, five } = lines(t);
  const xlm = calm(all.of("XLM")), isUnsettled = () => xlm.latest()!.isUnsettled;
  const eight = [...five, "bitget", "bitstamp", "aster"];
  let n = 0;
  const each = (up: number, wait: number) => {
    n++;
    eight.forEach((name, i) => say(name, i < up ? "0.10010" : "0.10000", `${n}`, i < up ? "0.10030" : "0.10020", `${n}`));
    xlm.latest();
    t.mock.timers.tick(wait);
  };
  assert.equal(xlm.latest(), undefined);
  rate(1);
  each(0, 0);
  assert(isUnsettled());
  for (let i = 0; i < 65; i++) rate(1), each(0, 0);
  assert(!isUnsettled());
  each(2, 0);
  assert(!isUnsettled(), "two that run away count for nothing");
  each(4, 0);
  assert(isUnsettled());
  assert(xlm.latest(), "bets that are open still need a price");
  for (let i = 0; i < 10; i++) each(0, 499);
  assert(isUnsettled());
  each(0, 10);
  assert(!isUnsettled());
  for (let i = 0; i < 3; i++) t.mock.timers.tick(499);
  assert.equal(xlm.latest(), undefined);
  each(0, 0);
  assert(isUnsettled(), "after none");
});

test("if futures leave the coin, those that trade the coin itself are enough, also if some are a little late", (t) => {
  const { all, rate, say } = lines(t);
  const xlm = all.of("XLM"), futures = NAMES.filter((name) => name.endsWith(" futures")), spot = NAMES.filter((name) => !futures.includes(name));
  let n = 0;
  const each = (names: string[], price: string) => { n++; for (const name of names) say(name, price, `${n}`, price, "1"); };
  for (let i = 0; i < 70; i++) rate(1), each(NAMES, "0.1"), xlm.latest(), t.mock.timers.tick(100);
  each(spot, "0.1");
  t.mock.timers.tick(450);
  each(futures, "0.1002"), each(spot.slice(0, 3), "0.1");
  near(xlm.latest()?.price, 0.1);
});

test("with nothing learned yet, exchanges that are all heard but disagree are not too few", (t) => {
  const { all, say } = lines(t), xlm = all.of("XLM");
  for (const name of NAMES) say(name, "48000", "1", "48000", "1", "BTC");
  NAMES.forEach((name, i) => { const price = String(0.1 * (1 + 0.0008 * i)); say(name, price, "1", price, "1"); });
  assert.equal(xlm.latest(), undefined);
  assert.equal(xlm.why!(), "The exchanges are too far apart");
});

test("a source says why it has no price", (t) => {
  const { all, say } = lines(t);
  const xlm = all.of("XLM"), why = () => (xlm.latest(), xlm.why!());
  assert.match(why()!, /USDT/);
  for (const name of NAMES) say(name, "48000", "1", "48000", "1", "BTC");
  assert.equal(why(), "Too few exchanges are heard");
  let n = 0;
  const spot = NAMES.filter((name) => !name.endsWith(" futures"));
  const each = (off: number) => { n++; for (const name of NAMES) { const price = `${0.1 + (spot.indexOf(name) % 2 === 1 ? off : 0)}`; say(name, price, `${n}`, price, "1"); } };
  each(0);
  assert(xlm.latest());
  each(0.005);
  assert.equal(why(), "The exchanges are too far apart");
});
