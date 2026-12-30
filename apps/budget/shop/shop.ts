// The shop's side: which second of the price a payment gets, and what is kept of it.

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blocksIn, engineAddress, type Flyby } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { save } from "../../saved.ts";
import { Budgets, budget } from "../src/budget.ts";
import { LIFE_MS } from "../src/program.ts";
import { type Bought, MOST_OPEN, type Payment, PRICE, settled, type Sign, type Sold, spentAt } from "../src/shop.ts";
import { since } from "../src/since.ts";

export interface Range { low: number; high: number }
/** Bitcoin's price on the session. */
export interface Feed {
  /** The last second that is over. */
  newest(): Promise<number | undefined>;
  /** The lowest and highest price of these seconds, if there was one. */
  range(from: number, seconds: number): Promise<Range | undefined>;
}

/** So many answers of each program are kept in its budget's file, so that one misses none because others buy more. A program that waits once
 * `MOST_OPEN` payments are unanswered misses none at all. */
const KEPT = 2 * MOST_OPEN + 4;
/** So many it answers for one budget before it's the next one's turn. */
const TURN = 10;
/** A longer time without prices ends the look back, in seconds. */
const GAP = 600;
/** So many the feed can look through in one call. From about 300 on, that costs too much. */
const AT_ONCE = 100;

/** Asks for each second once: one that is over has the same price for whoever buys it. */
export function keeping({ newest, range }: Feed): Feed {
  const seen = new Map<number, Range>();
  return {
    newest,
    async range(from, seconds) {
      const found = (seconds === 1 && seen.get(from)) || await range(from, seconds);
      if (seconds === 1 && found) {
        if (seen.size >= 20_000) seen.delete(seen.keys().next().value!);
        seen.set(from, found);
      }
      return found;
    },
  };
}

/** The nearest second with a price among `count` from `from` on, or among as many before it with `step` -1. */
async function nearest(feed: Feed, from: number, step: 1 | -1, count: number) {
  const first = count > 0 && (await feed.range(from, 1));
  if (first) return [from, first] as [number, Range];
  for (let gone = 1; gone < count; gone += AT_ONCE) {
    const found = await among(feed, from + step * gone, step, Math.min(AT_ONCE, count - gone));
    if (found) return found;
  }
  return undefined;
}
async function among(feed: Feed, start: number, step: 1 | -1, left: number): Promise<[number, Range] | undefined> {
  const has = (start: number, many: number) => feed.range(step > 0 ? start : start - many + 1, many);
  if (!(await has(start, left))) return undefined;
  while (left > 1) {
    const half = Math.ceil(left / 2);
    if (await has(start, half)) left = half;
    else [start, left] = [start + step * half, left - half];
  }
  return [start, (await feed.range(start, 1))!];
}

/** The second that a budget gets next: one that has passed since, or else the one before all it has. So what it has got never
 * repeats, and has no holes. Nothing if there is none yet. */
export async function next(feed: Feed, { first, last }: Pick<Sold, "first" | "last">): Promise<[number, Range] | undefined> {
  const newest = await feed.newest();
  if (newest === undefined) return undefined;
  if (first === undefined || last === undefined) return nearest(feed, newest, -1, GAP);
  return (await nearest(feed, last + 1, 1, newest - last)) ?? nearest(feed, first - 1, -1, GAP);
}

/** As many blocks as a budget can live. */
export const lifeOf = ({ blockMs }: Flyby["status"]) => blocksIn(BigInt(LIFE_MS / 10), blockMs);

/** What the session says that an open budget had paid the shop, up to and with this block. */
export interface Standing { budget: bigint; spent: bigint; block: bigint }

/** Reads how each open budget stands that pays `shop`. Whoever looks for payments after `standing` finds all that it counts. `find` goes
 * through three days of the session's events the first time, which can take minutes. `gone` is told which blocks it could not look through. */
export function standing({ client, status }: Pick<Flyby, "client" | "status">, app: ContractAddress, shop: ContractAddress, gone?: (from: bigint, until: bigint) => void) {
  const filters = [budget.v0_1.FundEvent.filter({ addresses: [app] })];
  const funded = since(client, filters, (event) => budget.v0_1.FundEvent.decode(event)?.topics.budget, { blocks: lifeOf(status), gone });
  const open = new Set<bigint>();
  const find = async () => { for (const id of await funded()) open.add(id); };
  const read = async () => {
    const found: Standing[] = [];
    let last = 0n;
    for (const id of open) {
      const { value, stateBlockHeight: block } = await Budgets.v0_1.budget.view({ client, address: app, args: { id } });
      if (!value || value.over || !value.programs.some(({ to }) => toBase58(to) === toBase58(shop))) open.delete(id);
      else found.push({ budget: id, spent: spentAt(value.programs, toBase58(shop)), block });
      if (block > last) last = block;
    }
    // The events can be behind, and the last block can still get more. A session at rest makes one every second or so.
    for (const end = Date.now() + 10_000; found.length; await new Promise((done) => setTimeout(done, 50))) {
      if ((await client.getEvents({ filters, limit: 1, start: { order: "descending", anchor: { kind: "atEnd" } } })).latestIndexedBlockHeight > last) break;
      if (Date.now() > end) throw new Error("The session's events are far behind");
    }
    return found;
  };
  return { find, standing: read };
}

/** With one more, and without the oldest of the same program if that has too many. */
function add(bought: Bought[], one: Bought) {
  const its = bought.filter(({ by }) => by === one.by);
  return [...bought.filter((other) => its.length < KEPT || other !== its[0]), one];
}

export const nothing = (block = -1n): Sold => ({ low: Infinity, high: 0, count: 0, paid: "0", block: String(block), bought: [] });

/** Answers payments in the order they came, each once, also after it was started again. */
export class Shop {
  #feed: Feed;
  #files: Files;
  #sold = new Map<bigint, Sold>();
  #waiting = new Map<bigint, (Payment & { nth: number })[]>();
  /** The newest block up to which it has taken all payments. */
  #seen: bigint;
  /** What it answered since the budgets were last read, until they are compared. */
  #answered?: Payment[];

  constructor(feed: Feed, files: Files) {
    this.#feed = keeping(feed);
    this.#files = files;
    this.#seen = files.answered;
  }

  /** Whether some were paid for and not answered. */
  get isBehind() {
    return this.#waiting.size > 0;
  }

  /** Takes payments, a block's all at once and in their order. Those that it answered before are not taken again, also where a budget's file
   * is gone. `upTo` is the block up to which these are all: a later one can still get more. */
  take(paid: Payment[], upTo?: bigint) {
    // The session lost its last blocks, and new ones get their numbers.
    if (upTo !== undefined && upTo < this.#seen) {
      this.#files.answered = this.#seen = upTo;
      this.#sold.clear();
    }
    const counts = new Map<string, number>();
    for (const one of paid) {
      const place = `${one.budget} ${one.block}`, nth = (counts.get(place) ?? 0) + 1;
      counts.set(place, nth);
      const queue = this.#waiting.get(one.budget) ?? [];
      const last = queue.at(-1) ?? this.#of(one.budget), block = BigInt(last.block);
      if (one.block < block || (one.block === block && nth <= (last.nth ?? Infinity))) continue;
      // The same list, as `answer` may be at it.
      queue.push({ ...one, nth });
      this.#waiting.set(one.budget, queue);
    }
    // Only now, as a file that can't be read ends this early.
    if (upTo !== undefined) this.#seen = upTo;
  }

  /** To be called before the budgets are read for `settle`, as it answers meanwhile. */
  compares() {
    this.#answered = [];
  }

  /** Counts as missed what a budget spent and nobody can tell the shop of any more, such as when more was paid while it was away than it
   * reads. Not to be called while it answers, nor before it took all payments up to these blocks. */
  settle(standings: Standing[]) {
    for (const { budget, spent, block } of standings) {
      const sold = this.#of(budget);
      const waits = (this.#waiting.get(budget) ?? []).reduce((sum, one) => (one.block <= block ? sum + one.amount : sum), 0n);
      // Not what was paid after the budget was read.
      const later = (this.#answered ?? []).reduce((sum, one) => (one.budget === budget && one.block > block ? sum + one.amount : sum), 0n);
      const missed = spent - (settled(sold) - later) - waits;
      if (missed <= 0n) continue;
      const now = { ...sold, missed: String(BigInt(sold.missed ?? 0) + missed) };
      this.#files.write(budget, now);
      this.#sold.set(budget, now);
      this.#files.show(budget);
    }
    this.#answered = undefined;
  }

  /** Answers some of what it can for each budget, and says whether there is more. What has no second left to sell waits for the next, and
   * so does what could not be written down. */
  async answer() {
    let isMore = false;
    for (const [budget, queue] of this.#waiting) {
      let [sold, done] = [this.#of(budget), 0];
      for (; done < Math.min(queue.length, TURN); done++) {
        const { agent, order, amount, block, nth } = queue[done]!;
        if (amount >= PRICE) {
          const found = await next(this.#feed, sold);
          if (!found) break;
          const [second, { low, high }] = found;
          sold = {
            ...sold, first: Math.min(sold.first ?? second, second), last: Math.max(sold.last ?? second, second),
            low: Math.min(sold.low, low), high: Math.max(sold.high, high), count: sold.count + 1,
            bought: add(sold.bought, { by: agent, order: String(order), second, low, high }),
          };
        }
        sold = { ...sold, paid: String(BigInt(sold.paid) + amount), block: String(block), nth };
      }
      if (!done) continue;
      this.#files.write(budget, sold);
      this.#sold.set(budget, sold);
      const answered = queue.splice(0, done);
      this.#answered?.push(...answered);
      if (!queue.length) this.#waiting.delete(budget);
      else if (done === TURN) isMore = true;
      this.#files.show(budget);
    }
    return isMore;
  }

  /** Forgets budgets that got nothing lately. Their files have it all. */
  rest() {
    for (const budget of this.#sold.keys()) if (!this.#waiting.has(budget)) this.#sold.delete(budget);
  }

  /** Notes up to where all is answered, so that one that starts again goes on from there. */
  note() {
    if (!this.isBehind && this.#seen > this.#files.answered) this.#files.answered = this.#seen;
  }

  /** Drops files older than `ms`, once it is noted that they are answered. */
  drop(ms: number) {
    if (this.isBehind) return;
    this.note();
    this.#files.drop(ms);
  }

  #of(budget: bigint) {
    const known = this.#sold.get(budget);
    if (known) return known;
    const sold = this.#files.read(budget) ?? nothing(this.#files.answered);
    this.#sold.set(budget, sold);
    return sold;
  }
}

/** Between two signs of life. The page believes one for `CLOSED_MS`. */
const SIGN_MS = 10_000;
/** While some wait for the next second, and so often it looks again in case it heard of no payment. */
const [SOON_MS, IDLE_MS] = [500, 5000];
const MINUTE_MS = 60_000;
/** A budget runs for three days at most. */
const OLD_MS = 4 * 24 * 60 * MINUTE_MS;

/** Answers whatever `look` finds, as soon as it hears of a payment, until the function that it gives is called. */
export function open(
  { follow }: Pick<Flyby, "follow">, app: string, shop: Shop, files: Pick<Files, "serve">, look: (() => Promise<Payment[]>) & { upTo?: bigint }, budgets: ReturnType<typeof standing>,
  { report, alive }: { report(event: object): void; alive(at: number): void },
) {
  let [isBusy, isWanted, last, signed]: [boolean, boolean, string, number] = [false, false, "", 0];
  /** What `look` found and the shop could not take, as it gives most of it only once. */
  let found: Payment[] = [];
  /** Whether it may have missed some, after a start or while the session was away: then it reads how the open budgets stand. It answers and
   * gives signs of life meanwhile, also if that fails. */
  let [isUnsure, isFinding] = [true, false];
  /** What it read, until the budgets are compared with it. */
  let standings: Standing[] | undefined;
  async function find() {
    if (!isUnsure || isFinding) return;
    [isUnsure, isFinding] = [false, true];
    try {
      await budgets.find();
      shop.compares();
      const read = await budgets.standing();
      // Else the session was away meanwhile, and may have lost some of this.
      if (!isUnsure) standings = read;
      void act();
    } catch (e) {
      isUnsure = true;
      trouble(e);
    }
    isFinding = false;
  }
  async function act() {
    isWanted = true;
    if (isBusy) return;
    isBusy = true;
    while (isWanted) {
      isWanted = false;
      // Only these were read before the payments.
      const before = standings;
      try {
        shop.take(found);
        found = await look();
        shop.take(found, look.upTo);
        found = [];
        // Those that have paid meanwhile come in between.
        if (await shop.answer()) isWanted = true;
        if (Math.abs(Date.now() - signed) >= SIGN_MS) {
          shop.note();
          alive((signed = Date.now()));
        }
        if (before && standings === before) {
          shop.settle(before);
          standings = undefined;
        }
        if (!isUnsure && !isFinding) last = "";
      } catch (e) {
        trouble(e);
      }
    }
    isBusy = false;
  }
  function trouble(e: unknown) {
    const why = String(e);
    if (why !== last) report({ kind: "trouble", why });
    last = why;
  }
  const tidy = () => {
    try {
      shop.rest();
      files.serve(10 * MINUTE_MS);
      // Not before it has seen what was paid.
      if (signed) shop.drop(OLD_MS);
    } catch (e) {
      // Such as a page that is being swapped. The next time does it all.
      trouble(e);
    }
  };
  files.serve(OLD_MS);
  // Before the page is built, which takes the file along.
  alive(0);
  const unfollow = follow({ contracts: [engineAddress(app)], connected: () => { [isUnsure, standings] = [true, undefined]; void find(); return act(); }, take: () => void act() });
  const timers = [setInterval(() => { if (shop.isBehind) void act(); }, SOON_MS), setInterval(() => { void find(); void act(); }, IDLE_MS), setInterval(tidy, MINUTE_MS)];
  void act();
  void find();
  return () => {
    unfollow();
    timers.forEach(clearInterval);
  };
}

/** What a budget has got, in a file of its own. The shop goes by the one in `kept`, among its data. Pages and programs read the copies: in the
 * page's folder, and in the one that a live page was built into and is served from, once that is there. */
export class Files {
  readonly served: string;
  #kept: string;
  #page: string;
  #folder: string;
  #noted: string;

  constructor(kept: string, page: string, served: string, app: string) {
    [this.#kept, this.#page, this.served, this.#folder] = [kept, page, served, join("shop", app)];
    this.#noted = join(kept, `shop-answered-${app}.json`);
  }

  /** Leaves the shop's sign of life in the page's folder, and says in which file. */
  sign(sign: Sign) {
    const file = join(this.#page, "shop.json");
    mkdirSync(this.#page, { recursive: true });
    put(file, JSON.stringify(sign));
    return file;
  }

  /** The block up to which all payments are answered. It outlasts the budgets' files. */
  get answered() {
    return BigInt(parsed<{ block: string }>(this.#noted)?.block ?? -1);
  }
  set answered(block: bigint) {
    save(this.#noted, { block: String(block) });
  }

  read(budget: bigint): Sold | undefined {
    const sold = parsed<Sold>(join(this.#kept, this.#folder, `${budget}.json`));
    // JSON has no Infinity.
    return sold && { ...sold, low: sold.low ?? Infinity };
  }

  write(budget: bigint, sold: Sold) {
    save(join(this.#kept, this.#folder, `${budget}.json`), sold);
  }

  /** Copies a budget's file to where pages and programs read it, with its date. */
  show(budget: bigint) {
    this.#copy(`${budget}.json`);
  }
  #copy(name: string) {
    const file = join(this.#kept, this.#folder, name), text = readFileSync(file, "utf8"), { mtime } = statSync(file);
    mkdirSync(this.#page, { recursive: true });
    for (const root of this.#shown()) {
      // One at a time: a page that is swapped for a new one at this moment is not to be made here.
      for (const folder of [join(root, "shop"), join(root, this.#folder)]) if (!isThere(folder)) mkdirSync(folder);
      const copy = join(root, this.#folder, name);
      put(copy, text);
      utimesSync(copy, mtime, mtime);
    }
  }

  /** Copies what is new since `ms` ago once more: a page that was built meanwhile took older ones along, or none. */
  serve(ms: number) {
    const from = join(this.#kept, this.#folder);
    for (const name of list(from)) if (Date.now() - statSync(join(from, name)).mtimeMs < ms) this.#copy(name);
  }

  /** Drops what is older, of every contract that had its shop here. */
  drop(ms: number) {
    for (const all of [this.#kept, ...this.#shown()].map((root) => join(root, "shop"))) {
      for (const app of list(all)) {
        for (const name of list(join(all, app))) if (Date.now() - statSync(join(all, app, name)).mtimeMs > ms) rmSync(join(all, app, name), { force: true });
      }
    }
  }

  #shown() {
    return [this.#page, ...(isThere(this.served) ? [this.served] : [])];
  }
}

function parsed<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    // Older ones may be half written, by a power cut.
    if ((e as NodeJS.ErrnoException).code === "ENOENT" || e instanceof SyntaxError) return undefined;
    throw e;
  }
}
function put(file: string, text: string) {
  writeFileSync(`${file}.new`, text);
  renameSync(`${file}.new`, file);
}
const isThere = (folder: string) => statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false;
const list = (folder: string) => (isThere(folder) ? readdirSync(folder) : []);
