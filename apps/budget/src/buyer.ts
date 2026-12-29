import { clockOf, dollars, Life, MOST_OPEN, missedOf, purchases, settled, type Sign, type Sold } from "./shop.ts";

/** So long after the last answer it says that some are missing, and sooner if nothing is paid for want of them. */
const [WAITS_MS, STOPS_MS] = [15_000, 3000];
/** So often it looks if the shop is open. */
const SIGN_MS = 5000;
/** A payment whose own answer was lost lands in this time or not at all. Its call is good for 3 s. */
const LANDS_MS = 5000;

export const priceOf = ({ low, high }: { low: number; high: number }) => (low === high ? dollars(low) : `${dollars(low)} to ${dollars(high)}`);

/** All that a budget has got, in a sentence. */
export const all = ({ count, first, last, low, high }: Sold) =>
  (count === 1 ? `1 second, ${clockOf(first!)} UTC, ${priceOf({ low, high })}` : `${count.toLocaleString("en")} seconds between ${clockOf(first!)} and ${clockOf(last!)} UTC, from ${dollars(low)} to ${dollars(high)}`);

/** What a budget waits for. */
interface Open {
  /** The orders that the shop has not answered, and when each was done with, paid or not. */
  orders: Map<string, number | undefined>;
  /** Since when it waits for an answer, and how bad that was told to be. */
  at: number;
  told: 0 | 1 | 2;
  isDone: boolean;
  /** What was spent when it was found, until the shop has answered all that, and how many payments of it are missing. */
  before?: bigint;
  missing: number;
  /** Orders that were done with once this much was spent. When the shop has answered all that, their answers don't come any more. */
  old?: { spent: bigint; orders: string[] };
  /** How many payments the shop has missed, as told. */
  missed: number;
}

/** Collects what a program outside the page has paid for: the shop's answers, by the order that each was paid with. */
export class Buyer {
  #ask: (budget: bigint) => Promise<Sold | undefined>;
  #sign: () => Promise<Sign | undefined>;
  #spent: (budget: bigint) => Promise<bigint | undefined>;
  /** The program's address: a budget can have others. */
  #by: string;
  #say: (text: string) => void;
  #open = new Map<bigint, Open>();
  #life = new Life();
  /** The shop's address, and when its last sign of life was asked for. */
  #seen: { address?: string; asked: number } = { asked: -Infinity };
  #isOpen: boolean | undefined;
  /** Whom each budget pays. */
  #shops = new Map<bigint, string>();

  /** `by` is the program's address, and `spent` what the session says that all programs of a budget have paid the shop. */
  constructor(
    by: string, ask: (budget: bigint) => Promise<Sold | undefined>, sign: () => Promise<Sign | undefined>, spent: (budget: bigint) => Promise<bigint | undefined>, say: (text: string) => void,
  ) {
    [this.#by, this.#ask, this.#sign, this.#spent, this.#say] = [by, ask, sign, spent, say];
  }

  /** The shop's address, once it has said it. */
  get shop() {
    return this.#seen.address;
  }

  /** The program has a budget that pays `shop`, which has got this much from it, maybe before the program was started again. */
  found(budget: bigint, shop: string, spent: bigint) {
    this.#shops.set(budget, shop);
    const one = this.#of(budget);
    one.isDone = false;
    // Those that it waits for already are of this too.
    if (spent && !one.orders.size) [one.before, one.missing] = [spent, purchases(spent)];
  }
  #of(budget: bigint) {
    const one: Open = this.#open.get(budget) ?? { orders: new Map(), at: Date.now(), isDone: false, told: 0, missing: 0, missed: 0 };
    this.#open.set(budget, one);
    return one;
  }

  /** Whether to pay the shop for more: it is open, and has answered all but a few. */
  may(budget: bigint) {
    return !!this.#isOpen && this.#shops.get(budget) === this.#seen.address && this.#unanswered(budget) < MOST_OPEN;
  }

  #unanswered(budget: bigint) {
    const { orders, missing } = this.#of(budget);
    return orders.size + missing;
  }

  /** A payment is on its way, so the budget is not done, whatever was said of it before. */
  paying(budget: bigint, order: bigint) {
    const one = this.#of(budget);
    if (!this.#unanswered(budget)) one.at = Date.now();
    one.isDone = false;
    one.orders.set(String(order), undefined);
  }
  /** What became of it. One that was paid, or that nobody knows of, is waited for until the shop is done with all that the budget spent. */
  sent(budget: bigint, order: bigint, isPaid: boolean | undefined) {
    const orders = this.#open.get(budget)?.orders;
    if (isPaid === false) orders?.delete(String(order));
    // The shop may have been faster.
    else if (orders?.has(String(order))) orders.set(String(order), Date.now());
  }

  /** Nothing more is paid from it. What was is still waited for. */
  done(budget: bigint) {
    this.#shops.delete(budget);
    const one = this.#open.get(budget);
    if (one) [one.isDone, one.at] = [true, Date.now()];
  }

  /** Looks if the shop is open, and asks it once for each budget that waits. What can't be read is thrown in the end, as time goes on
   * without it. */
  async look() {
    const failed: unknown[] = [];
    const tried = <T>(work: Promise<T>) => work.catch((e) => void failed.push(e));
    await this.#lookIn(tried);
    for (const [id, one] of this.#open) {
      if (!one.orders.size && one.before === undefined && !one.isDone) continue;
      const old = [...one.orders].filter(([, at]) => at !== undefined && Date.now() - at > LANDS_MS);
      // Before the shop's file, which then has all of this.
      const spent = old.length ? await tried(this.#spent(id)) : undefined;
      // Other programs go on paying, so the shop may never have answered all that is spent by now. Less is spent only if the session lost blocks.
      if (spent !== undefined && !(one.old && one.old.spent <= spent)) one.old = { spent, orders: old.map(([order]) => order) };
      const before = failed.length, sold = await tried(this.#ask(id)), isRead = failed.length === before;
      for (const got of sold?.bought ?? []) {
        if (got.by !== this.#by || !one.orders.delete(got.order)) continue;
        [one.at, one.told] = [Date.now(), 0];
        this.#say(`Budget ${id}: got ${clockOf(got.second)} UTC, ${priceOf(got)}, for order ${got.order}`);
      }
      const paid = settled(sold), missed = missedOf(sold);
      if (missed > one.missed) this.#say(`Budget ${id}: ${missed} ${missed === 1 ? "payment was" : "payments were"} missed while the shop was away`);
      if (isRead) one.missed = missed;
      if (one.old && isRead && paid >= one.old.spent) {
        for (const order of one.old.orders) one.orders.delete(order);
        one.old = undefined;
      }
      if (one.before !== undefined && isRead) {
        const missing = purchases(one.before - paid);
        if (missing < one.missing) [one.at, one.told] = [Date.now(), 0];
        one.missing = missing;
        if (!missing) one.before = undefined;
      }
      const size = this.#unanswered(id), isStopped = size >= MOST_OPEN && !one.isDone, bad = isStopped ? 2 : 1;
      if ((size || !isRead) && Date.now() - one.at <= (isStopped ? STOPS_MS : WAITS_MS)) continue;
      if (size && one.told < bad) {
        one.told = bad;
        this.#say(`Budget ${id}: no answer from the shop to ${size} of its orders${isStopped ? ". Your program pays nothing more until they come" : ""}`);
      }
      if (!one.isDone) continue;
      this.#open.delete(id);
      if (sold?.count) this.#say(`Budget ${id}: all it bought is Bitcoin's price in ${all(sold)}`);
    }
    if (failed.length) throw failed[0];
  }

  async #lookIn(tried: <T>(work: Promise<T>) => Promise<T | void>) {
    if (Date.now() - this.#seen.asked < SIGN_MS) return;
    this.#seen.asked = Date.now();
    const { at, address } = (await tried(this.#sign())) ?? {};
    if (address !== undefined) this.#seen.address = address;
    if (at !== undefined) this.#life.saw(at, Date.now());
    const isOpen = this.#life.isOpen(Date.now());
    if (isOpen !== this.#isOpen) this.#say(isOpen ? "The shop is open." : "The shop is closed right now. Your program pays nothing until it's back.");
    this.#isOpen = isOpen;
    for (const [id, shop] of this.#shops) {
      if (this.#seen.address === undefined || shop === this.#seen.address) continue;
      this.#shops.delete(id);
      this.#open.delete(id);
      this.#say(`Budget ${id} pays a shop that isn't there any more, so your program pays nothing from it`);
    }
  }
}
