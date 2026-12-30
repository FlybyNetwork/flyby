import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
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
  namedExports: { ...sdk, lasting: async () => {}, run: async (_: unknown, orders: Omit<Order, "id">[]) => ({ receipt: replace(orders) }) },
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
/** One trade a page. */
const getEvents = async ({ start, cursor }: { start?: { anchor: { blockHeight: bigint } }; cursor?: string }) => {
  if (reading) await sleep(reading);
  const at = cursor ? Number(cursor) : trades.findIndex((t) => t.blockHeight >= start!.anchor.blockHeight);
  return {
    events: at < 0 ? [] : trades.slice(at, at + 1),
    nextCursor: at < 0 || at + 1 >= trades.length ? null : String(at + 1),
    latestIndexedBlockHeight: height,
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
            return { value: { bids: side(true), asks: side(false) } };
          },
        },
      },
    },
  },
});
const saved: Record<string, string | undefined> = { stellar: "11".repeat(32), engine: "22".repeat(32), app: XLM, approved: XLM };
mock.module("../../saved.ts", {
  namedExports: { load: () => saved, save: () => {}, gather: async () => {}, sameCode: () => {} },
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

async function start(t: TestContext, more: object = {}, app?: string, isAlone?: MakerOptions["isAlone"]) {
  const said: string[] = [];
  const maker = await startMaker({ ...flyby, ...more } as unknown as Flyby, {
    file: "", app, settings: DEFAULTS, stock: STOCK, isAlone, report: (e) => said.push((e as { kind: string }).kind),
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
