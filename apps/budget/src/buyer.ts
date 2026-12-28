import { CLOSED_MS, clockOf, dollars, MOST_OPEN, type Sign, type Sold } from "./shop.ts";

/** So long after the last answer it says that some are missing, and sooner if nothing is paid for want of them. */
const [WAITS_MS, STOPS_MS] = [15_000, 3000];
/** So often it looks if the shop is open. */
const SIGN_MS = 5000;

export const priceOf = ({ low, high }: { low: number; high: number }) => (low === high ? dollars(low) : `${dollars(low)} to ${dollars(high)}`);

/** All that a budget has got, in a sentence. */
export const all = ({ count, first, last, low, high }: Sold) =>
  (count === 1 ? `1 second, ${clockOf(first!)} UTC, ${priceOf({ low, high })}` : `${count.toLocaleString("en")} seconds between ${clockOf(first!)} and ${clockOf(last!)} UTC, from ${dollars(low)} to ${dollars(high)}`);

/** Collects what a program outside the page has paid for: the shop's answers, by the order that each was paid with. */
export class Buyer {
  #ask: (budget: bigint) => Promise<Sold | undefined>;
  #sign: () => Promise<Sign | undefined>;
  #say: (text: string) => void;
  /** Since when each budget waits for an answer, and how bad it was told to be. */
  #open = new Map<bigint, { orders: Set<string>; at: number; isDone: boolean; told: 0 | 1 | 2 }>();
  /** The shop's last sign of life, when it was new here, and when it was asked for. */
  #seen: { at?: number; address?: string; since: number; asked: number } = { since: -Infinity, asked: -Infinity };
  #isOpen: boolean | undefined;
  /** Whom each budget pays. */
  #shops = new Map<bigint, string>();

  constructor(ask: (budget: bigint) => Promise<Sold | undefined>, sign: () => Promise<Sign | undefined>, say: (text: string) => void) {
    [this.#ask, this.#sign, this.#say] = [ask, sign, say];
  }

  /** The program has a budget that pays `shop`. */
  found(budget: bigint, shop: string) {
    this.#shops.set(budget, shop);
  }

  /** Whether to pay the shop for more: it is open, and has answered all but a few. */
  may(budget: bigint) {
    return !!this.#isOpen && this.#shops.get(budget) === this.#seen.address && (this.#open.get(budget)?.orders.size ?? 0) < MOST_OPEN;
  }

  paid(budget: bigint, order: bigint) {
    const one = this.#open.get(budget) ?? { orders: new Set(), at: 0, isDone: false, told: 0 };
    if (!one.orders.size) one.at = Date.now();
    one.orders.add(String(order));
    this.#open.set(budget, one);
  }

  /** Nothing more is paid from it. What was is still waited for. */
  done(budget: bigint) {
    this.#shops.delete(budget);
    const one = this.#open.get(budget);
    if (one) [one.isDone, one.at] = [true, Date.now()];
  }

  /** Looks if the shop is open, and asks it once for each budget that waits. */
  async look() {
    await this.#lookIn();
    for (const [id, one] of this.#open) {
      if (!one.orders.size && !one.isDone) continue;
      const sold = await this.#ask(id);
      for (const got of sold?.bought ?? []) {
        if (!one.orders.delete(got.order)) continue;
        [one.at, one.told] = [Date.now(), 0];
        this.#say(`Budget ${id}: got ${clockOf(got.second)} UTC, ${priceOf(got)}, for order ${got.order}`);
      }
      const { size } = one.orders, isStopped = size >= MOST_OPEN && !one.isDone, bad = isStopped ? 2 : 1;
      if (size && Date.now() - one.at <= (isStopped ? STOPS_MS : WAITS_MS)) continue;
      if (size && one.told < bad) {
        one.told = bad;
        this.#say(`Budget ${id}: no answer from the shop to ${size} of its orders${isStopped ? ". Your program pays nothing more until they come" : ""}`);
      }
      if (!one.isDone) continue;
      this.#open.delete(id);
      if (sold?.count) this.#say(`Budget ${id}: all it bought is Bitcoin's price in ${all(sold)}`);
    }
  }

  async #lookIn() {
    if (Date.now() - this.#seen.asked < SIGN_MS) return;
    this.#seen.asked = Date.now();
    const { at, address } = (await this.#sign()) ?? {};
    if (address !== undefined) this.#seen.address = address;
    // The first one may be old, by a clock that is not the one here. A second one shows that the shop is there.
    if (at !== undefined && at !== this.#seen.at) [this.#seen.since, this.#seen.at] = [this.#seen.at === undefined ? at : Date.now(), at];
    const isOpen = Math.abs(Date.now() - this.#seen.since) < CLOSED_MS;
    if (isOpen !== this.#isOpen) this.#say(isOpen ? "The shop is open." : "The shop is closed right now. Your program pays nothing until it's back.");
    this.#isOpen = isOpen;
    for (const [id, shop] of this.#shops) {
      if (this.#seen.address === undefined || shop === this.#seen.address) continue;
      this.#shops.delete(id);
      this.#say(`Budget ${id} pays a shop that isn't there any more, so your program pays nothing from it`);
    }
  }
}
