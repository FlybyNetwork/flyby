import assert from "node:assert/strict";
import { test } from "node:test";
import { Prices, UNIT } from "./feed.ts";

const PRICE = 60_000 * UNIT;

/** A session whose feed last spoke `ago` milliseconds before the page opened. */
class Session extends Prices {
  constructor(ago: number) {
    super(() => {});
    const at = Date.now() - ago;
    Object.assign(this.live, { price: PRICE, at, since: Math.floor(at / 1000) - 600, fast: UNIT, slow: UNIT });
  }
  protected override async follow() {}
  say(price: number) {
    this.hear(price, Date.now());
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

test("a page that lost its connection goes back to the live price at once", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-20") });
  for (const quoteFirst of [true, false]) {
    const page = new Session(20_000);
    if (quoteFirst) page.reconnect();
    page.say(PRICE + UNIT);
    if (!quoteFirst) page.reconnect();
    page.step();
    assert.equal(page.source, "live");
    assert.equal(page.market()?.level, UNIT);
  }
});
