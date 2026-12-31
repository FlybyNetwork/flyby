import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { close, DEFAULTS, edgeAt, type Funds, level, type Offer, quotes, result, scarce, settingsWith, SHAPE, STOCK, worth } from "./quotes.ts";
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

test("each setting has its range, and the ones that are left out stay as usual", () => {
  const good = { edge: [0.0001, 0.001, 0.05], caution: [0.1, 2, 10], levels: [1, 2, 3, 8], use: [0.01, 0.3, 1], most: [0.6, 0.85, 1], loss: [0.01, 1] };
  const bad = { edge: [0, 0.051, 0.99], caution: [0, 11, 1000, Infinity], levels: [0, 2.5, 9, 100], use: [0, 1.1], most: [0.5, 0.55, 0.59, 1.1], loss: [0, 5] };
  assert.deepEqual(settingsWith({}, "file"), DEFAULTS);
  for (const [name, values] of Object.entries(good)) for (const value of values) assert.deepEqual(settingsWith({ [name]: value }, "file"), { ...DEFAULTS, [name]: value });
  for (const [name, values] of Object.entries(bad)) {
    for (const value of [...values, -1, NaN, "2", null]) assert.throws(() => settingsWith({ [name]: value }, "file"), new RegExp(`^Error: file: "${name}" has to be .* Correct it, or delete the file`), `${name} ${value}`);
  }
  for (const name of ["level", "toString"]) assert.throws(() => settingsWith({ [name]: 1 }, "file"), /there is no setting/);
  for (const all of [null, 5, "text", [], [1]]) assert.throws(() => settingsWith(all, "file"), /^Error: file has to hold settings/);
});

test("at the least `most` it takes, a new maker does not fetch more test money at once", () => {
  const funds = { base: Number(STOCK.base) / LOT, quote: Number(STOCK.quote) };
  // XLM from 10 to 14.5 cents.
  for (let price = 10_000; price <= 14_500; price += 10) {
    assert.deepEqual(scarce(price, funds, settingsWith({ most: 0.6 }, "file"), STOCK), { base: false, quote: false }, `at ${price}`);
  }
});

/** Each share of its worth in XLM from `from` to `to` percent, at each of the usual five-second moves up to 5%. */
function* cases(from: number, to: number) {
  for (const price of [1500, 10_983.673, PRICE, 40_000]) {
    for (let held = from; held <= to; held++) {
      const funds = { base: (1e12 * held) / 100 / price, quote: (1e12 * (100 - held)) / 100 };
      for (const move of [0, 0.0002, 0.001, 0.005, 0.02, 0.05]) yield { price, held, funds, move: price * move };
    }
  }
}

test("with any settings it takes and usual moves of up to 5%, no new offer asks less than the fair price or bids more", () => {
  const ends = { edge: [1e-6, 0.05], caution: [1e-6, 10], levels: [1, 8], use: [1e-3, 1], most: [0.6, 1], loss: [1e-6, 1] };
  let all: Record<string, number>[] = [{}];
  for (const [name, values] of Object.entries(ends)) all = all.flatMap((own) => values.map((value) => ({ ...own, [name]: value })));
  assert.equal(all.length, 64);
  for (const own of all) {
    const settings = settingsWith(own, "file");
    for (const { price, held, funds, move } of cases(0, 100)) {
      const offers = quotes(price, move, funds, settings);
      const isFair = offers.every((o) => o.lots >= LEAST && o.price >= 1 && (o.buy ? o.price <= price : o.price >= price));
      if (!isFair) assert.fail(`${JSON.stringify(own)} with ${held}% in XLM and a move of ${move}: ${JSON.stringify(offers)}`);
    }
  }
});

test("with the usual settings that limit changes no offer from 15 to 85% in XLM", () => {
  for (const { price, held, funds, move } of cases(15, 85)) {
    const edge = edgeAt(price, move, DEFAULTS);
    const centre = price * (1 - ((2 * funds.base * price) / worth(funds, price) - 1) * edge);
    let last = 0;
    const without = SHAPE.map(([far]) => (last = Math.max(Math.ceil(centre * (1 + edge * far)), last + 1)));
    const asks = quotes(price, move, funds, DEFAULTS).filter((o) => !o.buy).map((o) => o.price);
    // At 15% it has too little of it to offer any.
    if (held > 15 || asks.length) assert.deepEqual(asks, without, `${held}% at ${price}, move ${move}`);
  }
});

test("the maker does not start with a setting out of its range, and says what to do", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "maker-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "settings.json");
  /** Nobody answers at that address, so with good settings it ends there. */
  const start = (text: string) => {
    writeFileSync(file, text);
    const { status, stderr } = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", new URL("main.ts", import.meta.url).pathname, "--dir", dir, "--gateway", "http://127.0.0.1:1"], { encoding: "utf8" });
    assert.notEqual(status, 0);
    return stderr;
  };
  assert.ok(start('{ "levels": 2.5 }').includes(`${file}: "levels" has to be a whole number from 1 to 8, not 2.5. Correct it, or delete the file for the usual settings`));
  for (const good of ["{}", '{ "edge": 0.001, "use": 0.3 }']) assert.ok(!start(good).includes(file), good);
});
