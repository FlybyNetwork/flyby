import assert from "node:assert/strict";
import { test } from "node:test";
import { eased, firstOnSale, follow, squaresOn } from "./chart.ts";
import { COLUMNS } from "./market.ts";
import { countdown } from "./panel.ts";

test("a square keeps its size to the pixel while somebody plays", () => {
  for (const [all, tall, dots] of [[1440, 730, 1], [1280, 550, 2], [390, 480, 3], [844, 390, 2], [821, 640, 1.5]] as const) {
    const right = all < 640 ? 54 : 76;
    const one = squaresOn(all, tall, right, 28, dots);
    for (const size of [one.width, one.height, one.now]) assert.equal(size * dots, Math.round(size * dots), "whole pixels of the screen");
    const columns = (all - right - one.now) / one.width;
    assert.ok(columns >= (all < 640 ? 5 : COLUMNS) && columns < COLUMNS + 0.5, `${columns} columns fit`);
    assert.deepEqual(squaresOn(all, tall, right, 28, dots, one), one);
    assert.deepEqual(squaresOn(all, tall - 50, right, 28, dots, one), one, "a phone's address bar comes and goes");
    assert.notEqual(squaresOn(all, 2 * tall, right, 28, dots, one).height, one.height, "another window has its own size");
  }
});

test("the board rests until the price is far from its middle, and then goes there without a jerk", () => {
  for (const rate of [30, 60, 120]) {
    const view = { middle: 1000, centre: 1000, speed: 0 };
    /** The board shows $100 from top to bottom. */
    const run = (price: number, seconds: number) => Array.from({ length: Math.round(seconds * rate) }, () => (follow(view, price, 100, 1 / rate), view.middle));
    assert.deepEqual([...new Set([...run(1017, 2), ...run(983, 2)])], [1000], "squares hold still under a finger");
    const way = [1000, ...run(1030, 2.5)];
    const steps = way.slice(1).map((middle, i) => (middle - way[i]!) * rate);
    assert.ok(steps.every((speed) => speed >= 0 && speed < 30), `${rate} frames: it neither turns back nor races`);
    assert.ok(Math.abs(way.at(-1)! - 1030) < 0.6, `${rate} frames: it is there in time`);
  }
  const view = { middle: 1000, centre: 1000, speed: 0 };
  follow(view, 1200, 100, 1 / 60);
  assert.equal(view.middle, 1200, "far off the board it jumps");
  follow(view, 1210, 100, 5);
  assert.equal(view.middle, 1210, "and after a pause");
});

test("the tip of the line smooths ticks, is quick over a real move, and never goes where the price was not", () => {
  const walk = (from: number, price: number, ms: number) => {
    let tip = from;
    for (let t = 0; t < ms; t += 16) {
      const next = eased(tip, price, 10, 16);
      assert.ok(next >= tip && next <= price);
      tip = next;
    }
    return (tip - from) / (price - from);
  };
  assert.ok(walk(1000, 1000.2, 100) < 0.5, "a tick");
  assert.ok(walk(1000, 1010, 100) > 0.75, "a row");
  assert.ok(walk(1000, 1010, 600) > 0.97);
});

test("a column goes off sale as long before it starts as the market says", () => {
  assert.equal(firstOnSale(100_000, 0), 20, "the one that starts now");
  assert.equal(firstOnSale(103_999, 1000), 21);
  assert.equal(firstOnSale(104_001, 1000), 22);
  assert.equal(firstOnSale(100_001, 5000), 22, "five seconds: the whole next one is closed");
  assert.equal(firstOnSale(104_999, 6000), 23);
});

test("a square counts down to its start and then to its end", () => {
  assert.deepEqual([92_100, 99_999, 100_000, 104_100, 106_000].map((now) => countdown(20, now)), ["in 8 s", "in 1 s", "5 s left", "1 s left", "0 s left"]);
});
