// Runs a Tapline market through a public Flyby gateway: deploys and funds it
// once, then opens and closes columns, settles taps, and has the contract write
// its totals to Stellar. After setting up, only its owner may hand over the record
// and have totals sent anew that Stellar refused. The rest is allowed to anyone, so
// a second keeper can take that over. The pool is in the session's test dollars,
// which come from its faucet.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { deploy, engineAddress, type Flyby, gas, lasting, NotTaken, oldestKept, run, toEngine, TOKEN } from "@flyby/sdk";
import { flyby_engine, FlybyFeed, FlybyMoments } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Keypair } from "@stellar/stellar-sdk";
import { type ContractAddress, type Invocation, toBase58 } from "@thruputchain/client";
import { type Signs, silent } from "../../alive.ts";
import { renewer } from "../../renew.ts";
import { load, sameCode, save } from "../../saved.ts";
import { COLUMN, COLUMNS, columnAt, DOLLAR, dollarOf, LEAD, type OpenTap, type Pair, MOST_PAYOUT, playedOn, tapKey, PATIENCE, WAIT } from "../src/market.ts";
import { STORAGE } from "../../storage.ts";
import { decodeEvent, Tapline } from "../src/tapline.ts";
import type { Verdict } from "../src/verdict.ts";
import { LAYOUT } from "./older.ts";
import { onStellar } from "./stellar.ts";

const CODE = new URL("../../../contracts/engine/tapline.rv32a", import.meta.url);
/** What the contract on Stellar calls its record. */
const RECORD = new TextEncoder().encode("totals");
/** How often to look whether there is something to tell Stellar. */
const REPORT_MS = 60_000;
/** And after a report that failed. One has the prices of two minutes at most, so the next must not come much later. */
const RETRY_MS = 10_000;
/** How often to look for Stellar's answer to a report, and how many times: it comes within seconds, but may take minutes. */
const ANSWER_MS = 10_000;
const ANSWER_LOOKS = 12;
/** A start waits this long to hear of a refusal that came while no keeper ran, before it opens a column. */
const FIRST_ANSWER_MS = 5000;
/** A stop waits this long for what is under way with Stellar. */
const STOP_MS = 10_000;
/** How often to look what is due. The first who comes to a session at rest waits for it. */
const ROUND_MS = 50;
/** Settlements under way at once. The gateway answers only so many calls a second,
 * and a rush of taps must leave room to open and close columns. */
const MOST_SETTLING = 32;
/** The most squares that one call decides. Each may have four taps, which take a million gas together. */
export const MOST_LANDED = 12;
/** And the most such calls under way at once. */
const MOST_LANDINGS = 8;
/** How long the news of a decision may take. */
const LANDED_MS = 200;
/** Wait this long to open a column after the contract said that the pool loses too fast. */
const REST_MS = 10_000;
/** How often to look whether the pool lost so much that it needs more test dollars. */
const REFILL_MS = 600_000;
/** One part in so many of the full pool is the most that it gets back in a day, so that nobody who beats the odds empties the faucet. */
const MOST_REFILLED = 4n;
/** A market opens with this much in its pool if the faucet doesn't give all of it yet. */
const ENOUGH_TO_START = 400_000n * DOLLAR;
/** How often the faucet is asked at once. */
const MOST_ASKS = 8;
const DAY_MS = 86_400_000;

interface Saved {
  engine: string;
  app?: string;
  /** What it was made from. */
  hash?: string;
  /** See `older.ts`. */
  layout?: number;
  /** What the pool was given again on one day, counted from 1970, in the token's smallest unit. */
  refilled?: { day: number; sum: string };
  funded?: boolean;
  /** The limit in dollars that it was given last, see `Pair`. */
  mostLost?: number;
  /** The key of its contract on Stellar, and that contract. A market made before there was one has neither. */
  owner?: string;
  home?: string;
  /** Whether that key has its account on Stellar. */
  paid?: boolean;
  /** What Stellar last said to its totals. */
  verdict?: Verdict;
  /** Every tap made and column opened before this block has been settled or closed. */
  block?: number;
  /** What was open as of that block, each with its own: the session may let go of the events that tell it. */
  open?: { taps: { column: string; row: string; player: string; height: string; block: number }[]; columns: [number, number][] };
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
  /** Whether nobody is there to tap. It then opens no columns. */
  isAlone?: () => boolean;
  report: (event: Record<string, unknown>) => void;
  signs?: Signs;
}

export async function startKeeper(flyby: Flyby, options: KeeperOptions) {
  const saved = load(options.file, fresh);
  let isClosed = false;
  const store = () => {
    if (!isClosed) save(options.file, saved);
  };
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));
  const feed = engineAddress(flyby.status.feeds.find((feed) => feed.name === options.pair.feed)!.engine);
  const { ending = false } = options;
  if (!ending) await knowsMoments(flyby, feed);
  const app = ending ? engineAddress(saved.app!) : await setUp(flyby, wallet, feed, saved, options, store);
  const { client } = flyby;
  const view = { client, address: app };

  /** All that a player tapped on a square. `hit` once a price touched it, `waits` is when this heard of each that is not decided
   * yet, oldest first, and `counts` once one does. `read` is the block it was last read from the contract at. */
  const taps = new Map<string, OpenTap & { height: bigint; block: number; waits: number[]; counts?: boolean; hit?: boolean; read?: number; last?: number }>();
  for (const { column, row, player, height, block } of saved.open?.taps ?? []) {
    const tap = { column: BigInt(column), row: BigInt(row), player: engineAddress(player) };
    // Until it is read from the contract it is taken to count, so that no event of a tap there ends it.
    taps.set(tapKey(tap), { ...tap, height: BigInt(height), block, waits: [], counts: true });
  }
  /** Open columns, and the block each opened in. */
  const columns = new Map<number, number>(saved.open?.columns);
  const busy = new Set<string>();
  /** Taps whose decision is under way, and those that a call failed for, with the number of the last one. */
  const [deciding, failed] = [new WeakSet<object>(), new WeakMap<object, number>()];
  let [landings, underWay] = [0, 0];
  let landing: ReturnType<typeof setTimeout> | undefined;
  let settling = 0;
  let resting = 0;
  const { report, signs = silent } = options;
  /** Stellar refused the latest totals that reached it. Until it takes some over, no column is opened. If it says nothing,
   * all stays as it was: a slow Stellar stops no board. */
  const isRefused = () => saved.verdict?.ok === false;
  /** No column is opened before this. A market without a contract on Stellar has no answer to wait for. */
  let unheard = saved.home ? Date.now() + FIRST_ANSWER_MS : 0;
  /** What the market was made with, which is not always what new ones get. */
  let rules: { lead: bigint } | undefined;
  void (async () => {
    while (!rules && !isClosed) {
      try {
        const { value } = await Tapline.v0_1.config.view({ ...view, args: undefined });
        rules = value;
        const [wanted, its] = [options.pair, playedOn(options.pair, value)];
        const other = (Object.keys(wanted) as (keyof Pair)[]).filter((key) => its[key] !== wanted[key]);
        if (other.length && !ending) {
          report({ kind: "warning", why: `This market keeps the numbers that it was made with. A new one gets others: ${other.map((key) => `${key} ${wanted[key]} instead of ${its[key]}`).join(", ")}` });
        }
      } catch (e) {
        report({ kind: "retrying", job: "read the market", why: String(e) });
        await sleep(1000);
      }
    }
  })();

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

  /** Reads what there is of a square from the contract: this may have heard only of its last tap. */
  async function readTap(key: string) {
    const tap = taps.get(key);
    if (!tap) return;
    const { column, row, player } = tap;
    const { value, stateBlockHeight } = await Tapline.v0_1.tapOf.view({ ...view, args: { column, row, player } });
    reached(stateBlockHeight);
    const mine = taps.get(key);
    const read = Number(stateBlockHeight);
    // Its events told more meanwhile.
    if (!mine || read < (mine.last ?? 0)) return;
    if (!value) taps.delete(key);
    else Object.assign(mine, { read, waits: value.waits.map(({ came }) => Number(came / 1_000_000n)), counts: value.stake > 0n });
  }

  function settle(tap: OpenTap & { waits: number[] }) {
    const { column, row, player } = tap;
    const key = tapKey(tap);
    if (settling >= MOST_SETTLING || busy.has(`settle ${key}`)) return;
    settling++;
    const invocation = Tapline.v0_1.settle.invocation(app, gas(), { column, row, player });
    void once(`settle ${key}`, invocation, () => {}).then(async () => {
      const mine = taps.get(key);
      if (!mine) return;
      busy.add(`settle ${key}`);
      // To the back of the queue, so that one that keeps failing holds up no other.
      taps.delete(key);
      taps.set(key, mine);
      // Only the contract knows whether all of it is over: it gives a tap that waits back first, and this may not have read of that one yet.
      await readTap(key);
    }).catch(() => {}).finally(() => (busy.delete(`settle ${key}`), settling--));
  }

  /** Has the taps decided whose price came, all in one call. One that this fails for is tried again by itself,
   * after all that are new and those that failed before it, so that it holds up no other. */
  function land() {
    clearTimeout(landing);
    landing = undefined;
    const now = Date.now();
    const waiting = [...taps.values()].filter(({ waits, column }) => waits.length && column >= columnAt(now));
    const isDue = ({ waits: [since] }: { waits: number[] }) => priced >= since! + WAIT || now >= since! + PATIENCE;
    const due = waiting.filter((tap) => isDue(tap) && !deciding.has(tap));
    const [again, first] = [due.filter((tap) => failed.has(tap)), due.filter((tap) => !failed.has(tap))];
    const calls: OpenTap[][] = [];
    for (let i = 0; i < first.length; i += MOST_LANDED) calls.push(first.slice(i, i + MOST_LANDED));
    calls.push(...again.sort((a, b) => failed.get(a)! - failed.get(b)!).map((tap) => [tap]));
    for (const some of calls.slice(0, MOST_LANDINGS - underWay)) {
      underWay++;
      const number = ++landings;
      for (const tap of some) deciding.add(tap);
      const places = some.map(({ column, row, player }) => ({ column, row, player }));
      void once(`land ${number}`, Tapline.v0_1.land.invocation(app, gas(), { taps: places }), () => {}).then((hasFailed) => {
        underWay--;
        for (const tap of some) {
          if (hasFailed) failed.set(tap, number);
          // Its event follows. Without one it is due again.
          setTimeout(() => deciding.delete(tap), hasFailed ? 0 : LANDED_MS);
        }
      });
    }
    const next = Math.min(...waiting.map(({ waits }) => waits[0]! + PATIENCE).filter((at) => at > now));
    if (next < Infinity) landing = setTimeout(land, next - now);
  }

  function take(event: ReturnType<typeof decodeEvent>, block: number) {
    if (!event) return;
    if (event.name === "OpenEvent") return void columns.set(Number(event.fields.column), block);
    if (event.name === "CloseEvent") return void columns.delete(Number(event.fields.column));
    const tap = { ...event.fields, player: event.topics.player };
    const mine = taps.get(tapKey(tap));
    if (mine && block <= (mine.read ?? 0)) return;
    if (mine) mine.last = block;
    if (event.name === "TapEvent") {
      if (mine) mine.waits.push(Date.now());
      else taps.set(tapKey(tap), { column: tap.column, row: tap.row, height: event.fields.height, player: tap.player, block, last: block, waits: [Date.now()] });
      landing ??= setTimeout(land, PATIENCE);
      return;
    }
    if (event.name === "SettleEvent" && event.fields.counted) return void taps.delete(tapKey(tap));
    if (!mine) return;
    // The oldest was decided. Those after it, and what counts already, are still there.
    mine.waits.shift();
    deciding.delete(mine);
    if (event.name === "LandEvent") mine.counts = true;
    else if (!mine.counts && !mine.waits.length) taps.delete(tapKey(tap));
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
      ).catch((e) => {
        const oldest = Number(oldestKept(e) ?? 0);
        if (oldest > (saved.block ?? 0)) {
          if (saved.block) report({ kind: "unseen", from: saved.block, until: oldest });
          saved.block = oldest;
        }
        throw e;
      });
      for (const { event, blockHeight } of page.events) {
        heard = Math.max(heard, Number(blockHeight));
        reached(blockHeight);
        take(decodeEvent(event), Number(blockHeight));
      }
      cursor = page.nextCursor;
    } while (cursor);
    const open = [...taps.keys()];
    for (let i = 0; i < open.length; i += MOST_SETTLING) await Promise.all(open.slice(i, i + MOST_SETTLING).map(readTap));
  }

  let last = { price: 0n, second: 0 };
  /** When what the last price is made of was seen, in the session's milliseconds. */
  let priced = 0;
  async function see(at: bigint, block: number) {
    const { value } = await FlybyMoments.v0_1.first.view({ client, address: feed, args: { at }, minStateBlockHeight: BigInt(block) });
    if (value) priced = Math.max(priced, Number(value.seen / 1_000_000n));
  }
  /** The newest block that anything here came from. A kill can undo that one, but
   * none before it, so `next` is written only once the stream is past it: after a
   * kill, answers can come before the stream is back and all is read again. */
  let newest = 0;
  let heard = 0;
  let next: { block: number; seen: number; taps: (OpenTap & { height: bigint; block: number })[]; columns: [number, number][] } | undefined;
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
        const second = Number(at / 1_000_000_000n);
        // As the feed does: over a missing second no price is carried on.
        const from = second - last.second <= 1 ? last.price : price;
        const [low, high] = from < price ? [from, price] : [price, from];
        last = { price, second };
        const now = BigInt(Math.floor(second / COLUMN));
        for (const tap of taps.values()) {
          if (tap.column !== now) continue;
          tap.hit ||= high >= tap.row * tap.height && low < (tap.row + 1n) * tap.height;
          if (tap.hit) settle(tap);
        }
        // Without an answer they wait for the next price, or for their stake.
        if (landing) void see(at, block).then(land, () => {});
      }
    },
  });

  const timer = setInterval(() => {
    const now = columnAt(Date.now());
    // Opening is refused as sales are over; this leaves time to spare.
    const first = rules ? 1 + Math.ceil(Number(rules.lead) / COLUMN) : Infinity;
    // The first who comes waits for one, and the engine runs calls on one pool one by one: the nearest gets a head start.
    const isFirst = ![...columns.keys()].some((c) => c >= now + first) && ![...busy].some((job) => job.startsWith("open"));
    for (let column = now + first; column <= now + COLUMNS && !ending; column++) {
      if (columns.has(column) || Date.now() < Math.max(resting, unheard) || isRefused() || options.isAlone?.()) continue;
      const open = Tapline.v0_1.open.invocation(app, gas(), { column: BigInt(column) });
      void once(`open ${column}`, open, () => {
        if (!columns.has(column)) columns.set(column, newest);
      }).then((failed) => {
        if (failed) void reconcile(column);
      });
      if (isFirst) break;
    }
    land();
    // The contract refuses to close a column with taps that wait. Of one that is over, this may have missed how they ended.
    const waits = new Set([...taps.values()].filter((tap) => tap.waits.length && tap.column >= now).map((tap) => Number(tap.column)));
    for (const column of [...columns.keys()].filter((c) => c <= now && !waits.has(c))) {
      const close = Tapline.v0_1.close.invocation(app, gas(), { column: BigInt(column) });
      void once(`close ${column}`, close, () => columns.delete(column)).then((failed) => {
        if (failed) void reconcile(column);
      });
    }
    for (const tap of taps.values()) if (tap.column < now) settle(tap);
    if (caughtUp && heard) {
      if (next && heard > next.seen) {
        saved.block = next.block;
        saved.open = {
          taps: next.taps.map(({ column, row, player, height, block }) => ({ column: String(column), row: String(row), player: toBase58(player), height: String(height), block })),
          columns: next.columns,
        };
        next = undefined;
      }
      const open = [...[...taps.values()].map((t) => t.block), ...columns.values()];
      next ??= { block: Math.min(heard, ...open), seen: newest, taps: [...taps.values()], columns: [...columns] };
    }
  }, ROUND_MS);
  const saver = setInterval(store, 5000);
  /** At odds like these players may win on average, so what the pool lost is put back once that is a twentieth, up to `MOST_REFILLED`
   * a day. A market that was made with a smaller pool gets up to this one so. How much is missing the contract says each time, so a call whose
   * answer was lost is not made up for twice. */
  const today = () => {
    const day = Math.floor(Date.now() / DAY_MS);
    const given = saved.refilled?.day === day ? BigInt(saved.refilled.sum) : 0n;
    return { day, given, left: options.pool / MOST_REFILLED - given };
  };
  let isFilling = false;
  let toldFull: number | undefined;
  async function refill() {
    if (ending || isFilling) return;
    // A stop doesn't wait for it: the next start uses what came until then.
    isFilling = true;
    try {
      const { value: { held } } = await Tapline.v0_1.totals.view({ ...view, args: undefined });
      const lost = options.pool - held;
      if (lost < options.pool / 20n) return;
      const { day, given, left } = today();
      if (left <= 0n) {
        if (toldFull !== day) report({ kind: "warning", why: `The pool is ${lost / DOLLAR} test dollars short and had its ${given / DOLLAR} for today. It gets more after midnight, UTC` });
        toldFull = day;
        return;
      }
      const wanted = lost < left ? lost : left;
      const amount = await collect(flyby, wallet.account.address, wanted, wanted / 2n, report);
      if (isClosed) return;
      await allow(flyby, wallet, app, amount);
      // It may be another day by now. Counted before it is sent, as nobody may hear whether it came.
      const now = today();
      const count = (sum: bigint) => {
        saved.refilled = { day: now.day, sum: String(sum) };
        store();
      };
      count(now.given + amount);
      await fund(wallet, app, amount).catch((e) => {
        if (e instanceof NotTaken) count(now.given);
        throw e;
      });
      report({ kind: "refilled", by: Number(amount / DOLLAR) });
    } catch (e) {
      report({ kind: "retrying", job: "fill the pool", why: e instanceof Error ? e.message : String(e) });
    } finally {
      isFilling = false;
    }
  }
  const filler = setInterval(() => void refill(), REFILL_MS);
  /** The number that its record goes by on the session, once that has it. */
  let kept: bigint | undefined;
  let telling = false;
  let refused = 0;
  let rest = 0;
  const renewal = renewer(() => onStellar.renew(flyby, ownerOf(saved), saved.home!), report);
  let isStopping = false;
  let retrying: ReturnType<typeof setInterval> | undefined;
  /** Of a market that is ending: its pool was taken out, and Stellar was told so. */
  let isOver = false;
  /** How many looks are left. The last report before this start may still get its answer. */
  let looks = ANSWER_LOOKS;
  let isLooking = false;
  /** How many reports in a row told Stellar anew what it had refused, and how many rounds are left until the next. */
  let anew = 0;
  let wait = 0;
  /** Hears what Stellar said to the reports, whoever sent them. */
  async function look() {
    if (isLooking || ending || !saved.home) return;
    isLooking = true;
    const before = isRefused();
    try {
      saved.verdict = await onStellar.verdict(flyby, saved.home, saved.verdict, app);
      unheard = 0;
      if (isRefused() === before) return;
      if (before) anew = wait = 0;
      store();
      report({ kind: before ? "accepted" : "refused", home: saved.home, number: saved.verdict.number });
    } catch (e) {
      // What Stellar's server answers is thrown as it is, not as an Error.
      report({ kind: "retrying", job: "hear Stellar's answer", why: (e as Error).message });
    } finally {
      isLooking = false;
    }
  }
  /** Has the totals written to Stellar. Whether there are new ones the contract knows, whatever changed them. The market
   * goes on meanwhile, and without this if the session refuses or Stellar is silent. */
  async function tell() {
    void look();
    if (telling) return;
    telling = true;
    try {
      // First, so that nothing that fails below can hold it up. Its owner sends nothing else meanwhile.
      if (saved.home && !isStopping) signs.went(`renew ${saved.home}`, await renewal());
      if (rest-- > 0) return;
      // Its owner can call it home while nobody plays. Lent again only after the next bet, that one's prices may be too old to hash.
      if (kept !== undefined && !(await flyby.arrived(kept, async () => true))) kept = undefined;
      if (kept === undefined) {
        kept = await keepOnStellar(flyby, wallet, app, saved, options.pair, store);
        report({ kind: "kept", home: saved.home });
      }
      const isEmpty = ending && caughtUp && !taps.size && !columns.size && !(await Tapline.v0_1.free.view({ ...view, args: undefined })).value;
      let { value: isTold } = await Tapline.v0_1.isTold.view({ ...view, args: undefined });
      // The session takes what Stellar refused for told, and with no new bets nothing would change that. Money that the owner
      // moves does, so this takes the least there is. Each time later, as with a hand-over.
      if (isTold && isRefused() && !ending && wait-- <= 0) {
        wait = Math.min(2 ** anew++, 60) - 1;
        await run(wallet, Tapline.v0_1.withdraw.invocation(app, gas(), { amount: 1n }), Tapline.v0_1.withdraw);
        isTold = false;
      }
      if (isTold) isOver = isEmpty;
      else {
        await run(wallet, Tapline.v0_1.report.invocation(app, gas()), Tapline.v0_1.report);
        looks = ANSWER_LOOKS;
      }
      refused = 0;
      clearInterval(retrying);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      // The record went home, so it has to be handed over again.
      if (why.includes("WrongRecord")) kept = undefined;
      // Each time later, up to an hour: a hand-over costs a transaction on Stellar.
      clearInterval(retrying);
      if (kept === undefined) rest = Math.min(2 ** refused++, 60) - 1;
      else if (!isClosed) retrying = setInterval(() => void tell(), RETRY_MS);
      report({ kind: "retrying", job: "tell Stellar", why });
    } finally {
      telling = false;
    }
  }
  const keeps = !!(ending ? saved.home : saved.owner);
  const teller = keeps ? setInterval(() => void tell(), REPORT_MS) : undefined;
  const looker = keeps ? setInterval(() => looks-- > 0 && void look(), ANSWER_MS) : undefined;
  if (keeps) void tell();

  /** Someone else may have opened or closed it; the contract knows. */
  async function reconcile(column: number) {
    const args = { column: BigInt(column), isAbove: true };
    const answer = await Tapline.v0_1.room.view({ ...view, args }).catch(() => undefined);
    if (answer) reached(answer.stateBlockHeight);
    if (answer?.value === null) columns.delete(column);
    else if (answer && !columns.has(column)) columns.set(column, newest);
  }

  return {
    app,
    /** Its contract on Stellar, once that is made. */
    home: () => saved.home,
    openTaps: () => taps.size,
    /** Whether something is under way with Stellar. */
    isTelling: () => telling,
    /** Whether there is no tap to settle and no column to close, and if it has totals on Stellar, whether its owner took
     * the pool out and they say so. A stream that is down may hold a tap back, so it has
     * to have come past all that is known. */
    isDone: () => caughtUp && heard >= newest && !taps.size && !columns.size && (!keeps || isOver),
    stop: async () => {
      isStopping = true;
      clearInterval(teller);
      clearInterval(looker);
      unfollow();
      streams++;
      clearInterval(timer);
      clearTimeout(landing);
      clearInterval(saver);
      clearInterval(filler);
      while (busy.size) await sleep(20);
      const end = performance.now() + STOP_MS;
      const told = async () => {
        while (telling && performance.now() < end) await sleep(20);
      };
      // A contract that is being made on Stellar would not be written down otherwise.
      await told();
      if (kept !== undefined) void tell();
      await told();
      signs.over(`renew ${saved.home}`);
      store();
      isClosed = true;
      clearInterval(retrying);
    },
  };
}

/** A feed from before it kept when its prices were seen can't say which one a tap counts at. */
async function knowsMoments({ client }: Flyby, feed: ContractAddress) {
  for (let tries = 1; ; tries++) {
    try {
      return void (await FlybyMoments.v0_1.seenSince.view({ client, address: feed, args: { at: 0n } }));
    } catch (cause) {
      // An old one answers this all the same. If it doesn't, the session is what fails.
      await FlybyFeed.v0_1.quote.view({ client, address: feed, args: undefined });
      if (tries === 3) throw new Error("This session's price feed is too old for Tapline, so its board stays closed. It needs a new session", { cause });
      await sleep(200);
    }
  }
}

/** Has the faucet give the pool's owner so many test dollars, and says how many of them are there. What an earlier try was given still is, so
 * it asks only for the rest. If the faucet stops on the way, `least` of them are enough. */
async function collect(flyby: Flyby, me: ContractAddress, amount: bigint, least: bigint, report: KeeperOptions["report"]) {
  const coin = engineAddress(dollarOf(flyby).engine);
  let held = await flyby.balance(coin, me);
  for (let empty = 0; held < amount; ) {
    // One takes a second, and gives this much.
    const asks = Math.min(MOST_ASKS, Math.ceil(Number(amount - held) / Number(1000n * DOLLAR)));
    const answers = await Promise.allSettled(Array.from({ length: asks }, () => flyby.faucet(me, undefined, STORAGE)));
    const now = await flyby.balance(coin, me);
    const refused = answers.find((answer) => answer.status === "rejected")?.reason;
    const why = refused ?? new Error("The faucet gives no TESTUSD");
    // It may answer without dollars while it waits for more itself.
    if (now > held) empty = 0;
    else if (++empty < (refused ? 10 : 30)) await sleep(1000);
    else if (now < least) throw why;
    else {
      report({ kind: "warning", why: `The pool gets ${now / DOLLAR} of ${amount / DOLLAR} test dollars now and the rest later: ${why}` });
      return now;
    }
    held = now;
  }
  return amount;
}

const allow = (flyby: Flyby, wallet: ReturnType<Flyby["wallet"]>, app: ContractAddress, amount: bigint) => flyby.approve(wallet, engineAddress(dollarOf(flyby).engine), app, amount);
const fund = (wallet: ReturnType<Flyby["wallet"]>, app: ContractAddress, amount: bigint) => run(wallet, Tapline.v0_1.fund.invocation(app, gas(), { amount }));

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
        share: pair,
        wildest: pair.wildest,
        lead: BigInt(LEAD),
        leastStake,
        mostPayout: BigInt(MOST_PAYOUT) * DOLLAR,
      }),
    );
    await lasting(flyby);
    saved.app = toBase58(app);
    saved.layout = LAYOUT;
    saved.owner = randomBytes(32).toString("hex");
    saved.mostLost = 0;
    store();
    report({ kind: "deployed", app: saved.app });
  }
  const app = engineAddress(saved.app);
  const free = async () => (await Tapline.v0_1.free.view({ client: flyby.client, address: app, args: undefined })).value;
  // Before there is a pool: anyone may open a column, and one that is open keeps what it may lose. Markets from before there was a
  // limit don't know the call.
  if (saved.mostLost !== undefined && saved.mostLost !== pair.mostLost) {
    await run(wallet, Tapline.v0_1.limit.invocation(app, gas(), { most: BigInt(pair.mostLost) * DOLLAR }), Tapline.v0_1.limit);
    await lasting(flyby);
    saved.mostLost = pair.mostLost;
    store();
  }
  // A stop right after funding leaves it done but not written down.
  if (!saved.funded && !(await free())) {
    const sum = await collect(flyby, me, pool, pool < ENOUGH_TO_START ? pool : ENOUGH_TO_START, report);
    report({ kind: "stocked", pool: Number(sum / DOLLAR) });
    await allow(flyby, wallet, app, sum);
    await fund(wallet, app, sum);
    await lasting(flyby);
    saved.funded = true;
    store();
  }
  return app;
}

/** Makes the market's contract on Stellar and lends its record to the market, unless that was done. Each step that is
 * done stays so, and the next try goes on from there. */
async function keepOnStellar(flyby: Flyby, wallet: ReturnType<Flyby["wallet"]>, app: ContractAddress, saved: Saved, pair: Pair, store: () => void) {
  const owner = ownerOf(saved);
  if (!saved.home) {
    await flyby.hasRoom();
    if (!saved.paid) {
      await flyby.faucet(wallet.account.address, owner.publicKey(), STORAGE);
      saved.paid = true;
      store();
    }
    saved.home = await onStellar.make(flyby, owner, pair);
    store();
  }
  const home = saved.home!;
  let delegation = (await flyby.record(home, RECORD))?.delegation;
  const isNew = delegation === undefined;
  if (delegation === undefined) {
    await flyby.hasRoom();
    const book = { port: engineAddress(flyby.status.port), home: toEngine(home) };
    await run(wallet, Tapline.v0_1.keep.invocation(app, gas(), { book }), Tapline.v0_1.keep);
    await lasting(flyby);
    delegation = await onStellar.open(flyby, owner, home, app);
  }
  const left = async () => (await flyby.record(home, RECORD))?.delegation !== delegation;
  // A server of Stellar's that is behind does not know a new one yet, and would say that it left.
  if (!(await flyby.arrived(delegation, isNew ? undefined : left))) throw new Error("The session sent the record home");
  return delegation;
}

const ownerOf = (saved: Saved) => Keypair.fromRawEd25519Seed(Buffer.from(saved.owner!, "hex"));

function fresh(): Saved {
  return { engine: randomBytes(32).toString("hex") };
}
