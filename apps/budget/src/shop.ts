import { engineAddress, type Flyby, TOKEN } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { budget } from "./budget.ts";
import { since } from "./since.ts";

const { PayEvent } = budget.v0_1;
/** What it asks for one look at the price. */
export const PRICE = TOKEN / 100n;

/** An amount in full, as it is signed, spent or given back. */
export const exact = (amount: bigint) => (Number(amount) / Number(TOKEN)).toLocaleString("en", { maximumFractionDigits: 7 });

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
  #known = new Set<string>();
  #waiting: Payment[] = [];
  #paid: () => Promise<Payment[]>;

  /** Of the payments from before it opened it answers the newest `few`. A new shop has none to find, however far back it looks. */
  constructor(flyby: Pick<Flyby, "client">, app: string, address: ContractAddress, few: number) {
    this.#paid = since(flyby.client, [PayEvent.filter({ addresses: [engineAddress(app)], topics: { to: address } })], paid, { few, most: 20 });
  }

  /** Reads the session's history, so that a payment made while this shop was cut off is answered too. */
  async look() {
    for (const payment of await this.#paid()) this.#add(payment);
  }

  /** The orders to answer now, oldest first. Each is given once. */
  take() {
    return this.#waiting.splice(0);
  }

  #add(payment: Payment) {
    if (payment.amount < PRICE) return;
    const key = `${payment.budget}/${payment.order}`;
    if (this.#known.has(key)) return;
    this.#known.add(key);
    this.#waiting.push(payment);
  }
}

function paid(event: Parameters<typeof PayEvent.decode>[0]): Payment | undefined {
  const pay = PayEvent.decode(event);
  return pay ? { budget: pay.topics.budget, order: pay.fields.order, amount: pay.fields.amount } : undefined;
}
