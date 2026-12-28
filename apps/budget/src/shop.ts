import { engineAddress, type Flyby, TOKEN } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { past } from "../../past.ts";
import { budget } from "./budget.ts";

const { PayEvent } = budget.v0_1;
/** What it asks for one look at the price. */
export const PRICE = TOKEN / 100n;

export interface Payment {
  budget: bigint;
  /** The payer's own number, so another budget may use the same one. */
  order: bigint;
  amount: bigint;
}

/** The answers to the `most` newest orders, by "<budget>/<order>". Orders are numbered by the time. */
export const newest = (answers: Record<string, string>, most: number) => {
  const order = ([key]: [string, string]) => Number(key.split("/")[1]);
  return Object.fromEntries(Object.entries(answers).sort((a, b) => order(a) - order(b)).slice(-most));
};

/** A shop that answers an order once it sees the money, which needs no account or API key. */
export class Shop {
  #client: Flyby["client"];
  #filters: ReturnType<typeof PayEvent.filter>[];
  #known = new Set<string>();
  #waiting: Payment[] = [];
  /** Payments up to this block were read. */
  #read?: bigint;

  constructor(flyby: Flyby, app: string, address: ContractAddress) {
    this.#client = flyby.client;
    this.#filters = [PayEvent.filter({ addresses: [engineAddress(app)], topics: { to: address } })];
  }

  /** Reads the session's history: once back to the newest `few` payments, then only what came since, so
   * that one made while this shop was cut off is answered too. */
  async look(few: number) {
    const filters = this.#filters;
    const from = this.#read;
    if (from === undefined) {
      // Before the payments, or one that comes meanwhile would be missed.
      const now = await this.#client.getEvents({ filters, limit: 1, start: { order: "descending", anchor: { kind: "atEnd" } } });
      // A new shop has no payments to find, however far back it looks.
      const found = await past(this.#client, filters, paid, (seen) => seen.length >= few, 20);
      // Those before them were answered when they were new, and nobody has kept at what price.
      found.slice(0, few).reverse().forEach(this.#add);
      this.#read = now.latestIndexedBlockHeight;
      return;
    }
    let cursor: string | null = null;
    let newest: bigint | undefined;
    do {
      const page: Awaited<ReturnType<Flyby["client"]["getEvents"]>> = await this.#client.getEvents(
        cursor ? { filters, cursor } : { filters, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: from } } },
      );
      for (const { event } of page.events) this.#add(paid(event));
      newest ??= page.latestIndexedBlockHeight;
      cursor = page.nextCursor;
    } while (cursor);
    this.#read = newest;
  }

  /** The orders to answer now, oldest first. Each is given once. */
  take() {
    return this.#waiting.splice(0);
  }

  #add = (payment: Payment | undefined) => {
    if (!payment || payment.amount < PRICE) return;
    const key = `${payment.budget}/${payment.order}`;
    if (this.#known.has(key)) return;
    this.#known.add(key);
    this.#waiting.push(payment);
  };
}

function paid(event: Parameters<typeof PayEvent.decode>[0]): Payment | undefined {
  const pay = PayEvent.decode(event);
  return pay ? { budget: pay.topics.budget, order: pay.fields.order, amount: pay.fields.amount } : undefined;
}
