import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, ThruputError, toBase58 } from "@thruputchain/client";
import type { Flyby } from "@flyby/sdk";
import type { MakerOptions } from "./maker.ts";
import { LOT } from "../src/market.ts";
import { DEFAULTS, STOCK } from "./quotes.ts";

const UNIT = 10_000_000n;
const XLM = toBase58(new Uint8Array(32).fill(1) as ContractAddress);
const ME = new Uint8Array(32).fill(3);
const DOLLAR = toBase58(new Uint8Array(32).fill(2) as ContractAddress);

type Order = { buy: boolean; price: bigint; lots: bigint; until: bigint; id: number };
const balances: Record<string, bigint> = { [XLM]: 10_000n * UNIT, [DOLLAR]: 6000n * UNIT };
let open: Order[] = [];
let puts = 0;
/** Whether others fill the book with larger offers. */
let full = false;
/** What happens each time the maker looks at its offers. */
let looked = () => {};
/** What happens just before its next offers are in the book. */
let landing = () => {};
const locks = (o: Order) => (o.buy ? ([DOLLAR, o.price * o.lots] as const) : ([XLM, o.lots * BigInt(LOT)] as const));

/** Bids of others. An offer at their price or below takes them whole. */
let theirs: { price: bigint; lots: bigint }[] = [];

/** The book: new offers replace the old ones, whose tokens come back. */
function replace(orders: Omit<Order, "id">[]) {
  puts++;
  for (const [token, amount] of open.map(locks)) balances[token]! += amount;
  if (orders.length) oldest = Math.max(oldest, Date.now() - pricedAt());
  theirs = theirs.filter((bid) => !orders.some((o) => !o.buy && o.price <= bid.price));
  open = full ? [] : orders.map((o, id) => ({ ...o, id }));
  for (const [token, amount] of open.map(locks)) balances[token]! -= amount;
  return orders.map((o) => ({ open: full ? 0n : o.lots, traded: 0n }));
}

/** When the price was posted, and how old it was at most when offers were made at it. */
let pricedAt = () => Date.now();
let oldest = 0;
let priced = 40_000_000n;
/** Since when, in seconds, the feed has had prices without a gap. */
let since = 0n;
const price = () => ({ price: priced, at: BigInt(pricedAt()) * 1_000_000n, fast: since ? 0n : 1000n, slow: since ? 0n : 1000n, since });
const sdk = await import("@flyby/sdk");
mock.module("@flyby/sdk", {
  namedExports: { ...sdk, lasting: async () => {}, run: async (_: unknown, orders: Omit<Order, "id">[]) => {
    if (orders.length) landing();
    const receipt = Object.assign(replace(orders), { blockHeight: height });
    if (!orders.length && !isStill) height++;
    return { receipt };
  } },
});
mock.module("@thruputchain/client/contracts", {
  namedExports: { DefaultWallet: { v0_1: { execute: { decodeReceipt: (receipt: unknown) => ({ value: [receipt] }) } } } },
});
mock.module("@flyby/sdk/bindings/flyby_feed.ts", {
  namedExports: { FlybyFeed: { v0_1: { quote: { view: async () => ({ value: price(), stateBlockHeight: height }) } } } },
});
const side = (buy: boolean) => open.filter((o) => o.buy === buy);
type Trade = { topics: { maker: Uint8Array; taker: Uint8Array }; fields: { buy: boolean; price: bigint; lots: bigint } };
let height = 100n;
let trades: { blockHeight: bigint; event: Trade }[] = [];
/** Somebody buys from the maker, or sells to it: a loss when the price is a bad one. */
function trade(buy: boolean, price: bigint, lots: bigint) {
  const sign = buy ? 1n : -1n;
  balances[XLM]! -= sign * lots * BigInt(LOT);
  balances[DOLLAR]! += sign * lots * price;
  const event = { topics: { maker: ME, taker: new Uint8Array(32) }, fields: { buy, price, lots } };
  trades.push({ blockHeight: ++height, event });
}
/** How long the list of trades takes. */
let reading = 0;
/** Whether no block follows the one in which the maker took its offers away. */
let isStill = false;
/** How many blocks the list of trades is behind. */
let behind = 0n;
/** The block of an answer from before its offers went in. */
let early: bigint | undefined;
/** The first block that the session still has. */
let kept = 0n;
/** One trade a page. */
const getEvents = async ({ start, cursor }: { start?: { anchor: { blockHeight: bigint } }; cursor?: string }) => {
  if (reading) await sleep(reading);
  if (start && start.anchor.blockHeight < kept) {
    throw new ThruputError("nativeRpcError", "gone", { context: { code: -32013, data: { kind: "historyUnavailable", oldestIndexedBlockHeight: kept } } } as never);
  }
  const at = cursor ? Number(cursor) : trades.findIndex((t) => t.blockHeight >= start!.anchor.blockHeight);
  return {
    events: at < 0 ? [] : trades.slice(at, at + 1),
    nextCursor: at < 0 || at + 1 >= trades.length ? null : String(at + 1),
    latestIndexedBlockHeight: height - behind,
  };
};
mock.module("../src/exchange.ts", {
  namedExports: {
    exchange: { v0_1: { TradeEvent: { filter: () => ({}), decode: (e: Trade) => e } } },
    Exchange: {
      v0_1: {
        place: { invocation: (_: unknown, _gas: unknown, { orders }: { orders: Order[] }) => orders, decodeReturn: (a: unknown) => a },
        config: {
          view: async ({ address }: { address: ContractAddress }) => {
            if (toBase58(address) !== XLM) throw new Error("There is no such contract");
            return { value: book };
          },
        },
        depth: { view: async () => ({ value: { bids: [...side(true), ...theirs], asks: side(false) } }) },
        orders: {
          view: async () => {
            looked();
            if (early) return { value: { bids: [], asks: [] }, stateBlockHeight: early };
            return { value: { bids: side(true), asks: side(false) }, stateBlockHeight: height };
          },
        },
      },
    },
  },
});
const saved: Record<string, string | undefined> = { stellar: "11".repeat(32), engine: "22".repeat(32), app: XLM, approved: XLM };
/** What it wrote down last. */
let file: { day?: { began?: object | null; whole?: { began?: object }; block?: string } } = {};
mock.module("../../saved.ts", {
  namedExports: { load: () => saved, save: (_: string, its: typeof file) => (file = structuredClone(its)), gather: async () => {}, sameCode: () => {} },
});
const { startMaker } = await import("./maker.ts");

async function until(what: string, holds: () => boolean) {
  for (const end = Date.now() + 20_000; !holds(); await sleep(20)) if (Date.now() > end) throw new Error(`Never: ${what}`);
}

const flyby = {
  client: { getEvents },
  status: {
    network: {},
    tokens: [{ symbol: "XLM", engine: XLM, stellar: "xlm" }, { symbol: "TESTUSD", engine: DOLLAR, stellar: "usd" }],
    feeds: [{ name: "XLM/USD", engine: XLM }],
  },
  wallet: () => ({ account: { address: ME } }),
  balance: async (token: Uint8Array) => balances[toBase58(token as ContractAddress)],
};

const book = { base: sdk.engineAddress(XLM), quote: sdk.engineAddress(DOLLAR), lot: BigInt(LOT), least: 100n };

async function start(t: TestContext, more: object = {}, app?: string, isAlone?: MakerOptions["isAlone"], own: object = {}) {
  const said: string[] = [];
  const maker = await startMaker({ ...flyby, ...more } as unknown as Flyby, {
    file: "", app, settings: { ...DEFAULTS, ...own }, stock: STOCK, isAlone, report: (e) => said.push((e as { kind: string }).kind),
  });
  t.after(maker.stop);
  return { said, stop: maker.stop };
}

test("a deposit that lands after its answer was lost is no gain, so the loss limit still stops the maker", async (t) => {
  let asked = 0;
  let landed = false;
  let traded = false;
  const { said } = await start(t, {
    deposit: async (_from: unknown, _token: unknown, _to: unknown, amount: bigint, kept: { set(xdr?: string): void }) => {
      if (asked++) return "hash";
      kept.set("signed");
      setTimeout(() => {
        traded = open.length > 0;
        landed = true;
        balances[XLM]! += amount;
      }, 3000);
      throw new Error("fetch failed");
    },
  });
  await until("the deposit", () => landed);
  assert.equal(traded, false);
  await until("offers", () => open.length > 0);
  // It sells 8000 XLM for nothing: a tenth of all it has, where the limit is a twentieth.
  trade(true, 1n, 800_000n);
  await until("the stop", () => said.includes("stopped for today"));
  assert.equal(open.length, 0);
});

test("tokens somebody sends it do not hide a loss, before a restart or after it", async (t) => {
  Object.assign(balances, { [XLM]: 50_000n * UNIT, [DOLLAR]: 6000n * UNIT });
  open = [];
  trades = [];
  delete (saved as { day?: unknown }).day;
  const { said, stop } = await start(t);
  await until("offers", () => open.length > 0);
  balances[DOLLAR]! += 5000n * UNIT;
  await sleep(600);
  // Two losses of 3% each, with the limit at 5%.
  trade(true, 1n, 200_000n);
  await sleep(600);
  assert(!said.includes("stopped for today"));
  await stop();
  const { said: later } = await start(t);
  await until("offers again", () => open.length > 0);
  trade(true, 1n, 200_000n);
  await until("the stop", () => later.includes("stopped for today"));
  assert.equal(open.length, 0);
});

test("a loss that no round of the old day saw counts in the new one", async (t) => {
  const today = saved as { day?: { date: string } };
  for (const away of [true, false]) {
    Object.assign(balances, { [XLM]: 50_000n * UNIT, [DOLLAR]: 6000n * UNIT });
    open = [];
    trades = [];
    delete today.day;
    let { said, stop } = await start(t);
    await until("offers", () => open.length > 0 && said.includes("quoting"));
    if (away) await stop();
    trade(true, 1n, 800_000n);
    today.day!.date = "2026-01-01";
    if (away) ({ said, stop } = await start(t));
    await until("the stop", () => said.includes("stopped for today"));
    assert.equal(open.length, 0);
    // That loss is not held against the day after.
    height++;
    await sleep(600);
    today.day!.date = "2026-01-01";
    await until("offers the day after", () => open.length > 0);
    await stop();
  }
});

/** It loses 3%, with the limit at 5%, and ends. Then the session lets those blocks go. */
async function loseAndEnd(t: TestContext, isKilled = false) {
  t.after(() => (kept = 0n));
  afresh();
  const { said, stop } = await start(t);
  await until("offers", () => open.length > 0 && said.includes("quoting"));
  trade(true, 1n, 200_000n);
  height += 1000n;
  await sleep(600);
  const before = file.day;
  await stop();
  assert(!said.includes("stopped for today"));
  (saved as { day?: unknown }).day = structuredClone(isKilled ? before : file.day);
  height += 1000n;
  kept = height - 300n;
}
const day = () => (saved as { day?: { date: string } }).day!;

test("a loss from blocks that the session let go still counts after a stop, but not the day after", async (t) => {
  for (const isLater of [false, true]) {
    await loseAndEnd(t);
    if (isLater) day().date = "2026-01-01";
    const { said, stop } = await start(t);
    await until("offers again", () => open.length > 0);
    trade(true, 1n, 200_000n);
    if (isLater) await sleep(1000);
    else await until("the stop", () => said.includes("stopped for today"));
    assert.deepEqual([open.length > 0, said.includes("stopped for today"), said.includes("uncounted")], [isLater, !isLater, false]);
    await stop();
  }
});

test("a loss that the last round of a day counted is not held against the next one", async (t) => {
  t.after(() => (kept = 0n));
  afresh();
  let rests = false;
  const { said, stop } = await start(t, {}, undefined, () => rests);
  await until("offers", () => open.length > 0 && said.includes("quoting"));
  trade(true, 1n, 200_000n);
  rests = true;
  await until("sleep", () => said.at(-1) === "asleep");
  await stop();
  (saved as { day?: unknown }).day = structuredClone(file.day);
  day().date = "2026-01-01";
  height += 1000n;
  kept = height - 300n;
  const next = await start(t);
  await until("offers again", () => open.length > 0);
  trade(true, 1n, 200_000n);
  await sleep(1000);
  assert.deepEqual([open.length > 0, next.said.includes("stopped for today"), next.said.includes("uncounted")], [true, false, false]);
});

test("one that ends just after it fell asleep loses no day either, stopped or killed", async (t) => {
  t.after(() => (kept = 0n));
  for (const isKilled of [false, true]) {
    kept = 0n;
    afresh();
    let rests = false;
    const { said, stop } = await start(t, {}, undefined, () => rests);
    await until("offers", () => open.length > 0 && said.includes("quoting"));
    rests = true;
    await until("sleep", () => said.at(-1) === "asleep");
    await sleep(600);
    const its = structuredClone(file.day);
    await stop();
    (saved as { day?: unknown }).day = isKilled ? its : structuredClone(file.day);
    height += 1000n;
    kept = height - 300n;
    const next = await start(t);
    await until("offers again", () => open.length > 0);
    assert(!next.said.includes("uncounted"));
    await next.stop();
  }
});

test("a note that nothing can trade counts for nothing once an earlier version went on from that file", async (t) => {
  // That one reads and writes what it knows, and leaves the rest as it is. It writes its funds before it trades, and takes them out to refill.
  for (const isRefilling of [false, true]) {
    await loseAndEnd(t);
    const { began: _, ...its } = file.day!;
    assert(its.whole!.began);
    (saved as { day?: unknown }).day = structuredClone(isRefilling ? its : { ...its, began: its.whole!.began });
    const { said, stop } = await start(t);
    await until("the stop", () => said.includes("stopped for today"));
    assert.deepEqual([open.length, said.includes("uncounted")], [0, true]);
    await stop();
  }
});

test("a start on such a file that is stopped before its first count still writes a note of its own", async (t) => {
  t.after(() => ([behind, pricedAt] = [0n, () => Date.now()]));
  await loseAndEnd(t);
  kept = 0n;
  const { whole } = file.day!;
  (saved as { day?: unknown }).day = structuredClone({ ...file.day, began: whole!.began });
  file = {};
  const at = Date.now() - 6000;
  [behind, pricedAt] = [2000n, () => at];
  const { said, stop } = await start(t);
  await until("no price", () => said.includes("no fresh price"));
  assert.deepEqual(file, {});
  behind = 0n;
  await stop();
  assert(file.day?.whole);
  assert.equal(file.day.began, null);
});

test("one that was killed in a refill still knows the day's losses without the blocks", async (t) => {
  t.after(() => ([kept, isStill] = [0n, false], delete saved.deposit));
  for (const isAtRest of [false, true]) {
    kept = 0n;
    afresh();
    let fail = () => {};
    const deposit = () => new Promise((_, no) => (fail = () => no(new Error("fetch failed"))));
    const { said, stop } = await start(t, { deposit });
    await until("offers", () => open.length > 0 && said.includes("quoting"));
    trade(true, 1n, 200_000n);
    height += 1000n;
    await sleep(600);
    isStill = isAtRest;
    balances[XLM]! -= 43_000n * UNIT;
    // A session at rest makes a block now and then.
    if (isAtRest) setTimeout(() => height++, 1500);
    await until("the refill", () => said.includes("restocking"));
    const its = structuredClone(file.day);
    isStill = false;
    await sleep(300);
    fail();
    await stop();
    (saved as { day?: unknown }).day = its;
    Object.assign(balances, { [XLM]: 48_000n * UNIT, [DOLLAR]: 6000n * UNIT });
    height += 1000n;
    kept = height - 300n;
    const next = await start(t);
    await until("offers again", () => open.length > 0);
    trade(true, 1n, 200_000n);
    await until("the stop", () => next.said.includes("stopped for today"));
    assert(!next.said.includes("uncounted"));
    await next.stop();
  }
});

test("an answer from before its offers went in does not count as an empty book", async (t) => {
  t.after(() => ([early, pricedAt] = [undefined, () => Date.now()]));
  afresh();
  const { said } = await start(t);
  await until("offers", () => open.length > 0 && said.includes("quoting"));
  const at = Date.now() - 6000;
  [early, pricedAt] = [height - 1n, () => at];
  height += 1000n;
  await until("no price", () => said.includes("no fresh price"));
  await sleep(600);
  assert.deepEqual([open.length > 0, file.day!.whole], [true, undefined]);
});

test("a block that can still get a trade is not taken for counted", async (t) => {
  t.after(() => (isStill = false));
  afresh();
  const { said, stop } = await start(t);
  await until("offers", () => open.length > 0 && said.includes("quoting"));
  isStill = true;
  await stop();
  assert.deepEqual([open.length, file.day!.whole], [0, undefined]);
});

test("while it waits for a price and the list of trades is behind, it sends nothing and says why it waits", async (t) => {
  t.after(() => ([behind, pricedAt] = [0n, () => Date.now()]));
  afresh();
  const { said } = await start(t);
  await until("offers", () => open.length > 0 && said.includes("quoting"));
  const at = Date.now() - 6000;
  [behind, pricedAt] = [500n, () => at];
  await until("no price", () => said.at(-1) === "no fresh price");
  const before = puts;
  await sleep(2000);
  assert.deepEqual([puts, said.includes("retrying")], [before, false]);
});

test("each day keeps the block it began with, which is all that an earlier version reads", async (t) => {
  // Its first day, and one that such a version began.
  for (const isFirst of [true, false]) {
    afresh();
    const began = height;
    if (!isFirst) (saved as { day?: unknown }).day = { date: new Date().toISOString().slice(0, 10), block: String(began) };
    const { said, stop } = await start(t);
    await until("offers", () => open.length > 0 && said.includes("quoting"));
    trade(true, 1n, 200_000n);
    height += 1000n;
    await sleep(600);
    await stop();
    assert.equal(file.day!.block, String(began));
    day().date = "2026-01-01";
    const next = await start(t);
    await until("offers the day after", () => open.length > 0);
    await until("its first block", () => BigInt(file.day!.block!) > began + 1n);
    await next.stop();
  }
});

test("a trade counts once, also in the block that the next count begins with", async (t) => {
  afresh();
  const { said } = await start(t);
  await until("offers", () => open.length > 0 && said.includes("quoting"));
  trade(true, 1n, 200_000n);
  await sleep(600);
  // The newest 200 blocks are read again each time.
  for (const more of [200n, 1n, 1000n]) {
    height += more;
    await sleep(600);
  }
  assert(!said.includes("stopped for today"));
  trade(true, 1n, 200_000n);
  await until("the stop", () => said.includes("stopped for today"));
});

test("one that was killed has what it wrote down last, and none of the losses that yesterday saw", async (t) => {
  t.after(() => (kept = 0n));
  for (const isLater of [false, true]) {
    kept = 0n;
    afresh();
    const { said, stop } = await start(t);
    await until("offers", () => open.length > 0 && said.includes("quoting"));
    trade(true, 1n, 200_000n);
    height += 1000n;
    await sleep(600);
    const real = performance.now.bind(performance);
    const clock = t.mock.method(performance, "now", () => real() + 61_000);
    await sleep(1000);
    const its = structuredClone(file.day);
    await stop();
    clock.mock.restore();
    (saved as { day?: unknown }).day = its;
    kept = height - 300n;
    if (isLater) day().date = "2026-01-01";
    const next = await start(t);
    await until("offers again", () => open.length > 0);
    trade(true, 1n, 200_000n);
    if (isLater) await sleep(1000);
    else await until("the stop", () => next.said.includes("stopped for today"));
    assert.deepEqual([next.said.includes("stopped for today"), next.said.includes("uncounted")], [!isLater, false]);
    await next.stop();
  }
});

test("one that was killed with offers out stops for the day if the blocks after that are gone", async (t) => {
  t.after(() => (pricedAt = () => Date.now()));
  for (const [isLater, waits] of [[false, false], [false, true], [true, false], [true, true]]) {
    await loseAndEnd(t, true);
    if (isLater) day().date = "2026-01-01";
    const at = Date.now() - 6000;
    if (waits) pricedAt = () => at;
    const { said, stop } = await start(t);
    // The first price it finds can be an old one.
    if (waits) await until("no price", () => said.includes("no fresh price"));
    pricedAt = () => Date.now();
    await until("the stop", () => said.includes("stopped for today"));
    assert.deepEqual([open.length, said.includes("quoting"), said.includes("uncounted")], [0, false, true]);
    // The day after starts where this one ended.
    day().date = "2026-01-01";
    await until("offers the day after", () => open.length > 0);
    await stop();
  }
});

test("a long time without a price costs it no day, and hides no loss from before it", async (t) => {
  t.after(() => ([kept, pricedAt] = [0n, () => Date.now()]));
  afresh();
  const { said } = await start(t);
  await until("offers", () => open.length > 0 && said.includes("quoting"));
  trade(true, 1n, 200_000n);
  const at = Date.now() - 6000;
  pricedAt = () => at;
  await until("no price", () => said.at(-1) === "no fresh price");
  height += 1000n;
  kept = height - 300n;
  pricedAt = () => Date.now();
  assert(file.day!.whole);
  await until("offers again", () => open.length > 0);
  assert.equal(file.day!.whole, undefined, "its file still says that nothing can trade");
  assert(!said.includes("stopped for today"));
  trade(true, 1n, 200_000n);
  await until("the stop", () => said.includes("stopped for today"));
  assert(!said.includes("uncounted"));
});

test("somebody who trades with it all the time does not keep its offers where they are", async (t) => {
  Object.assign(balances, { [XLM]: 50_000n * UNIT, [DOLLAR]: 6000n * UNIT });
  open = [];
  trades = [];
  delete (saved as { day?: unknown }).day;
  t.after(() => (looked = () => {}));
  const { said } = await start(t);
  await until("offers", () => open.length > 0 && said.includes("quoting"));
  looked = () => {
    const best = open.find((o) => !o.buy);
    if (best) best.lots--;
  };
  const before = puts;
  await until("its offers taken away", () => puts > before);
});

function afresh() {
  Object.assign(balances, { [XLM]: 50_000n * UNIT, [DOLLAR]: 6000n * UNIT });
  open = [];
  trades = [];
  delete (saved as { day?: unknown }).day;
}

test("new offers hold what the last ones did, until somebody trades with it", async (t) => {
  afresh();
  t.after(() => (priced = 40_000_000n));
  await start(t);
  const sums = () => [true, false].map((buy) => side(buy).reduce((sum, o) => sum + locks(o)[1], 0n));
  /** A little higher, until all its offers are at that. */
  const move = async () => {
    const [before, last] = [puts, open];
    priced += 40_000n;
    await until("offers at the new price", () => puts > before && open.length === 16 && open[0]!.price > last[0]!.price);
  };
  await until("offers", () => open.length === 16);
  const first = sums();
  await move();
  assert.deepEqual(sums(), first);
  // Too few lots to make new offers for them alone.
  const best = side(false)[0]!;
  best.lots -= 100n;
  balances[DOLLAR]! += 100n * best.price;
  const left = sums();
  await move();
  assert.notEqual(sums()[1], left[1]);
  assert.notEqual(sums()[1], first[1]);
  const after = sums();
  await move();
  assert.deepEqual(sums(), after);
  // Somebody trades while its next offers are on the way, which hold the same once more. Those after them don't.
  landing = () => {
    landing = () => {};
    const ask = side(false)[0]!;
    ask.lots -= 100n;
    balances[DOLLAR]! += 100n * ask.price;
  };
  await move();
  assert.deepEqual(sums(), after);
  await move();
  assert.notEqual(sums()[1], after[1]);
});

test("it says when others leave its offers no room, and quotes again when there is some", async (t) => {
  afresh();
  full = true;
  t.after(() => (full = false));
  const { said } = await start(t);
  await until("word of it", () => said.includes("no room in the book"));
  assert(!said.includes("quoting"));
  full = false;
  await until("offers", () => open.length > 0 && said.at(-1) === "quoting");
});

test("its offers end soon after the price they were made at, and are made again before that", async (t) => {
  afresh();
  const { said } = await start(t);
  await until("offers", () => open.length > 0 && said.includes("quoting"));
  const first = Number(open[0]!.until);
  for (const o of open) assert(Number(o.until) > Date.now() / 1000 + 5 && Number(o.until) <= Date.now() / 1000 + 10);
  await until("new ones", () => open.length > 0 && open[0]!.until > first);
  assert(Date.now() / 1000 < first);
});

test("a price that grew old while it counted trades is not one to quote at", async (t) => {
  afresh();
  const at = Date.now();
  [pricedAt, reading, oldest] = [() => at, 5500, 0];
  t.after(() => ([pricedAt, reading] = [() => Date.now(), 0]));
  const { said } = await start(t);
  await until("no price", () => said.includes("no fresh price"));
  assert.equal(oldest, 0);
});

test("while the session's clock is behind its price, it offers nothing and fills nobody's order", async (t) => {
  afresh();
  t.after(() => ([theirs, pricedAt] = [[], () => Date.now()]));
  const { said } = await start(t);
  await until("its offers are in the book", () => open.length === 16);
  const at = Date.now() + 8000;
  pricedAt = () => at;
  await until("they are gone", () => !open.length && said.at(-1) === "its price is from later than this computer's clock");
  const cheapest = 41_000_000n;
  theirs = [{ price: cheapest, lots: 5n }];
  const before = puts;
  // The clock is nearly there again, but the price is as old as before.
  await sleep(7500);
  assert.deepEqual([puts, open.length, theirs.length], [before, 0, 1]);
  pricedAt = () => Date.now();
  await until("its offers are back", () => open.length > 0);
});

test("a price that jumps takes its offers away, until the new one has held", async (t) => {
  const { said } = await start(t);
  await until("its offers are in the book", () => open.length === 16);
  priced = 20_000_000n;
  t.after(() => (priced = 40_000_000n));
  await until("they are gone", () => !open.length && said.at(-1) === "the price jumped");
  await sleep(600);
  assert.equal(open.length, 0);
});

test("a clock that was a day ahead and is set right does not hold it up for that day", async (t) => {
  afresh();
  t.after(() => (priced = 40_000_000n));
  const [date, time] = [Date.now, performance.now.bind(performance)];
  const clock = t.mock.method(Date, "now", () => date() + 86_400_000);
  const { said } = await start(t);
  await until("its offers are in the book", () => open.length === 16);
  priced = 20_000_000n;
  await until("they are gone", () => !open.length && said.at(-1) === "the price jumped");
  clock.mock.restore();
  await sleep(600);
  assert.equal(open.length, 0);
  t.mock.method(performance, "now", () => time() + 61_000);
  await until("offers again", () => open.length === 16);
});

for (const arrives of [true, false]) test(`nor is a refill held up by it, ${arrives ? "the one after" : "nor one that does not arrive"}`, async (t) => {
  // So that it ends whatever it waits for.
  t.after(() => (balances[XLM] = 50_000n * UNIT));
  afresh();
  balances[XLM] = 1000n * UNIT;
  const [date, time] = [Date.now, performance.now.bind(performance)];
  const clock = t.mock.method(Date, "now", () => date() + 86_400_000);
  let sent = 0;
  const deposit = async (_from: unknown, _token: unknown, _to: unknown, amount: bigint) => {
    sent++;
    if (arrives) balances[XLM]! += amount;
    return "hash";
  };
  const { said } = await start(t, { deposit }, undefined, () => true);
  await until("the refill", () => (arrives ? said.at(-1) === "asleep" : sent === 1));
  await sleep(300);
  clock.mock.restore();
  balances[XLM] = 1000n * UNIT;
  // Ten minutes between two refills, and a minute and a half for a deposit.
  t.mock.method(performance, "now", () => time() + (arrives ? 601_000 : 91_000));
  await until("the end of the wait", () => (arrives ? sent === 2 : said.includes("retrying")));
});

test("after a gap in the prices it does not take silence for calm", async (t) => {
  const gap = () => Math.min(...side(false).map((o) => Number(o.price))) - Math.max(...side(true).map((o) => Number(o.price)));
  const calm = await start(t);
  await until("its offers are in the book", () => open.length === 16);
  const usual = gap();
  await calm.stop();
  since = BigInt(Math.floor(Date.now() / 1000));
  t.after(() => (since = 0n));
  replace([]);
  await start(t);
  await until("they are there again", () => open.length === 16);
  assert(gap() > 3 * usual, `${gap()} is no wider than ${usual}`);
});

test("an address without a book is not kept, so the right one is taken after it", async (t) => {
  const { app, approved } = saved;
  t.after(() => Object.assign(saved, { app, approved }));
  Object.assign(saved, { app: undefined, approved: undefined });
  const gifts: unknown[] = [];
  const more = { faucet: async (to: unknown) => void gifts.push(to), approve: async () => {} };
  await assert.rejects(start(t, more, "ADDRESS"), /ADDRESS|base58/i);
  await assert.rejects(start(t, more, DOLLAR), /no such contract/);
  assert.deepEqual([saved.app, gifts.length], [undefined, 0]);
  await start(t, more, XLM);
  assert.deepEqual([saved.app, gifts.length], [XLM, 1]);
  await assert.rejects(start(t, more, DOLLAR), /belongs to another book/);
});

test("a wrong address that was written down gives way to the right one, but a book of its own does not", async (t) => {
  const { app, approved } = saved;
  t.after(() => Object.assign(saved, { app, approved, home: undefined }));
  const approve = async () => {};
  Object.assign(saved, { app: DOLLAR, approved: undefined, home: "its record" });
  await assert.rejects(start(t, { approve }, XLM), /belongs to another book/);
  saved.home = undefined;
  await start(t, { approve }, XLM);
  assert.deepEqual([saved.app, saved.approved], [XLM, XLM]);
});

test("it does not quote on a book in other lots", async (t) => {
  await start(t, {}, XLM);
  book.lot *= 2n;
  t.after(() => (book.lot /= 2n));
  await assert.rejects(start(t, {}, XLM), /in other lots/);
});

test("with nobody there it takes its offers away, and has them back within a second of the first who comes", async (t) => {
  afresh();
  let rests = false;
  const { said } = await start(t, {}, undefined, () => rests);
  await until("offers", () => open.length > 0 && said.at(-1) === "quoting");
  rests = true;
  await until("sleep", () => !open.length && said.at(-1) === "asleep");
  const before = puts;
  await sleep(1000);
  assert.equal(puts, before, "it sends nothing while it sleeps");
  rests = false;
  const from = Date.now();
  await until("offers again", () => open.length > 0);
  assert(Date.now() - from < 1000, `${Date.now() - from} ms`);
});

test("it fetches the tokens it has run low on while nobody is there, so that the first who comes finds offers", async (t) => {
  afresh();
  balances[XLM] = 1000n * UNIT;
  let rests = true;
  const deposit = async (_from: unknown, _token: unknown, _to: unknown, amount: bigint) => ((balances[XLM]! += amount), "hash");
  const { said } = await start(t, { deposit }, undefined, () => rests);
  await until("sleep", () => said.at(-1) === "asleep");
  assert(said.includes("stocked"), `${said}`);
  assert.equal(open.length, 0);
  rests = false;
  const from = Date.now();
  await until("offers", () => open.length > 0);
  assert(Date.now() - from < 1000, `${Date.now() - from} ms`);
});

for (const [losses, lots] of [["one loss over the limit", 800_000n], ["two that are over it together", 200_000n]] as const)
  test(`days that begin while nobody is there are told apart after a restart too: ${losses}`, async (t) => {
    afresh();
    const today = saved as { day?: { date: string } };
    let rests = false;
    const first = await start(t, {}, undefined, () => rests);
    await until("offers", () => open.length > 0);
    trade(true, 1n, lots);
    rests = true;
    await until("rest", () => ["asleep", "stopped for today"].includes(first.said.at(-1)!) && !open.length);
    height++;
    await sleep(600);
    today.day!.date = "2026-01-01";
    await until("the new day", () => today.day!.date !== "2026-01-01");
    await first.stop();
    rests = false;
    const { said } = await start(t, {}, undefined, () => rests);
    await until("offers after the restart", () => open.length > 0);
    trade(true, 1n, 200_000n);
    await sleep(1000);
    assert(!said.includes("stopped for today"), `${said}`);
  });

test("a loss is not held against a later day because it was restarted while nobody was there", async (t) => {
  afresh();
  const today = saved as { day?: { date: string; block?: string } };
  const { stop } = await start(t);
  await until("offers", () => open.length > 0);
  // Two losses of 3% each, days apart, with the limit at 5%.
  trade(true, 1n, 200_000n);
  await sleep(600);
  await stop();
  height++;
  let rests = true;
  const { said } = await start(t, {}, undefined, () => rests);
  await until("sleep", () => said.at(-1) === "asleep");
  await sleep(600);
  today.day!.date = "2026-01-01";
  await until("the new day", () => today.day!.date !== "2026-01-01");
  rests = false;
  await until("offers again", () => open.length > 0);
  trade(true, 1n, 200_000n);
  await sleep(1000);
  assert(!said.includes("stopped for today"), `${said}`);
});

test("an order left in the book does not keep it up, and still fills once its price comes, never at an old one", async (t) => {
  afresh();
  t.after(() => ([theirs, priced, pricedAt] = [[], 40_000_000n, () => Date.now()]));
  let rests = false;
  const { said } = await start(t, {}, undefined, () => rests);
  await until("offers", () => open.length === 16 && said.at(-1) === "quoting");
  const cheapest = side(false).map((o) => o.price).reduce((a, b) => (a < b ? a : b));
  theirs = [{ price: (cheapest * 993n) / 1000n, lots: 5n }];
  rests = true;
  await until("sleep", () => !open.length && said.at(-1) === "asleep");
  const before = puts;
  await sleep(1500);
  assert.deepEqual([puts, said.at(-1), theirs.length], [before, "asleep", 1]);
  // The price is there now, in no jump, but it is from too long ago.
  const at = Date.now() - 6000;
  [priced, pricedAt] = [39_400_000n, () => at];
  await until("no price", () => said.at(-1) === "no fresh price");
  await sleep(1000);
  assert.deepEqual([puts, theirs.length], [before, 1]);
  [pricedAt, oldest] = [() => Date.now() - 1000, 0];
  await until("the order filled", () => !theirs.length);
  assert(oldest >= 1000 && oldest < 5000, `at a price ${oldest} ms old`);
  await until("sleep again", () => !open.length && said.at(-1) === "asleep");
});

test("without an offer it doesn't say that it quotes", async (t) => {
  afresh();
  // Too small a part of its funds for the least offer.
  const { said } = await start(t, {}, undefined, undefined, { use: 1e-9 });
  await until("a word on it", () => said.length > 0);
  await sleep(600);
  assert.deepEqual([open, said], [[], ["nothing to offer"]]);
});
