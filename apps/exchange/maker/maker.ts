// Runs a market maker on an order book through a public Flyby gateway. The first
// one also puts the book there; it has no owner, so anyone may quote beside it.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { deploy, engineAddress, type Flyby, gas, lasting, run, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { toBase58 } from "@thruputchain/client";
import { gather, load, sameCode, save } from "../../saved.ts";
import { answers } from "../src/book.ts";
import { Exchange, exchange } from "../src/exchange.ts";
import { FEED, fromFeed, LEAST, LOT } from "../src/market.ts";
import { close, edgeAt, type Funds, type Offer, quotes, refillAt, restocks, result, type Settings, type Trade, worth } from "./quotes.ts";

const CODE = new URL("../../../contracts/engine/exchange.rv32a", import.meta.url);
/** A price older than this is not one to trade at. */
const STALE_MS = 5000;
/** Its offers end this many seconds after the price they were made at, so that they do not
 * outlive it by long. It makes them again when half of that is over. */
const LASTS = 10;
const ROUND_MS = 250;
/** Rounds in a row that somebody traded into, before it takes its offers away to count. */
const MISSES = 4;
/** Blocks the list of trades may be behind: about two seconds. */
const LATE = 200n;
const RESTOCK_MS = 600_000;
/** More than it will ever trade, so that it need not be asked again. */
const ENOUGH = 1n << 100n;
const { place, orders } = Exchange.v0_1;
const { TradeEvent } = exchange.v0_1;

interface Saved {
  stellar: string;
  engine: string;
  app?: string;
  approved?: string;
  /** The deposit under way, so that a restart does not make a second one. */
  deposit?: string;
  /** What the book was made from. */
  hash?: string;
  /** The block today's trades are counted from, and the funds its loss is a part of. */
  day?: { date: string; block?: string; began?: Funds; stopped?: boolean };
}

export interface MakerOptions {
  /** Keys and progress; reusing it resumes the same maker. */
  file: string;
  /** Quote on this book instead of one of its own. */
  app?: string;
  settings: Settings;
  /** What it brings from the test network's faucets, in units of each token. */
  stock: { base: bigint; quote: bigint };
  report: (event: Record<string, unknown>) => void;
}

export async function startMaker(flyby: Flyby, { file, app: joined, settings, stock, report }: MakerOptions) {
  const { client, status } = flyby;
  const saved: Saved = load(file, () => {
    const seed = () => randomBytes(32).toString("hex");
    return { stellar: seed(), engine: seed() };
  });
  const store = () => save(file, saved);
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));
  const me = wallet.account.address;
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const found = ["XLM", "TESTUSD"].map((symbol) => status.tokens.find((t) => t.symbol === symbol));
  const feedAt = status.feeds.find((f) => f.name === FEED);
  if (!found[0] || !found[1] || !feedAt) throw new Error("This session lacks the tokens or the price this needs");
  const [base, quote] = found.map((t) => engineAddress(t!.engine)) as [typeof me, typeof me];
  const feed = engineAddress(feedAt.engine);

  if (!joined) sameCode(saved, [readFileSync(CODE)], report);
  if (!saved.app) {
    await flyby.faucet(me, owner.publicKey());
    if (joined) saved.app = joined;
    else {
      const setUp = { base, quote, lot: BigInt(LOT), least: BigInt(LEAST) };
      const app = await deploy(wallet, readFileSync(CODE), 150n * TOKEN, (at) =>
        Exchange.v0_1.initialize.invocation(at, gas(), setUp),
      );
      await lasting(flyby);
      saved.app = toBase58(app);
      report({ kind: "deployed", app: saved.app });
    }
    store();
  }
  if (joined && joined !== saved.app) throw new Error(`${file} belongs to another book, ${saved.app}`);
  const app = engineAddress(saved.app);
  if (saved.approved !== saved.app) {
    for (const token of [base, quote]) await flyby.approve(wallet, token, app, ENOUGH);
    await lasting(flyby);
    saved.approved = saved.app;
    store();
  }

  /** Says how many of the new offers found no room. */
  async function put(offers: Offer[], until = 0) {
    const { receipt } = await run(
      wallet,
      place.invocation(app, gas(), {
        orders: offers.map((o) => ({ buy: o.buy, price: BigInt(o.price), lots: BigInt(o.lots), rest: true, until: BigInt(until) })),
        replace: true,
      }),
      place,
    );
    return answers(receipt).filter((o) => !o.open && !o.traded).length;
  }

  async function mine() {
    const { value } = await orders.view({ client, address: app, args: { owner: me } });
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
  let known: { from: bigint; trades: (Trade & { block: bigint })[] } | undefined;
  /** All it has traded since block `from`. The newest block with a trade is read
   * again each time: more can join it, and a kill can undo it. */
  async function tradesSince(from: bigint, tip: bigint) {
    if (known?.from !== from) known = { from, trades: [] };
    const last = known.trades.at(-1)?.block ?? from;
    const trades = known.trades.filter((t) => t.block < last);
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof client.getEvents>> = await client.getEvents(
        cursor ? { filters, cursor } : { filters, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: last } } },
      );
      if (page.latestIndexedBlockHeight + LATE < tip) throw new Error("The session's list of trades is behind");
      for (const { event, blockHeight } of page.events) {
        const one = TradeEvent.decode(event);
        if (!one) throw new Error("A trade it cannot read");
        const { buy, price, lots } = one.fields;
        const offered = one.topics.maker.join() === me.join();
        trades.push({ block: blockHeight, bought: offered ? !buy : buy, price: Number(price), lots: Number(lots) });
      }
      cursor = page.nextCursor;
    } while (cursor);
    known.trades = trades;
    return trades;
  }

  /** Fetches test tokens of whichever kind has run low. */
  async function restock() {
    await put([]);
    const low = async () => {
      const [b, q] = await Promise.all([flyby.balance(base, me), flyby.balance(quote, me)]);
      return { base: b < refillAt(stock.base), quote: q < refillAt(stock.quote) };
    };
    const { base: needsBase, quote: needsQuote } = await low();
    if (needsBase || saved.deposit) {
      if (!saved.deposit) await gather(status.network, owner, stock.base);
      const hash = await flyby.deposit(owner, found[0]!.stellar, me, stock.base, {
        get: () => saved.deposit,
        set: (xdr) => {
          saved.deposit = xdr;
          store();
        },
      });
      for (const end = Date.now() + 90_000; (await flyby.balance(base, me)) < stock.base; await sleep(200)) {
        if (Date.now() > end) throw new Error("The deposit did not arrive");
      }
      await lasting(flyby);
      saved.deposit = undefined;
      store();
      report({ kind: "stocked", symbol: "XLM", hash });
    }
    if (needsQuote) {
      // The faucet may answer without dollars, and the other apps here share its hourly limit.
      for (let tries = 0; (await flyby.balance(quote, me)) < stock.quote; tries++) {
        if (tries === 10) throw new Error("The faucet gives no TESTUSD");
        await flyby.faucet(me);
      }
      report({ kind: "stocked", symbol: "TESTUSD" });
    }
  }

  /** The block up to which its trades were last counted. */
  let counted: bigint | undefined;
  let missed = 0;
  let heard = { at: 0n, when: 0 };
  let restocked = 0;
  let state = "";
  /** Says each change once, not each round. */
  const now = (next: string, more: object = {}) => {
    if (next !== state) report({ kind: next, ...more });
    state = next;
  };

  async function round() {
    const { value: latest, stateBlockHeight: tip } = await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined });
    if (latest && latest.at !== heard.at) heard = { at: latest.at, when: Date.now() };
    const old = () => Date.now() - Math.min(heard.when, Number(heard.at / 1_000_000n)) > STALE_MS;
    const wait = async () => {
      if ((await mine()).length) await put([]);
      now("no fresh price");
    };
    if (!latest || old()) return wait();
    const held = await holdings();
    if (!held) {
      // Whoever trades with it all the time must not hold its offers at an old price.
      if (++missed % MISSES === 0) await put([]);
      return;
    }
    missed = 0;
    const { open, funds } = held;
    const price = fromFeed(Number(latest.price));
    const date = new Date().toISOString().slice(0, 10);
    if (saved.day?.date !== date) {
      // Its offers can trade while it is away, so a new day has what the last one did not count. After
      // a restart that is not known, and it has all of a day that did not end in a stop.
      const last = saved.day?.stopped ? undefined : saved.day?.block;
      saved.day = { date, block: counted === undefined ? last : String(counted) };
    }
    const { day } = saved;
    day.block ??= String(tip);
    if (day.stopped) {
      counted = tip;
      // The engine can lose its newest block, and with it the call that took these away.
      if (open.length) await put([]);
      return now("stopped for today");
    }
    if (restocks(funds, stock, Boolean(saved.deposit), Date.now() - restocked > RESTOCK_MS)) {
      // With nothing on offer, no trade can slip in after the count.
      if (open.length) return void (await put([]));
      day.began = undefined;
      store();
      now("restocking");
      // If this fails with nothing on its way, it trades on and asks again in a minute.
      restocked = Date.now() - RESTOCK_MS + 60_000;
      await restock();
      restocked = Date.now();
      return;
    }
    if (!day.began) {
      day.began = funds;
      store();
    }
    const made = result(await tradesSince(BigInt(day.block), tip), price);
    counted = tip;
    if (made < -settings.loss * worth(day.began, price)) {
      if (open.length) await put([]);
      day.stopped = true;
      store();
      return now("stopped for today", { made });
    }
    const move = fromFeed(Number(latest.fast > latest.slow ? latest.fast : latest.slow));
    const wanted = quotes(price, move, funds, settings);
    // Counting a day of trades can take longer than the price is good for.
    if (old()) return wait();
    const second = Number(latest.at / 1_000_000_000n);
    const last = open.every((o) => o.until - second > LASTS / 2);
    const same = last && close(open, wanted, price, edgeAt(price, move, settings));
    const out = same ? 0 : await put(wanted, second + LASTS);
    if (out) now("no room in the book", { offers: out });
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

  return {
    app,
    me,
    stop: async () => {
      stopping = true;
      await work;
      await put([]);
    },
  };
}
