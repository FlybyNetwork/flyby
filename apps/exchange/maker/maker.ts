// Runs a market maker on an order book through a public Flyby gateway. The first
// one also puts the book there; it has no owner, so anyone may quote beside it.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { deploy, engineAddress, type Flyby, gas, lasting, oldestKept, run, toEngine, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { toBase58 } from "@thruputchain/client";
import type { Signs } from "../../alive.ts";
import { gather, load, sameCode, save } from "../../saved.ts";
import { answers } from "../src/book.ts";
import { Exchange, exchange } from "../src/exchange.ts";
import { FEED, fromFeed, LEAST, LOT } from "../src/market.ts";
import { makeHome, startSaver, stellarOf, WASM } from "./saver.ts";
import { close, edgeAt, type Funds, level, type Offer, quotes, result, scarce, type Settings, type Trade, worth } from "./quotes.ts";

const CODE = new URL("../../../contracts/engine/exchange.rv32a", import.meta.url);
/** A price older than this is not one to trade at. */
const STALE_MS = 5000;
/** A price from so much later than now is one that stands still, as the session's clock was set back, or this computer's is behind. */
const AHEAD_MS = 1000;
/** Its offers end this many seconds after the price they were made at, so that they do not
 * outlive it by long. It makes them again when half of that is over. */
const LASTS = 10;
const ROUND_MS = 250;
/** Rounds in a row that somebody traded into, before it takes its offers away to count. */
const MISSES = 4;
/** Blocks the list of trades may be behind: about two seconds. */
const LATE = 200n;
const RESTOCK_MS = 600_000;
/** How often it writes down what its trades came to. */
const STORE_MS = 60_000;
/** A price this much off the one before, as a part of it, has to hold for a while first. */
const JUMP = 0.02;
const HOLDS_MS = 60_000;
/** Seconds after a gap in the prices before the feed knows again how much they move, and what
 * is taken as the usual move until it first does. */
const WARM = 30n;
const UNKNOWN = 0.005;
/** More than it will ever trade, so that it need not be asked again. */
const ENOUGH = 1n << 100n;
const { config, depth, place, orders } = Exchange.v0_1;
const { TradeEvent } = exchange.v0_1;

/** What the trades of the blocks `from` up to and without `next` come to. */
interface Sum {
  from: string;
  next: string;
  lots: number;
  spent: number;
}

interface Saved {
  stellar: string;
  engine: string;
  app?: string;
  approved?: string;
  /** Of a book of its own: the contract on Stellar that its record is from. */
  home?: string;
  /** The book that has had that record. */
  lent?: string;
  /** The deposit under way, so that a restart does not make a second one. */
  deposit?: string;
  /** What the book was made from. */
  hash?: string;
  day?: {
    date: string;
    /** Where the day began. An earlier version writes and reads only this, and none of the sums. */
    block?: string;
    /** All of today's trades. The session may have let their blocks go by the next start. */
    all?: Sum;
    /** Those since its loss was last looked at, which the next day begins with. */
    unseen?: Sum;
    /** Both with the newest blocks too, while it has nothing in the book. Then no trade is missing, even if the blocks after them are gone. */
    whole?: { all: Sum; unseen: Sum; began?: Funds };
    /** The funds its loss is a part of. In a file with `whole` they are in there, and this is null. */
    began?: Funds | null;
    stopped?: boolean;
  };
}

export interface MakerOptions {
  /** Keys and progress; reusing it resumes the same maker. */
  file: string;
  /** Quote on this book instead of one of its own. */
  app?: string;
  settings: Settings;
  /** What it brings from the test network's faucets, in units of each token. */
  stock: { base: bigint; quote: bigint };
  /** Whether nobody is there to trade. It then offers nothing, but still answers an order that its price has come to. */
  isAlone?: () => boolean;
  report: (event: Record<string, unknown>) => void;
  signs?: Signs;
}

const today = () => new Date().toISOString().slice(0, 10);

export async function startMaker(flyby: Flyby, { file, app: joined, settings, stock, isAlone, report, signs }: MakerOptions) {
  const { client, status } = flyby;
  const saved: Saved = load(file, () => {
    const seed = () => randomBytes(32).toString("hex");
    return { stellar: seed(), engine: seed() };
  });
  /** Whether its file says that it has nothing in the book. */
  let isEmptyNoted = false;
  const store = () => {
    const { day } = saved;
    // An earlier version doesn't know `whole` and leaves it there. But it puts funds in place of this null before it trades, and never a null.
    save(file, day?.whole ? { ...saved, day: { ...day, began: null, whole: { ...day.whole, began: day.began } } } : saved);
    isEmptyNoted = !!day?.whole;
  };
  if (saved.day?.whole) {
    if (saved.day.began === null) saved.day.began = saved.day.whole.began;
    else saved.day.whole = undefined;
    isEmptyNoted = !!saved.day.whole;
  }
  let last: Promise<unknown> = Promise.resolve();
  /** One transaction of `owner` after the other, as two at once would have the same number. */
  const inTurn = <T>(send: () => Promise<T>) => {
    const sent = last.then(send);
    last = sent.catch(() => {});
    return sent;
  };
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));
  const me = wallet.account.address;
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const found = ["XLM", "TESTUSD"].map((symbol) => status.tokens.find((t) => t.symbol === symbol));
  const feedAt = status.feeds.find((f) => f.name === FEED);
  if (!found[0] || !found[1] || !feedAt) throw new Error("This session lacks the tokens or the price this needs");
  const [base, quote] = found.map((t) => engineAddress(t!.engine)) as [typeof me, typeof me];
  const feed = engineAddress(feedAt.engine);

  // One it never approved was a wrong address, unless it made that book itself.
  if (joined && saved.app && joined !== saved.app && (saved.approved || saved.home)) throw new Error(`${file} belongs to another book, ${saved.app}`);
  // Before it's written down, or a wrong address would keep the right one out.
  if (joined) {
    // In other lots its prices and amounts would all be wrong, and so would its count of a loss.
    const { value: book } = await config.view({ client, address: engineAddress(joined), args: undefined });
    const ours = toBase58(book.base) === toBase58(base) && toBase58(book.quote) === toBase58(quote);
    if (!ours || book.lot !== BigInt(LOT) || book.least !== BigInt(LEAST)) throw new Error("That book trades another pair, or in other lots");
    if (saved.app) saved.app = joined;
  }
  if (!joined) sameCode(saved, [readFileSync(CODE), readFileSync(WASM)], report);
  if (!saved.app) {
    await flyby.faucet(me, owner.publicKey());
    if (joined) saved.app = joined;
    else {
      if (!saved.home) {
        saved.home = await makeHome(flyby, owner);
        store();
      }
      const link = { port: engineAddress(status.port), home: toEngine(saved.home) };
      const setUp = { base, quote, lot: BigInt(LOT), least: BigInt(LEAST), feed, link };
      const app = await deploy(wallet, readFileSync(CODE), 150n * TOKEN, (at) =>
        Exchange.v0_1.initialize.invocation(at, gas(), setUp),
      );
      await lasting(flyby);
      saved.app = toBase58(app);
      report({ kind: "deployed", app: saved.app });
    }
    store();
  }
  const app = engineAddress(saved.app);
  if (saved.approved !== saved.app) {
    for (const token of [base, quote]) await flyby.approve(wallet, token, app, ENOUGH);
    await lasting(flyby);
    saved.approved = saved.app;
    store();
  }

  /** The block from which on it has had nothing in the book. */
  let emptyAt: bigint | undefined;
  /** The block of its last call. An answer from before that says nothing of what is in the book now. */
  let putAt = 0n;
  /** Before its offers are out, so that its file never says that nothing is while something can trade. */
  function offers() {
    emptyAt = undefined;
    if (saved.day) saved.day.whole = undefined;
    if (isEmptyNoted) store();
  }

  /** What it placed last, and all it had then. Once either is another, somebody traded with it, maybe while its call was on the way, or the
   * book had no room for all of its offers. */
  let placed = "";
  const amounts = (list: Offer[], funds: Funds) => JSON.stringify([list.map(({ buy, price, lots }) => [buy, price, lots]), Math.round(funds.base * LOT), funds.quote]);

  /** Says how many of the new offers found no room. */
  async function put(wanted: Offer[], until = 0) {
    if (wanted.length) offers();
    const { receipt } = await run(
      wallet,
      place.invocation(app, gas(), {
        orders: wanted.map((o) => ({ buy: o.buy, price: BigInt(o.price), lots: BigInt(o.lots), rest: true, until: BigInt(until) })),
        replace: true,
      }),
      place,
    );
    putAt = receipt.blockHeight;
    if (!wanted.length) emptyAt = putAt;
    return answers(receipt).filter((o) => !o.open && !o.traded).length;
  }

  async function mine() {
    const { value, stateBlockHeight } = await orders.view({ client, address: app, args: { owner: me } });
    if (value.bids.length || value.asks.length) offers();
    else if (stateBlockHeight >= putAt) emptyAt ??= stateBlockHeight;
    const side = (buy: boolean, list: typeof value.bids) =>
      list.map((o) => ({ id: Number(o.id), buy, price: Number(o.price), lots: Number(o.lots), until: Number(o.until) }));
    return [...side(true, value.bids), ...side(false, value.asks)];
  }

  /** Its offers and all it has, or nothing if somebody traded with it meanwhile. */
  async function holdings() {
    const open = await mine();
    const [inBase, inQuote] = await Promise.all([flyby.balance(base, me), flyby.balance(quote, me)]);
    const after = await mine();
    if (JSON.stringify(open) !== JSON.stringify(after)) return;
    const funds: Funds = { base: Number(inBase) / LOT, quote: Number(inQuote) };
    for (const { buy, price, lots } of open) {
      if (buy) funds.quote += price * lots;
      else funds.base += lots;
    }
    return { open, funds };
  }

  const filters = [TradeEvent.filter({ addresses: [app], topics: { maker: me } }), TradeEvent.filter({ addresses: [app], topics: { taker: me } })];
  const sumFrom = (block: bigint | string): Sum => ({ from: String(block), next: String(block), lots: 0, spent: 0 });
  /** With the trades that are new to it, up to block `until`. */
  function plus(sum: Sum, trades: (Trade & { block: bigint })[], until: bigint): Sum {
    const from = BigInt(sum.next);
    if (until <= from) return sum;
    const its = trades.filter(({ block }) => block >= from && block < until).map((t) => ({ ...t, lots: t.bought ? t.lots : -t.lots }));
    return { ...sum, next: String(until), lots: its.reduce((all, t) => all + t.lots, sum.lots), spent: its.reduce((all, t) => all + t.lots * t.price, sum.spent) };
  }
  /** Adds the day's new trades to its sums, and returns the newest, which are read again each time: more can join them, and a kill can
   * undo the last. Without all of the trades its loss is not known, so then it stops for the day. */
  async function count(day: NonNullable<Saved["day"]>, tip: bigint) {
    day.all ??= sumFrom(day.block ?? tip);
    day.unseen ??= day.all;
    day.block = day.all.from;
    const from = BigInt(day.all.next);
    const trades: (Trade & { block: bigint })[] = [];
    let cursor: string | null = null;
    let upTo: bigint | undefined;
    do {
      const page: Awaited<ReturnType<typeof client.getEvents>> = await client.getEvents(
        cursor ? { filters, cursor } : { filters, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: from } } },
      ).catch((e) => {
        const oldest = oldestKept(e);
        if (oldest !== undefined && oldest > from && day.whole) {
          const after = (sum: Sum) => (BigInt(sum.next) < oldest ? { ...sum, next: String(oldest) } : sum);
          [day.all, day.unseen] = [after(day.whole.all), after(day.whole.unseen)];
        } else if (oldest !== undefined && oldest > from) {
          // While it waits this can still be an earlier day, whose stop would not hold it up today.
          if (day.date !== today()) throw e;
          report({ kind: "uncounted", from: Number(from), until: Number(oldest) });
          day.stopped = true;
          store();
        }
        throw e;
      });
      if (page.latestIndexedBlockHeight + LATE < tip) throw new Error("The session's list of trades is behind");
      upTo ??= page.latestIndexedBlockHeight;
      for (const { event, blockHeight } of page.events) {
        const one = TradeEvent.decode(event);
        if (!one) throw new Error("A trade it cannot read");
        const { buy, price, lots } = one.fields;
        const offered = one.topics.maker.join() === me.join();
        trades.push({ block: blockHeight, bought: offered ? !buy : buy, price: Number(price), lots: Number(lots) });
      }
      cursor = page.nextCursor;
    } while (cursor);
    const sums = (until: bigint) => ({ all: plus(day.all!, trades, until), unseen: plus(day.unseen!, trades, until) });
    day.whole = emptyAt !== undefined && emptyAt < upTo! ? sums(upTo!) : undefined;
    Object.assign(day, sums(upTo! - LATE));
    const next = BigInt(day.all.next);
    return { all: day.all, newest: trades.filter(({ block }) => block >= next), upTo: upTo! };
  }
  /** Counts to the end while it does not trade: the session may let the blocks go before it does again. */
  async function finish(tip: bigint) {
    const { day } = saved;
    if (!day || day.stopped || (day.whole && isEmptyNoted)) return;
    // What fails is tried again each round, and it offers nothing before that worked.
    if (day.whole || (await count(day, tip).then(() => true, () => false))) store();
  }
  /** Takes its offers away and counts to the end. The list of trades can be a moment behind. */
  async function end() {
    await put([]);
    for (let tries = 0; tries < 30 && saved.day && !saved.day.stopped && !isEmptyNoted; tries++) await finish(emptyAt!).then(() => sleep(100));
  }

  /** Fetches test tokens of whichever kind has run low. */
  async function restock(price: number) {
    const [b, q] = await Promise.all([flyby.balance(base, me), flyby.balance(quote, me)]);
    const { base: needsBase, quote: needsQuote } = scarce(price, { base: Number(b) / LOT, quote: Number(q) }, settings, stock);
    if (needsBase || saved.deposit) {
      if (!saved.deposit) await gather(status.network, owner, stock.base);
      const hash = await inTurn(() => flyby.deposit(owner, found[0]!.stellar, me, stock.base, {
        get: () => saved.deposit,
        set: (xdr) => {
          saved.deposit = xdr;
          store();
        },
      }));
      for (const end = performance.now() + 90_000; (await flyby.balance(base, me)) < stock.base; await sleep(200)) {
        if (performance.now() > end) throw new Error("The deposit did not arrive");
      }
      await lasting(flyby);
      saved.deposit = undefined;
      store();
      report({ kind: "stocked", symbol: "XLM", hash });
    }
    if (needsQuote) {
      // The faucet may answer without dollars, and the other apps here share its limit.
      for (let tries = 0; (await flyby.balance(quote, me)) < q + stock.quote; tries++) {
        if (tries === 10) throw new Error("The faucet gives no TESTUSD");
        await flyby.faucet(me);
      }
      report({ kind: "stocked", symbol: "TESTUSD" });
    }
  }

  let stored = -Infinity;
  let missed = 0;
  let heard = { at: 0n, when: 0 };
  let restocked = -Infinity;
  let steady = { price: 0, from: 0 };
  let moved: number | undefined;
  let state = "";
  /** Says each change once, not each round. */
  const now = (next: string, more: object = {}) => {
    if (next !== state) report({ kind: next, ...more });
    state = next;
  };

  /** Takes its offers away, and says what others have in the book. */
  async function alone() {
    if ((await mine()).length) await put([]);
    return (await depth.view({ client, address: app, args: undefined })).value;
  }

  async function round() {
    const { value: latest, stateBlockHeight: tip } = await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined });
    if (latest && latest.at !== heard.at) heard = { at: latest.at, when: performance.now() };
    const isAhead = () => Number(heard.at / 1_000_000n) - Date.now() > AHEAD_MS;
    const old = () => {
      const age = Date.now() - Number(heard.at / 1_000_000n);
      return age > STALE_MS || isAhead() || performance.now() - heard.when > STALE_MS;
    };
    const wait = async (why = "no fresh price") => {
      if ((await mine()).length) await put([]);
      await finish(tip);
      now(why);
    };
    if (!latest || old()) return wait(isAhead() ? "its price is from later than this computer's clock" : undefined);
    const price = fromFeed(Number(latest.price));
    // A wrong price would not even look like a loss, as trades are counted at it.
    const jumped = steady.price > 0 && Math.abs(price / steady.price - 1) > JUMP;
    steady = { price, from: jumped ? performance.now() + HOLDS_MS : steady.from };
    if (performance.now() < steady.from) return wait("the price jumped");
    // A deposit on its way is seen through first.
    const others = isAlone?.() && !saved.deposit ? await alone() : undefined;
    const held = await holdings();
    if (!held) {
      // Whoever trades with it all the time must not hold its offers at an old price.
      if (++missed % MISSES === 0) await put([]);
      return;
    }
    missed = 0;
    const { open, funds } = held;
    const date = today();
    if (saved.day?.date !== date) {
      // Its offers can trade while it is away, so a new day has what the last one did not count.
      const last = saved.day?.stopped ? undefined : saved.day;
      saved.day = { date, block: last?.unseen?.from ?? last?.block, all: last?.unseen, whole: last?.whole && { ...last.whole, all: last.whole.unseen } };
    }
    const { day } = saved;
    if (day.stopped) {
      // The engine can lose its newest block, and with it the call that took these away.
      if (open.length) await put([]);
      return now("stopped for today");
    }
    const low = Object.values(scarce(price, funds, settings, stock)).includes(true);
    // It does not trade while a deposit is on its way, or its arrival could not be told.
    if (saved.deposit || (low && performance.now() - restocked > RESTOCK_MS)) {
      // With nothing on offer, no trade can slip in after the count.
      if (open.length) return void (await put([]));
      await end();
      day.began = undefined;
      store();
      now("restocking");
      // If this fails with nothing on its way, it trades on and asks again in a minute.
      restocked = performance.now() - RESTOCK_MS + 60_000;
      await restock(price);
      restocked = performance.now();
      return;
    }
    if (!day.began) {
      day.began = funds;
      store();
    }
    const { all, newest, upTo } = await count(day, tip);
    const made = all.lots * price - all.spent + result(newest, price);
    day.unseen = sumFrom(upTo);
    if (day.whole) day.whole.unseen = day.unseen;
    if (made < -settings.loss * worth(day.began, price)) {
      if (open.length) await put([]);
      day.stopped = true;
      store();
      return now("stopped for today", { made });
    }
    if ((day.whole && !isEmptyNoted) || performance.now() - stored > STORE_MS) {
      store();
      stored = performance.now();
    }
    const seen = fromFeed(Number(latest.fast > latest.slow ? latest.fast : latest.slow));
    const warm = latest.at / 1_000_000_000n >= latest.since + WARM;
    if (warm) moved = seen;
    const move = warm ? seen : Math.max(seen, moved ?? price * UNKNOWN);
    const wanted = quotes(price, move, funds, settings);
    // Counting a day of trades can take longer than the price is good for.
    if (old()) return wait();
    const meets = (o: Offer) => (o.buy ? others!.asks.some((a) => Number(a.price) <= o.price) : others!.bids.some((b) => Number(b.price) >= o.price));
    if (others && !wanted.some(meets)) return now("asleep");
    const second = Number(latest.at / 1_000_000_000n);
    const last = open.every((o) => o.until - second > LASTS / 2);
    const same = last && close(open, wanted, price, edgeAt(price, move, settings));
    let out = 0;
    if (!same) {
      const next = amounts(open, funds) === placed ? level(wanted, open, price, funds, settings) : wanted;
      out = await put(next, second + LASTS);
      placed = amounts(next, funds);
    }
    if (out) now("no room in the book", { offers: out });
    else if (!wanted.length) now("nothing to offer", { price, why: "with its funds and settings no offer is as large as the book asks for" });
    else now("quoting", { price });
  }

  let stopping = false;
  const work = (async () => {
    while (!stopping) {
      try {
        await round();
      } catch (e) {
        now("retrying", { why: e instanceof Error ? e.message : String(e) });
        // Offers it cannot move are offers at yesterday's price.
        await put([]).catch(() => {});
        await sleep(1000);
      }
      await sleep(ROUND_MS);
    }
  })();

  // A book from before there was a record goes on without one.
  const endSaves = saved.home ? startSaver(flyby, {
    wallet, app, home: saved.home, stellar: stellarOf(flyby, owner, saved.home, app, inTurn), isAlone, isPaying: () => !!saved.deposit, report, signs,
    hadIt: saved.lent === saved.app,
    came: () => {
      saved.lent = saved.app;
      store();
    },
  }) : undefined;

  return {
    app,
    me,
    home: saved.home,
    stop: async () => {
      stopping = true;
      endSaves?.();
      await work;
      await end();
    },
  };
}
