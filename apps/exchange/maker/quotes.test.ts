import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { close, DEFAULTS, edgeAt, type Funds, level, type Offer, quotes, result, scarce, STOCK, worth } from "./quotes.ts";
import { LEAST, LOT } from "../src/market.ts";

const PRICE = 11_360;
const even: Funds = { base: 1_000_000, quote: 1_000_000 * PRICE };
const sides = (funds: Funds, move = 0, price = PRICE) => {
  const offers = quotes(price, move, funds, DEFAULTS);
  return [offers.filter((o) => o.buy), offers.filter((o) => !o.buy)] as const;
};

test("offers sit on both sides of the fair price, best first, and never cross", () => {
  const [bids, asks] = sides(even);
  assert.equal(bids.length, 8);
  assert.equal(asks.length, 8);
  assert.ok(bids[0]!.price < PRICE && asks[0]!.price > PRICE);
  for (let i = 1; i < 8; i++) {
    assert.ok(bids[i]!.price < bids[i - 1]!.price);
    assert.ok(asks[i]!.price > asks[i - 1]!.price);
  }
});

test("offers are close and small in the middle, and further apart and larger away from it", () => {
  for (const side of sides(even)) {
    const apart = side.map((o, i) => Math.abs(o.price - (i ? side[i - 1]!.price : PRICE)));
    for (let i = 1; i < 8; i++) {
      assert.ok(side[i]!.lots > side[i - 1]!.lots);
      if (i > 1) assert.ok(apart[i]! >= apart[i - 1]!, `${apart}`);
    }
    assert.ok(apart[7]! > 3 * apart[1]!);
    assert.ok(Math.abs(side[0]!.price / PRICE - 1) < 0.0007, "the best one is as near as it was");
  }
});

test("all its offers fit in what the contract lets one account have", () => {
  const most = Number(/const MINE: usize = (\d+);/.exec(readFileSync(new URL("../contract/src/lib.rs", import.meta.url), "utf8"))![1]);
  for (const levels of [DEFAULTS.levels, 100]) assert.equal(quotes(PRICE, 0, even, { ...DEFAULTS, levels }).length, most);
});

test("it offers the part of its funds that it may, and no more", () => {
  const [bids, asks] = sides(even);
  const all = worth(even, PRICE);
  const offered = [...bids, ...asks].reduce((sum, o) => sum + o.lots * PRICE, 0);
  assert.ok(offered <= all * DEFAULTS.use && offered > all * DEFAULTS.use * 0.99);
});

test("it moves away from a price that jumps about", () => {
  const [calm] = sides(even);
  const [wild] = sides(even, PRICE / 100);
  assert.ok(wild[0]!.price < calm[0]!.price - PRICE / 100);
});

test("whatever it holds, its offers can be paid for and stop at the most it may hold", () => {
  for (let i = 0; i <= 100; i++) {
    for (const price of [3, 900, PRICE, 5_000_000]) {
      const total = 2_000_000 * PRICE;
      const funds = { base: Math.floor(((total / price) * i) / 100), quote: Math.floor((total * (100 - i)) / 100) };
      const [bids, asks] = sides(funds, 0, price);
      const cost = bids.reduce((sum, o) => sum + o.price * o.lots, 0);
      const sold = asks.reduce((sum, o) => sum + o.lots, 0);
      assert.ok(cost <= funds.quote && sold <= funds.base);
      const all = worth(funds, price);
      const bought = bids.reduce((sum, o) => sum + o.lots, 0);
      if (bids.length) assert.ok((funds.base + bought) * price <= all * DEFAULTS.most * 1.0001);
      if (asks.length) assert.ok(funds.quote + sold * price <= all * DEFAULTS.most * 1.0001);
      const best = [bids[0]?.price ?? 0, asks[0]?.price ?? Number.POSITIVE_INFINITY];
      assert.ok(best[0]! < best[1]!, `${i}% at ${price}`);
    }
  }
});

test("with too much of one token it only offers that one, and nearer the fair price", () => {
  const [bids, asks] = sides({ base: 2_000_000, quote: 100 * PRICE });
  assert.equal(bids.length, 0);
  assert.ok(asks[0]!.price < sides(even)[1][0]!.price);
});

test("trading one way brings a refill before that side of the book goes empty", () => {
  for (const dollars of [0.05, 0.07, 0.114, 0.2, 0.4, 0.9]) {
    for (const buy of [true, false]) {
      const price = dollars * LOT;
      const funds = { base: Number(STOCK.base) / LOT, quote: Number(STOCK.quote) };
      const refill = () => scarce(price, funds, DEFAULTS, STOCK)[buy ? "quote" : "base"];
      for (let i = 0; i < 100 && !refill(); i++) {
        const taken = sides(funds, 0, price)[buy ? 0 : 1];
        assert.equal(taken.length, 8, `$${dollars}, ${buy ? "bids" : "asks"} after ${i} rounds`);
        for (const o of taken) {
          funds.base += buy ? o.lots : -o.lots;
          funds.quote += (buy ? -1 : 1) * o.lots * o.price;
        }
      }
      assert(refill());
    }
  }
  const full = { base: Number(STOCK.base) / LOT, quote: Number(STOCK.quote) };
  assert.deepEqual(scarce(PRICE, full, DEFAULTS, STOCK), { base: false, quote: false });
});

/** What the contract holds for them: dollars for the bids, lots for the asks. */
const locked = (offers: Offer[]) => [true, false].map((buy) => offers.reduce((sum, o) => (o.buy === buy ? sum + (buy ? o.price : 1) * o.lots : sum), 0));

/** The same numbers each time. */
const randoms = (seed = 7) => () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;

test("while nobody trades, moved offers hold what the last ones did, within every limit", () => {
  const stock = { base: Number(STOCK.base) / LOT, quote: Number(STOCK.quote) };
  // Even, as it starts, at the most it may hold of one, next to nothing, and offers of about the least the book takes.
  for (const at of [0.0005, 0.0015]) for (const [funds, start, least] of [[even, PRICE, 0.9], [stock, PRICE, 0.9], [stock, 25_000, 0.9], [stock, 40_000, 0.9], [{ base: 5_000_000, quote: 5_000_000 * 100_000 }, 100_000, 0.9], [{ base: 1_600_000, quote: 420_000 * PRICE }, PRICE, 0], [{ base: 420_000, quote: 1_600_000 * 25_000 }, 25_000, 0], [{ base: 9000, quote: 9000 * PRICE }, PRICE, 0], [{ base: 6500, quote: 6500 * PRICE }, PRICE, 0]] as [Funds, number, number][]) {
    const random = randoms();
    let price = start, open = quotes(price, 0, funds, DEFAULTS), same = 0;
    for (let i = 0; i < 1000; i++) {
      price *= 1 + (random() - 0.5) * 0.0008;
      const wanted = quotes(price, price * at * random(), funds, DEFAULTS), next = level(wanted, open, price, funds, DEFAULTS);
      assert.deepEqual(next.map((o) => [o.buy, o.price]), wanted.map((o) => [o.buy, o.price]), "no price changes");
      const [before, after, plain] = [open, next, wanted].map(locked) as [number[], number[], number[]];
      for (const side of [0, 1]) assert.ok(after[side] === before[side] || after[side] === plain[side]);
      assert.ok(after[0]! <= funds.quote && after[1]! <= funds.base, "it has what it offers");
      assert.ok(next.every((o, i) => Math.abs(o.lots - wanted[i]!.lots) <= wanted[i]!.lots / 50));
      assert.ok(next.every((o) => o.lots >= LEAST), "the book takes them all");
      const all = worth(funds, price);
      const [bought, sold] = [true, false].map((buy) => next.reduce((sum, o) => (o.buy === buy ? sum + o.lots : sum), 0)) as [number, number];
      assert.ok(bought * price <= funds.quote * DEFAULTS.use * (1 + 1e-9) && sold <= funds.base * DEFAULTS.use, "no more than the part it may offer");
      if (bought) assert.ok((funds.base + bought) * price <= all * DEFAULTS.most * (1 + 1e-9));
      const income = next.reduce((sum, o) => (o.buy ? sum : sum + o.price * o.lots), 0);
      if (sold) assert.ok(funds.quote + income <= all * DEFAULTS.most * (1 + 1e-9));
      if (String(after) === String(before)) same++;
      open = next;
    }
    // When the price moves faster, its offers move further out, and fewer amounts fit.
    assert.ok(same >= 1000 * (least - (at > 0.001 ? 0.1 : 0)), `${same} of 1000 at ${start}, ${at}`);
  }
});

test("with two levels hardly any bids keep their sum, and with three at $1 about four moves in five do", () => {
  const kept = (levels: number) => {
    const random = randoms(), settings = { ...DEFAULTS, levels }, funds = { base: 5_000_000, quote: 5_000_000 * LOT };
    let price = LOT, open = quotes(price, 0, funds, settings), same = 0;
    for (let i = 0; i < 1000; i++) {
      price *= 1 + (random() - 0.5) * 0.0008;
      const next = level(quotes(price, price * 0.0005 * random(), funds, settings), open, price, funds, settings);
      if (locked(next)[0] === locked(open)[0]) same++;
      open = next;
    }
    return same;
  };
  assert.ok(kept(1) < 20 && kept(2) < 20);
  assert.ok(kept(3) > 750 && kept(3) < 900, `${kept(3)} of 1000`);
});

test("offers that hold much less than they should are made as wanted, and so is a side that is empty", () => {
  const wanted = quotes(PRICE, 0, even, DEFAULTS);
  const cut = (part: number) => wanted.map((o) => ({ ...o, lots: Math.floor(o.lots * part) }));
  assert.deepEqual(level(wanted, cut(0.8), PRICE, even, DEFAULTS), wanted);
  assert.deepEqual(level(wanted, [], PRICE, even, DEFAULTS), wanted);
  assert.deepEqual(level([], wanted, PRICE, even, DEFAULTS), []);
  assert.deepEqual(level(wanted, wanted.filter((o) => o.buy), PRICE, even, DEFAULTS), wanted);
});

test("no price and no funds mean no offers", () => {
  assert.deepEqual(quotes(0, 0, even, DEFAULTS), []);
  assert.deepEqual(quotes(Number.NaN, 0, even, DEFAULTS), []);
  assert.deepEqual(quotes(PRICE, 0, { base: 0, quote: 0 }, DEFAULTS), []);
});

test("small changes leave the offers alone, larger ones do not", () => {
  const edge = edgeAt(PRICE, 0, DEFAULTS);
  const now = quotes(PRICE, 0, even, DEFAULTS);
  assert.ok(close(now, quotes(PRICE + 1, 0, even, DEFAULTS), PRICE, edge));
  assert.ok(!close(now, quotes(PRICE + 6, 0, even, DEFAULTS), PRICE, edge));
  assert.ok(!close(now, [], PRICE, edge));
  const wider = edgeAt(PRICE, (PRICE * 1.1 * DEFAULTS.edge) / DEFAULTS.caution, DEFAULTS);
  assert.ok(!close(now, quotes(PRICE, (PRICE * 1.1 * DEFAULTS.edge) / DEFAULTS.caution, even, DEFAULTS), PRICE, wider), "a price that moves a tenth more");
  assert.ok(!close(now.slice(1), now, PRICE, edge));
});

test("the day's result counts trades, not the price moving", () => {
  assert.equal(result([], PRICE * 2), 0);
  const sold = { bought: false, price: PRICE + 5, lots: 100 };
  assert.equal(result([sold], PRICE), 500);
  assert.equal(result([sold], PRICE + 10), -500);
  assert.equal(result([{ ...sold, bought: true }], PRICE), -500);
  assert.equal(result([sold, { ...sold, bought: true }], PRICE * 3), 0);
});
