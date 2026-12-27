// Runs a Tapline market through a public Flyby gateway: deploys and funds it
// once, then opens and closes columns and settles taps. All it does after the
// funding is allowed to anyone, so a second keeper can take over. The pool is in
// the session's test dollars, which come from its faucet.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { deploy, engineAddress, type Flyby, gas, lasting, run, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { type ContractAddress, type Invocation, toBase58 } from "@thruputchain/client";
import { load, sameCode, save } from "../../saved.ts";
import { COLUMN, COLUMNS, columnAt, DOLLAR, dollarOf, ENOUGH, type OpenTap, type Pair, tapKey } from "../src/market.ts";
import { STORAGE } from "../../storage.ts";
import { isSold } from "../src/odds.ts";
import { decodeEvent, Tapline } from "../src/tapline.ts";

const CODE = new URL("../../../contracts/engine/tapline.rv32a", import.meta.url);
/** Settlements under way at once. The gateway answers only so many calls a second,
 * and a rush of taps must leave room to open and close columns. */
const MOST_SETTLING = 32;
/** Wait this long to open a column after the contract said that the pool loses too fast. */
const REST_MS = 10_000;

interface Saved {
  engine: string;
  app?: string;
  /** What it was made from. */
  hash?: string;
  funded?: boolean;
  /** Every tap made and column opened before this block has been settled or closed. */
  block?: number;
}

export interface KeeperOptions {
  /** Keys and progress; reusing it resumes the same market. */
  file: string;
  pool: bigint;
  leastStake: bigint;
  /** What its board is played on. */
  pair: Pair;
  /** Opens no more columns, and only ends what is open: for a market that another one replaces. */
  ending?: boolean;
  report: (event: Record<string, unknown>) => void;
}

export async function startKeeper(flyby: Flyby, options: KeeperOptions) {
  const saved = load(options.file, fresh);
  const store = () => save(options.file, saved);
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));
  const feed = engineAddress(flyby.status.feeds.find((feed) => feed.name === options.pair.feed)!.engine);
  const app = options.ending ? engineAddress(saved.app!) : await setUp(flyby, wallet, feed, saved, options, store);
  const { client } = flyby;
  const view = { client, address: app };

  /** `hit` once a price touched the tap's square. */
  const taps = new Map<string, OpenTap & { block: number; hit?: boolean }>();
  /** Open columns, and the block each opened in. */
  const columns = new Map<number, number>();
  const busy = new Set<string>();
  let settling = 0;
  let resting = 0;
  const { report, pair: { row: height } } = options;

  /** Does a job unless it is under way; a failed one is due again next round.
   * True if it failed, so what it was about needs another look. */
  async function once(job: string, invocation: Invocation, done: () => void) {
    if (busy.has(job)) return false;
    busy.add(job);
    try {
      const { receipt } = await run(wallet, invocation, Tapline.v0_1.close);
      reached(receipt.blockHeight);
      done();
      return false;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (why.includes("LosingFast")) resting = Date.now() + REST_MS;
      report({ kind: "retrying", job, why });
      await sleep(200);
      return true;
    } finally {
      busy.delete(job);
    }
  }

  function settle(tap: OpenTap) {
    const { column, row, player } = tap;
    const key = tapKey(tap);
    if (settling >= MOST_SETTLING || busy.has(`settle ${key}`)) return;
    settling++;
    const invocation = Tapline.v0_1.settle.invocation(app, gas(), { column, row, player });
    void once(`settle ${key}`, invocation, () => taps.delete(key)).then(async (failed) => {
      const mine = taps.get(key);
      if (!failed || !mine) return;
      // To the back of the queue, so that one that keeps failing holds up no other.
      taps.delete(key);
      taps.set(key, mine);
      // Someone else may have settled it first.
      const left = await Tapline.v0_1.tapOf.view({ ...view, args: { column, row, player } });
      reached(left.stateBlockHeight);
      if (!left.value) taps.delete(key);
    }).catch(() => {}).finally(() => settling--);
  }

  function take(event: ReturnType<typeof decodeEvent>, block: number) {
    if (!event) return;
    if (event.name === "OpenEvent") return void columns.set(Number(event.fields.column), block);
    if (event.name === "CloseEvent") return void columns.delete(Number(event.fields.column));
    const tap = { ...event.fields, player: event.topics.player };
    if (event.name === "TapEvent") taps.set(tapKey(tap), { ...tap, block });
    else taps.delete(tapKey(tap));
  }

  /** Finds taps and columns this did not hear of, whoever opened them. */
  async function catchUp() {
    let cursor: string | null = null;
    do {
      const filters = [{ addresses: [app] }];
      const page: Awaited<ReturnType<typeof client.getEvents>> = await client.getEvents(
        cursor
          ? { filters, cursor }
          : {
              filters,
              start: {
                order: "ascending",
                anchor: { kind: "atHeight", blockHeight: BigInt(saved.block ?? 0) },
              },
            },
      );
      for (const { event, blockHeight } of page.events) {
        heard = Math.max(heard, Number(blockHeight));
        reached(blockHeight);
        take(decodeEvent(event), Number(blockHeight));
      }
      cursor = page.nextCursor;
    } while (cursor);
  }

  let last = 0n;
  /** The newest block that anything here came from. A kill can undo that one, but
   * none before it, so `next` is written only once the stream is past it: after a
   * kill, answers can come before the stream is back and all is read again. */
  let newest = 0;
  let heard = 0;
  let next: { block: number; seen: number } | undefined;
  const reached = (block: number | bigint) => (newest = Math.max(newest, Number(block)));
  let caughtUp = false;
  let streams = 0;
  const unfollow = flyby.follow({
    contracts: [app, feed],
    connected: async () => {
      caughtUp = false;
      next = undefined;
      for (const stream = ++streams; stream === streams; ) {
        try {
          await catchUp();
          if (stream === streams) caughtUp = true;
          return;
        } catch (e) {
          report({ kind: "retrying", job: "catch up", why: String(e) });
          await sleep(1000);
        }
      }
    },
    take: (events) => {
      for (const { contract, topics, data, block } of events) {
        heard = Math.max(heard, block);
        reached(block);
        if (contract === toBase58(app)) {
          take(decodeEvent({ topics, data }), block);
          continue;
        }
        const quote = flyby_engine.v0_1.PriceEvent.decode({ topics, data });
        if (!quote) continue;
        const { price, at } = quote.fields;
        const [low, high] = last && last < price ? [last, price] : [price, last || price];
        last = price;
        const second = Number(at / 1_000_000_000n);
        const now = BigInt(Math.floor(second / COLUMN));
        for (const tap of taps.values()) {
          if (tap.column !== now) continue;
          tap.hit ||= tap.row >= low / height && tap.row <= high / height;
          // The contract waits until enough of the column has a price.
          if (tap.hit && second % COLUMN >= ENOUGH - 1) settle(tap);
        }
      }
    },
  });

  // Opening is refused as sales are over; this leaves time to spare.
  const first = 1 + Math.ceil(Number(options.pair.lead) / COLUMN);
  const timer = setInterval(() => {
    const now = columnAt(Date.now());
    for (let column = now + first; column <= now + COLUMNS && !options.ending; column++) {
      if (columns.has(column) || !isSold(column) || Date.now() < resting) continue;
      const open = Tapline.v0_1.open.invocation(app, gas(), { column: BigInt(column) });
      void once(`open ${column}`, open, () => {
        if (!columns.has(column)) columns.set(column, newest);
      }).then((failed) => {
        if (failed) void reconcile(column);
      });
    }
    for (const column of [...columns.keys()].filter((c) => c <= now)) {
      const close = Tapline.v0_1.close.invocation(app, gas(), { column: BigInt(column) });
      void once(`close ${column}`, close, () => columns.delete(column)).then((failed) => {
        if (failed) void reconcile(column);
      });
    }
    for (const tap of taps.values()) if (tap.column < now) settle(tap);
    if (caughtUp && heard) {
      if (next && heard > next.seen) {
        saved.block = next.block;
        next = undefined;
      }
      const open = [...[...taps.values()].map((t) => t.block), ...columns.values()];
      next ??= { block: Math.min(heard, ...open), seen: newest };
    }
  }, 250);
  const saver = setInterval(store, 5000);

  /** Someone else may have opened or closed it; the contract knows. */
  async function reconcile(column: number) {
    const args = { column: BigInt(column) };
    const answer = await Tapline.v0_1.room.view({ ...view, args }).catch(() => undefined);
    if (answer) reached(answer.stateBlockHeight);
    if (answer?.value === null) columns.delete(column);
    else if (answer && !columns.has(column)) columns.set(column, newest);
  }

  return {
    app,
    openTaps: () => taps.size,
    /** Whether there is no tap to settle and no column to close. A stream that is down may hold a tap back, so it has
     * to have come past all that is known. */
    isDone: () => caughtUp && heard >= newest && !taps.size && !columns.size,
    stop: async () => {
      unfollow();
      streams++;
      clearInterval(timer);
      clearInterval(saver);
      while (busy.size) await sleep(20);
      store();
    },
  };
}

async function setUp(
  flyby: Flyby,
  wallet: ReturnType<Flyby["wallet"]>,
  feed: ContractAddress,
  saved: Saved,
  { pool, leastStake, pair, report }: KeeperOptions,
  store: () => void,
) {
  const me = wallet.account.address;
  const coin = engineAddress(dollarOf(flyby).engine);
  sameCode(saved, [readFileSync(CODE)], report);
  if (!saved.app) {
    await flyby.faucet(me);
    const app = await deploy(wallet, readFileSync(CODE), 150n * TOKEN, (at) =>
      Tapline.v0_1.initialize.invocation(at, gas(), {
        owner: me,
        token: coin,
        feed,
        row: pair.row,
        more: pair.more,
        lead: pair.lead,
        leastStake,
      }),
    );
    await lasting(flyby);
    saved.app = toBase58(app);
    store();
    report({ kind: "deployed", app: saved.app });
  }
  const app = engineAddress(saved.app);
  const free = async () => (await Tapline.v0_1.free.view({ client: flyby.client, address: app, args: undefined })).value;
  // A stop right after funding leaves it done but not written down.
  if (!saved.funded && !(await free())) {
    // What an earlier start was given is still here, so a restart asks only for the rest.
    let held = await flyby.balance(coin, me);
    for (let empty = 0; held < pool; ) {
      await flyby.faucet(me, undefined, STORAGE);
      const now = await flyby.balance(coin, me);
      // It may answer without dollars while it waits for more itself.
      if (now > held) empty = 0;
      else if (++empty === 30) throw new Error("The faucet gives no TESTUSD");
      else await sleep(1000);
      held = now;
    }
    report({ kind: "stocked", pool: Number(pool / DOLLAR) });
    await flyby.approve(wallet, coin, app, pool);
    await run(wallet, Tapline.v0_1.fund.invocation(app, gas(), { amount: pool }));
    await lasting(flyby);
    saved.funded = true;
    store();
  }
  return app;
}

function fresh(): Saved {
  return { engine: randomBytes(32).toString("hex") };
}
