import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { blend, exchanges, MARKETS, middle, worth } from "../src/exchanges.ts";
import { bothClocks } from "./clocks.ts";

const NAMES = Object.keys(MARKETS);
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
  const price = blend(isFuture), said = (prices: number[]) => new Map(prices.map((one, i) => [NAMES[i]!, { price: one, at: 0 }]));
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

test("what USDT is worth never comes from one exchange alone", () => {
  assert.deepEqual([worth([]), worth([1]), worth([0.99, 1])], [undefined, undefined, undefined]);
  near(worth([0.999, 0.9992]), 0.9991);
  near(worth([0.999, 0.9992, 0.5]), 0.999);
});

/** Says each second what every market says in dollars, by its usual distance and by who is pushed how far. Returns the last price. */
function market(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const price = blend(isFuture);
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
  for (let i = 0; i < NAMES.length; i++) near(after(1, { silent: NAMES.filter((_, j) => (j - i + NAMES.length) % NAMES.length < 11) }), 100, 0.0001);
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
    for (const long of [5, 60, 300]) {
      const after = market(t);
      after(before);
      for (let i = 0; i < long; i++) assert.equal(after(1, { pushed: half }), undefined, `after ${i} of ${long} seconds`);
      near(after(1), 100, 0.0003);
      t.mock.timers.reset();
    }
  }
});

test("if hardly any that are heard are known, it starts anew", (t) => {
  const after = market(t), known = ["kraken", "bitstamp", "coinbase", "bitget", "gate"];
  near(after(1, { silent: NAMES.filter((name) => !known.includes(name)) }), 100, 0.0002);
  const pushed = Object.fromEntries(NAMES.filter(isFuture).map((name) => [name, -0.005]));
  near(after(1, { silent: known.slice(1), pushed }), 100, 0.0002);
});

test("futures that run away from the coin are not taken for their usual price", (t) => {
  const after = market(t);
  after(900);
  const pushed = Object.fromEntries(NAMES.filter(isFuture).map((name) => [name, -0.01]));
  assert.equal(after(1, { pushed }), undefined);
  assert.equal(after(5, { pushed }), undefined);
  near(after(1), 100, 0.0002);
});

/** What each says when it is asked for its offers, as recorded. */
const binance = (b: string, B: string, a: string, A: string, coin: string) => ({ u: 1, s: `${coin}USDT`, b, B, a, A });
const futures = (b: string, B: string, a: string, A: string, coin: string) => ({ e: "depthUpdate", s: `${coin}USDT`, b: [[b, B], ["0.01", "1"]], a: [[a, A], ["9", "1"]] });
const okx = (end: string) => (b: string, B: string, a: string, A: string, coin: string) => ({ arg: { channel: "bbo-tbt", instId: `${coin}-USDT${end}` }, data: [{ asks: [[a, A, "0", "1"]], bids: [[b, B, "0", "2"]], ts: "1", seqId: 1 }] });
const bybit = (b: string, B: string, a: string, A: string, coin: string) => ({ topic: `orderbook.1.${coin}USDT`, ts: 1, type: "snapshot", data: { s: `${coin}USDT`, b: [[b, B]], a: [[a, A]], u: 1, seq: 1 } });
const bitget = (instType: string) => (b: string, B: string, a: string, A: string, coin: string) => ({ action: "snapshot", arg: { instType, channel: "books1", instId: `${coin}USDT` }, data: [{ asks: [[a, A]], bids: [[b, B]], ts: "1", seq: 1 }], ts: 1 });
const gate = (channel: string) => (b: string, B: string, a: string, A: string, coin: string) => ({ time: 1, channel, event: "update", result: { t: 1, u: 1, s: `${coin}_USDT`, b, B: Number(B), a, A: Number(A) } });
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
  kraken: (b, B, a, A, coin) => ({ channel: "ticker", type: "update", data: [{ symbol: `${coin}/USD`, bid: Number(b), bid_qty: Number(B), ask: Number(a), ask_qty: Number(A) }] }),
  bitstamp: (b, B, a, A, coin) => ({ event: "data", channel: `order_book_${coin.toLowerCase()}usd`, data: { timestamp: "1", bids: [[b, B], ["0.01", "1"]], asks: [[a, A]] } }),
  coinbase: (b, B, a, A, coin) => ({ channel: "ticker", sequence_num: 0, events: [{ type: "update", tickers: [{ type: "ticker", product_id: `${coin}-USD`, best_bid: b, best_bid_quantity: B, best_ask: a, best_ask_quantity: A }] }] }),
  hyperliquid: (b, B, a, A, coin) => ({ channel: "bbo", data: { coin, time: 1, bbo: [{ px: b, sz: B, n: 1 }, { px: a, sz: A, n: 1 }] } }),
  lighter: (b, B, a, A, s) => ({ channel: "ticker:119", ticker: { s, a: { price: a, size: A }, b: { price: b, size: B } }, type: "update/ticker" }),
  aster: futures,
};

/** Bitcoin, XLM and what else is asked for, each heard once a second or as a test says. */
function lines(t: TestContext, coins = ["BTC", "XLM"], file?: string, on: (socket: { url: string; close(): void }, text: string) => void = () => {}) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
  bothClocks(t);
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
  /** Those say what USDT is worth, and it is looked at. */
  const rate = (worth: number, names = ["kraken", "bitstamp"]) => {
    for (const name of names) say(name, String(worth - 0.0001), `${++n}`, String(worth + 0.0001), "1", "USDT");
    t.mock.timers.tick(1000);
  };
  const again = async (now: number) => {
    await all.stop();
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now });
    bothClocks(t);
    all = exchanges(coins, file, assert.ifError);
  };
  // None has an address in common with another.
  const five = ["binance", "kraken", "bybit futures", "gate", "coinbase"];
  return { sockets, to, hear, say, price, rate, again, five, get all() { return all; }, latest: () => all.of("XLM").latest() };
}

test("each market is asked for each coin and understood, and how much is on offer moves nothing", (t) => {
  const all = lines(t), { sockets, to, say } = all;
  assert.equal(sockets.length, NAMES.length);
  for (const name of NAMES) to(name).onopen!.call(null as never, {} as Event);
  t.mock.timers.tick(500), t.mock.timers.tick(500);
  for (const name of NAMES) {
    assert.equal(to(name).sent.length, name === "coinbase" ? 4 : MARKETS[name]!.inDollars ? 3 : 2, name);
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

test("there is no price until two exchanges say what USDT is worth, and it holds when they are gone", (t) => {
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
  rate(0.97, ["bitstamp"]);
  all();
  assert.equal(price(), undefined, "two that disagree");
  rate(0.99);
  all();
  assert.equal(price(), 0.099, "in dollars");
  for (let i = 0; i < 100; i++) t.mock.timers.tick(1000), all();
  assert.equal(price(), 0.099);
  // One that is pushed is not followed either.
  for (let i = 0; i < 100; i++) rate(0.999, ["kraken"]), all();
  assert.equal(price(), 0.099);
});

test("USDT that is no longer worth a dollar moves or stops the price only for minutes", (t) => {
  const { say, price, rate, five } = lines(t);
  let n = 0;
  const all = (usdt: number) => { n++; for (const name of five) { const now = String(MARKETS[name]!.inDollars ? 0.1 : 0.1 / usdt); say(name, now, `${n}`, now, "1"); } };
  for (let i = 0; i < 60; i++) rate(1), all(1);
  assert.equal(price(), 0.1);
  for (const [usdt, most] of [[0.98, 0.005], [0.9, 0.012]] as const) {
    let stopped = 0;
    for (let i = 0; i < 600; i++) {
      rate(usdt), all(usdt);
      const now = price();
      if (now) near(now, 0.1, most);
      else stopped++;
    }
    assert(stopped > 10 && stopped < 420, `${stopped} seconds without`);
    near(price(), 0.1, 0.001);
  }
});

test("what was learned is kept over a restart, for a day", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  const file = join(dir, "usual-prices.json");
  const { say, price, rate, again, five } = lines(t, ["BTC", "XLM"], file);
  let n = 0;
  // Binance is usually 0.1% above the others.
  const all = () => { n++; for (const name of five) { const now = String(name === "binance" ? 0.1001 : 0.1); say(name, now, `${n}`, now, "1"); } };
  for (let i = 0; i < 70; i++) rate(1), all(), price();
  assert.equal(price(), 0.1);
  while (!existsSync(file)) await nextTurn();
  const kept = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual([kept.shares.XLM.length, Math.round(kept.rate.price * 1e6)], [5, 1e6]);
  for (const [name, old, wanted] of [["an hour", 3_600_000, 0.1], ["over a day", 90_000_000, undefined]] as const) {
    await again(kept.at + old);
    all();
    assert.equal(price(), wanted, `${name}, and nobody says what USDT is worth`);
  }
  writeFileSync(file, "{");
  await again(kept.at);
  all();
  assert.equal(price(), undefined, "a broken file is none");
  rate(1), all();
  assert.equal(price(), 0.1);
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

test("a line that stays open without a word is opened anew", (t) => {
  const { sockets, hear, say, five, all } = lines(t);
  for (const name of five) say(name, "0.1000", "1", "0.1002", "1");
  t.mock.timers.tick(2999);
  assert.equal(all.heard("XLM"), 5);
  t.mock.timers.tick(1);
  assert.equal(all.heard("XLM"), 0);
  t.mock.timers.tick(5000);
  hear("kraken", { channel: "heartbeat" });
  t.mock.timers.tick(2000);
  assert.equal(sockets.length, 2 * NAMES.length - 1, "all but the one that was heard since");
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
    if (ms < 500) assert.equal(now!.at, at, `after ${ms} ms`);
    else assert.equal(now, undefined, `after ${ms} ms`);
  }
  from(NAMES, "0.101");
  assert.deepEqual([latest()!.at, Math.round(latest()!.price * 1e6)], [Date.now(), 101_000]);
});

test("a price is never older than the one told before, and a clock that ran ahead for a moment does not silence what follows", (t) => {
  const { say, price, to, five, rate, latest } = lines(t);
  rate(1);
  const all = (sizes: string) => { for (const name of [...five, "bybit"]) say(name, "0.1000", sizes, "0.1002", sizes); };
  all("1");
  t.mock.timers.tick(100);
  for (const name of five) say(name, "48000", "1", "48002", "1", "BTC");
  to("bybit").onclose!.call(null as never, {} as CloseEvent);
  const { at } = latest()!;
  assert.equal(at, Date.now());
  const right = Date.now();
  t.mock.timers.setTime(right + 60_000);
  all("3");
  assert.equal(price(), 0.1001);
  t.mock.timers.setTime(right + 100);
  assert.equal(price(), undefined, "nor does what was heard then count");
  all("4");
  assert.equal(latest()!.at, right + 100);
});

test("a price is unsettled at a start, while those that count are unusually far apart or too few, and five seconds more", (t) => {
  const { say, price, all, rate, five } = lines(t);
  const eight = [...five, "bitget", "bitstamp", "aster"];
  let n = 0;
  const each = (up: number, wait: number) => {
    n++;
    eight.forEach((name, i) => say(name, i < up ? "0.10010" : "0.10000", `${n}`, i < up ? "0.10030" : "0.10020", `${n}`));
    price();
    t.mock.timers.tick(wait);
  };
  assert(all.isUnsettled("XLM") && all.isUnsettled("ETH"));
  rate(1);
  each(0, 0);
  assert(all.isUnsettled("XLM"));
  for (let i = 0; i < 10; i++) each(0, 499);
  each(0, 10);
  assert(!all.isUnsettled("XLM"));
  each(2, 0);
  assert(!all.isUnsettled("XLM"), "two that run away count for nothing");
  each(4, 0);
  assert(all.isUnsettled("XLM"));
  assert(price(), "bets that are open still need a price");
  for (let i = 0; i < 10; i++) each(0, 499);
  assert(all.isUnsettled("XLM"));
  each(0, 10);
  assert(!all.isUnsettled("XLM"));
  // Nobody asks for its price, and it is gone.
  for (let i = 0; i < 3; i++) t.mock.timers.tick(499);
  assert(all.isUnsettled("XLM") && all.isUnsettled("ETH"), "nor one that is not followed");
});
