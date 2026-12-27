import assert from "node:assert/strict";
import { test } from "node:test";
import { add, type Candle, candlesOf, earlier, finder, joined, type Point } from "./candles.ts";

const point = (at: number, price: number): Point => ({ at, price, block: Math.round(at / 10) });

test("a candle has the first, highest, lowest and last price of its time, and begins at the price then in force", () => {
  const points = [point(59_900, 10), point(60_500, 12), point(61_000, 8), point(119_000, 11), point(120_500, 13)];
  assert.deepEqual(candlesOf(points, 60_000), [
    { from: 60_000, open: 10, high: 12, low: 8, close: 11 },
    { from: 120_000, open: 11, high: 13, low: 11, close: 13 },
  ], "of the first minute only its end is known, so it is left out");
});

test("after a silence a candle begins at the first new price", () => {
  const [, , later] = candlesOf([point(0, 10), point(59_000, 10), point(70_000, 20), point(180_000, 30)], 60_000);
  assert.deepEqual(later, { from: 180_000, open: 30, high: 30, low: 30, close: 30 });
});

test("a late price changes no candle that is over", () => {
  const candles: Candle[] = [{ from: 60_000, open: 1, high: 1, low: 1, close: 1 }];
  add(candles, point(59_000, 9), 60_000);
  assert.deepEqual(candles, [{ from: 60_000, open: 1, high: 1, low: 1, close: 1 }]);
});

/** A feed with a price each 180 ms or so, blocks that come at a changing pace, and 400 s without prices. */
function feed() {
  const all: Point[] = [];
  let [block, r] = [1000, 7];
  const chance = () => (r = (r * 16_807) % 2_147_483_647) / 2_147_483_647;
  for (let at = 3_600_000; at < 11_000_000; at += 100 + chance() * 160) {
    block += 1 + Math.floor(chance() * (at % 2_000_000 < 500_000 ? 90 : 25));
    if (at < 7_000_000 || at > 7_400_000) all.push({ at, block, price: Math.round(1000 + 200 * Math.sin(at / 400_000) + 20 * chance()) });
  }
  let pages = 0;
  const page = async (upTo: number) => {
    pages++;
    const end = all.findLastIndex((p) => p.block <= upTo) + 1;
    return all.slice(Math.max(0, end - 200), end).reverse();
  };
  const range = async (second: number, seconds: number) => {
    assert(seconds <= 240 && Number.isInteger(second));
    const within = all.filter((p) => p.at >= second * 1000 && p.at < (second + seconds) * 1000).map((p) => p.price);
    return within.length ? { low: Math.min(...within), high: Math.max(...within) } : undefined;
  };
  return { all, page, range, pages: () => pages };
}

test("the prices around a time are found in few pages, also next to a silence", async () => {
  const { all, page, pages } = feed();
  const find = finder(page, all.slice(-300));
  for (const at of [10_800_000, 9_000_000, 7_400_000, 7_200_000, 7_000_000, 5_000_000]) {
    const { before, after } = await find(at);
    assert.deepEqual(before, all.findLast((p) => p.at < at));
    assert.deepEqual(after, all.find((p) => p.at >= at));
  }
  assert(pages() < 30, `${pages()} pages`);
  assert.deepEqual(await find(1_000_000), {}, "before the first price there is none");
});

test("older candles are the ones that every single price would give", async () => {
  const { all, page, range, pages } = feed();
  for (const every of [60_000, 300_000]) {
    const got = await earlier({ find: finder(page, all.slice(-300)), range }, every, 24, 11_000_000);
    const [from, to] = [11_000_000 - (11_000_000 % every) - 24 * every, 11_000_000 - (11_000_000 % every)];
    // The one in which the first price came is not whole.
    const true_ = candlesOf(all, every).filter((c) => c.from >= from && c.from < to && c.from > all[0]!.at);
    assert.deepEqual(got, true_);
    assert(got.length >= 20);
  }
  assert(pages() < 150, `${pages()} pages`);
});

test("live candles take the place of the ones read before", () => {
  const candle = (from: number, close: number): Candle => ({ from, open: 1, high: 9, low: 0, close });
  assert.deepEqual(joined([candle(0, 1), candle(1, 2)], [candle(1, 5), candle(2, 6)]).map((c) => c.close), [1, 5, 6]);
  assert.deepEqual(joined([candle(0, 1)], []).length, 1);
});
