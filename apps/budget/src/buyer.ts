import { clockOf, dollars, type Sold } from "./shop.ts";

/** So long it asks for what was paid for, after the last payment or answer. */
const WAITS_MS = 15_000;

export const priceOf = ({ low, high }: { low: number; high: number }) => (low === high ? dollars(low) : `${dollars(low)} to ${dollars(high)}`);

/** All that a budget has got, in a sentence. */
export const all = ({ count, first, last, low, high }: Sold) =>
  (count === 1 ? `1 second, ${clockOf(first!)} UTC, ${priceOf({ low, high })}` : `${count.toLocaleString("en")} seconds between ${clockOf(first!)} and ${clockOf(last!)} UTC, from ${dollars(low)} to ${dollars(high)}`);

/** Collects what a program outside the page has paid for: the shop's answers, by the order that each was paid with. */
export class Buyer {
  #ask: (budget: bigint) => Promise<Sold | undefined>;
  #say: (text: string) => void;
  #open = new Map<bigint, { orders: Set<string>; at: number; isDone: boolean }>();

  constructor(ask: (budget: bigint) => Promise<Sold | undefined>, say: (text: string) => void) {
    [this.#ask, this.#say] = [ask, say];
  }

  paid(budget: bigint, order: bigint) {
    const one = this.#open.get(budget) ?? { orders: new Set(), at: 0, isDone: false };
    one.orders.add(String(order));
    one.at = Date.now();
    this.#open.set(budget, one);
  }

  /** Nothing more is paid from it. What was is still waited for. */
  done(budget: bigint) {
    const one = this.#open.get(budget);
    if (one) one.isDone = true;
  }

  /** Asks the shop once for each budget that waits. */
  async look() {
    for (const [id, one] of this.#open) {
      if (!one.orders.size && !one.isDone) continue;
      const sold = await this.#ask(id);
      for (const got of sold?.bought ?? []) {
        if (!one.orders.delete(got.order)) continue;
        one.at = Date.now();
        this.#say(`Budget ${id}: got ${clockOf(got.second)} UTC, ${priceOf(got)}, for order ${got.order}`);
      }
      const isLate = Date.now() - one.at > WAITS_MS;
      if (one.orders.size && !isLate) continue;
      if (one.orders.size) this.#say(`Budget ${id}: no answer from the shop to ${one.orders.size} of its orders`);
      one.orders.clear();
      if (!one.isDone) continue;
      this.#open.delete(id);
      if (sold?.count) this.#say(`Budget ${id}: all it bought is Bitcoin's price in ${all(sold)}`);
    }
  }
}
