import assert from "node:assert/strict";
import { test } from "node:test";
import { Book, Prices, UNIT } from "./feed.ts";

const PRICE = 60_000 * UNIT;

/** A session whose feed last spoke `ago` milliseconds before the page opened. */
class Session extends Prices {
  constructor(ago: number) {
    super(() => {});
    const at = Date.now() - ago;
    Object.assign(this.live, { price: PRICE, at, since: Math.floor(at / 1000) - 600, fast: UNIT, slow: UNIT });
  }
  protected override async follow() {}
  say(price: number, late = 0) {
    this.hear(price, Date.now() - late);
  }
  asked(from: number, seconds: number, low: number, high: number) {
    this.live.fill(from, seconds, low, high);
  }
  heard(price: number, at: number) {
    this.live.push(price, at);
  }
  tapped(column: number, row: number) {
    return this.outcome(column, PRICE + row * UNIT, UNIT);
  }
  reconnect() {
    const now = Date.now();
    this.restore({ since: Math.floor(now / 1000) - 600, fast: UNIT, slow: UNIT }, PRICE, now - 100);
  }
}

test("a feed that went silent gives way to the recording", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-20") });
  const tape = { from: 0, points: Array.from({ length: 60_000 }, (_, i) => [i * 10, 6_000_000 + (i % 7)]) };
  t.mock.method(globalThis, "fetch", async () => Response.json(tape));
  const settle = () => new Promise((done) => setImmediate(done));

  const silent = new Session(3_600_000);
  silent.step();
  assert.equal(silent.source, "finding", "an old quote is not a live price");
  t.mock.timers.tick(2500);
  await settle();
  silent.step();
  assert.equal(silent.source, "recorded");
  assert.ok(silent.market() && silent.readings.length > 0);

  silent.say(PRICE + UNIT);
  const talking = new Session(100);
  talking.say(PRICE + UNIT);
  talking.step();
  assert.equal(talking.source, "live");
  assert.ok(Math.abs(talking.now() - Date.now()) < 1000);

  t.mock.timers.tick(3000);
  talking.step();
  await settle();
  assert.equal(talking.source, "recorded");
});

test("a page opened while the session was down finds it later", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(globalThis, "fetch", async () => Response.json({ from: 0, points: [[0, 6_000_000]] }));
  let tries = 0;
  class Late extends Prices {
    protected override async follow() {
      if (++tries < 3) throw new Error("down");
    }
  }
  new Late(() => {});
  for (let i = 0; i < 6; i++) {
    await new Promise((done) => setImmediate(done));
    t.mock.timers.tick(5000);
  }
  assert.equal(tries, 3);
});

test("a page that lost its connection goes back to the live price at once", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-20") });
  for (const quoteFirst of [true, false]) {
    const page = new Session(20_000);
    if (quoteFirst) page.reconnect();
    page.say(PRICE + UNIT);
    if (!quoteFirst) page.reconnect();
    page.step();
    assert.equal(page.source, "live");
    assert.equal(page.market()?.slow, UNIT);
  }
});

test("a page hidden for hours keeps only the prices it can draw", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-20") });
  const page = new Session(100);
  page.say(PRICE);
  page.step();
  assert.equal(page.source, "live");
  for (let i = 0; i < 36_000; i++) {
    t.mock.timers.tick(100);
    page.say(PRICE);
  }
  assert.ok(page.readings.length > 290 && page.readings.length < 310, `${page.readings.length} kept`);
});

test("a jump over missing prices touches nothing between", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000_000_000 });
  const page = new Session(100);
  page.say(PRICE);
  page.step();
  t.mock.timers.tick(3000);
  page.say(PRICE + 6 * UNIT);
  assert.deepEqual([0, 3, 6].map((row) => page.tapped(200_000_000, row)), ["won", undefined, "won"], "a touch counts at once");
  t.mock.timers.tick(1000);
  page.say(PRICE + 6 * UNIT);
  t.mock.timers.tick(1000);
  page.say(PRICE + 6 * UNIT);
  assert.deepEqual([0, 3, 6].map((row) => page.tapped(200_000_000, row)), ["won", "lost", "won"]);
  t.mock.timers.tick(4000);
  page.say(PRICE + 6 * UNIT);
  t.mock.timers.tick(1000);
  page.say(PRICE + 6 * UNIT);
  assert.deepEqual([5, 6].map((row) => page.tapped(200_000_001, row)), ["back", "won"], "a column with most prices missing takes no stake");
});

test("a touch just before the end counts, however late its price arrives", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000_000_000 });
  const page = new Session(100);
  page.say(PRICE);
  page.step();
  for (let i = 0; i < 49; i++) {
    t.mock.timers.tick(100);
    page.say(PRICE);
  }
  t.mock.timers.tick(400);
  assert.equal(page.tapped(200_000_000, 3), undefined);
  page.say(PRICE + 3 * UNIT, 330);
  assert.equal(page.tapped(200_000_000, 3), "won");
  assert.equal(page.tapped(200_000_000, 5), undefined);
  page.say(PRICE + 3 * UNIT);
  assert.equal(page.tapped(200_000_000, 5), "lost");
});

test("the board knows where the price was, also before the page was opened", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-20") });
  // How many dollars the price rose since each time that is looked back to, at a dollar a second.
  const rose = (before: "heard" | "asked" | "unknown", ...missing: number[]) => {
    const page = new Session(0);
    const seconds = before === "heard" ? 4000 : 5;
    const now = Math.floor(Date.now() / 1000);
    const at = (second: number) => PRICE + (second - now) * UNIT;
    if (before === "asked") for (let from = now - 3750; from < now - 10; from += 30) page.asked(from, 30, at(from), at(from + 29));
    for (let second = now - seconds; second <= now; second++) if (!missing.includes(now - second)) page.heard(at(second), second * 1000);
    page.source = "live";
    return page.market()!.then.map((then) => then && Math.round((PRICE - then) / UNIT));
  };
  const close = (got: (number | undefined)[], wanted: number[], by: number) =>
    got.forEach((dollars, i) => assert.ok(Math.abs(dollars! - wanted[i]!) <= by, `${got}`));
  close(rose("heard"), [1, 10, 120, 300, 600, 3600], 1);
  close(rose("heard", 119, 120, 121, 299, 300, 301), [1, 10, 120, 300, 600, 3600], 2);
  close(rose("asked").slice(2), [120, 300, 600, 3600], 15);
  assert.deepEqual(rose("unknown").slice(2), [undefined, undefined, undefined, undefined]);
});

test("the recording is priced as prices are, the hour before it too", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-20") });
  t.mock.method(globalThis, "fetch", async () => Response.json({ from: 0, points: Array.from({ length: 60_000 }, (_, i) => [i * 10, 6_000_000 + (i % 7)]) }));
  const page = new Session(3_600_000);
  t.mock.timers.tick(3000);
  for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
  page.step();
  assert.equal(page.source, "recorded");
  for (const then of page.market()!.then) assert.ok(Math.abs(then! - PRICE) < UNIT, `${then}`);
});

test("the averages are the contract's for a price of few units", () => {
  const book = new Book();
  const seen = () => [Math.round(book.fast), Math.round(book.slow)];
  for (let second = 0; second < 60; second++) book.push(1000 + second * 20, second * 1000 + 1);
  assert.deepEqual(seen(), [100, 100]);
  for (let second = 60; second < 360; second++) book.push(2180, second * 1000 + 1);
  assert.deepEqual(seen(), [0, 15]);
});
