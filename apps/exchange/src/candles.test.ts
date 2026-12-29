import assert from "node:assert/strict";
import { test } from "node:test";
import { ThruputError } from "@thruputchain/client";
import { add, type Candle, candlesOf, earlier, finder, followed, joined, keptRanges, type Point } from "./candles.ts";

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
    // What the page saw last may be long ago.
    const { candles: got, failed } = await earlier({ find: finder(page, all.slice(-30_000, -20_000)), range }, every, 24, 11_000_000);
    assert.equal(failed, undefined);
    const [from, to] = [11_000_000 - (11_000_000 % every) - 24 * every, 11_000_000 - (11_000_000 % every)];
    // The one in which the first price came is not whole.
    const true_ = candlesOf(all, every).filter((c) => c.from >= from && c.from <= to && c.from > all[0]!.at);
    assert.deepEqual(got, true_);
    assert(got.length >= 20);
  }
  assert(pages() < 150, `${pages()} pages`);
});

test("what was read is kept when some of it is refused, and asking again brings the rest", async () => {
  const { all, page, range } = feed();
  const known = new Map<number, Awaited<ReturnType<typeof range>>>();
  let asked = 0;
  const some = async (second: number, seconds: number) => {
    if (!known.has(second)) {
      if (++asked % 7 === 0) throw new Error("refused");
      known.set(second, await range(second, seconds));
    }
    return known.get(second);
  };
  const find = finder(page, all.slice(-300));
  const whole = (await earlier({ find, range }, 300_000, 24, 11_000_000)).candles;
  let last = 0;
  for (let tries = 1; ; tries++) {
    const { candles, failed } = await earlier({ find, range: some }, 300_000, 24, 11_000_000);
    assert(candles.length >= last);
    for (const c of candles) assert.deepEqual(c, whole.find((w) => w.from === c.from), "never a candle of a part of its prices");
    last = candles.length;
    if (!failed) break;
    assert(tries < 9);
  }
  assert.equal(last, whole.length);
  let calls = 0;
  const none = await earlier({ find, range: async () => { calls++; throw new Error("gone"); } }, 900_000, 24, 11_000_000);
  assert.deepEqual([none.candles, String(none.failed), calls < 9], [[], "Error: gone", true]);
});

test("the lowest and highest of a time are kept only once it is over", async () => {
  let [now, high, asked] = [239_050, 100, 0];
  const range = keptRanges(async () => ({ low: 1, high: (asked++, high) }), () => now);
  assert.equal((await range(0, 240))!.high, 100);
  [now, high] = [241_100, 200];
  assert.equal((await range(0, 240))!.high, 200);
  assert.equal((await range(0, 240))!.high, 200);
  assert.equal(asked, 2);
});

test("a candle goes on after its first prices are no longer kept", () => {
  const points = Array.from({ length: 900 }, (_, i) => point(900_000 + i * 1000, 100 + (i < 300 ? i : 300 - i / 3)));
  const whole = candlesOf(points, 900_000);
  const early = followed([], points.slice(0, 300), 900_000);
  assert.deepEqual(followed(early, points.slice(200), 900_000), whole);
  assert.deepEqual(followed([], points.slice(200), 900_000), []);
});

test("a candle keeps its open, high and low while the page drops its first prices one by one", () => {
  // The first two seconds have the highest and the lowest price.
  const all = Array.from({ length: 2000 }, (_, i) => point(899_000 + i * 200, i === 6 ? 900 : i === 9 ? 9000 : 1000 + i));
  for (const every of [60_000, 900_000]) {
    let candles: Candle[] = [];
    for (let i = 1; i <= all.length; i++) candles = followed(candles, all.slice(0, i).filter((p) => p.at >= all[i - 1]!.at - 330_000), every);
    assert.deepEqual(candles, candlesOf(all, every));
  }
});

test("a candle that the page came into the middle of gets its open from what is read later, and keeps that", () => {
  const all = Array.from({ length: 2000 }, (_, i) => point(899_000 + i * 200, 1000 + i));
  for (const start of [16, 500]) {
    const seen = followed([], all.slice(start, 1000), 900_000);
    const whole = candlesOf(all.slice(0, 1000), 900_000);
    const read = joined(seen, whole);
    assert.deepEqual(followed(read, all.slice(start), 900_000), candlesOf(all, 900_000));
  }
});

test("live candles take the place of the ones read before", () => {
  const candle = (from: number, close: number): Candle => ({ from, open: 1, high: 9, low: 0, close });
  assert.deepEqual(joined([candle(0, 1), candle(1, 2)], [candle(1, 5), candle(2, 6)]).map((c) => c.close), [1, 5, 6]);
  assert.deepEqual(joined([candle(0, 1)], []).length, 1);
  assert.deepEqual(joined([candle(2, 3)], [candle(0, 1), candle(1, 2)]).map((c) => c.close), [1, 2, 3], "older ones take away none");
});

test("of a session that let old blocks go, all candles since then are read, and none is asked for again", async () => {
  const { all, page, range } = feed(), cut = all.findIndex((p) => p.at > 8_123_000);
  // Its oldest block can have no price, also for longer than a page goes back over.
  for (const oldest of [all[cut]!.block, all[cut - 1]!.block + 1, all[cut]!.block - 5000]) {
    const left = all.slice(cut);
    let pages = 0;
    const kept = async (upTo: number) => {
      pages++;
      if (upTo < oldest) throw new ThruputError("nativeRpcError", "gone", { context: { code: -32013, kind: "historyUnavailable", rpcMessage: "gone", data: { kind: "historyUnavailable", oldestIndexedBlockHeight: BigInt(oldest) } } } as never);
      return (await page(upTo)).filter((p) => p.block >= left[0]!.block).slice(0, 80);
    };
    for (const every of [60_000, 300_000, 900_000]) {
      const { candles, failed } = await earlier({ find: finder(kept, left.slice(-200)), range }, every, 80, 11_000_000);
      assert.equal(failed, undefined);
      assert.deepEqual(candles, candlesOf(left, every).filter((c) => c.from >= 10_999_999 - (10_999_999 % every) - 80 * every), `${every}`);
    }
    assert(pages < 500, `${pages} pages`);
  }
  const find = finder(async () => { throw new Error("busy"); }, all.slice(-200));
  assert.equal(String((await earlier({ find, range }, 900_000, 80, 11_000_000)).failed), "Error: busy");
});
