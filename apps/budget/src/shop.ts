import { type Flyby, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { budget } from "./budget.ts";
import { since } from "./since.ts";

const { PayEvent } = budget.v0_1;
/** What it asks for one second of Bitcoin's price. */
export const PRICE = TOKEN / 100n;

/** An amount in full, as it is signed, spent or given back. */
export const exact = (amount: bigint) => (Number(amount) / Number(TOKEN)).toLocaleString("en", { maximumFractionDigits: 7 });

export interface Payment {
  budget: bigint;
  /** Which of its programs paid, and that one's own number for it: another may use the same one. */
  agent: string;
  order: bigint;
  amount: bigint;
  /** Where it is in the session's history. One transaction can pay more than once. */
  block: bigint;
}

/** All payments to `address` since the last look, oldest first. The first look reads from block `after` on, but no more than the last
 * `blocks`, or without one the newest `few` that are among the session's last 20,000 events. */
export const payments = (client: Flyby["client"], app: ContractAddress, address: ContractAddress, few: number, { after, blocks, gone }: { after?: bigint; blocks?: bigint; gone?: (from: bigint, until: bigint) => void } = {}) =>
  since(client, [PayEvent.filter({ addresses: [app], topics: { to: address } })], (event, block): Payment | undefined => {
    const pay = PayEvent.decode(event);
    return pay ? { budget: pay.topics.budget, agent: toBase58(pay.fields.agent), order: pay.fields.order, amount: pay.fields.amount, block } : undefined;
  }, after === undefined ? { few, most: 20 } : { after, blocks, gone });

/** The shop as its program tells of it, and when it last did, by its clock. */
export interface Sign { app: string; address: string; at: number }
/** One that said nothing for so long is closed. */
export const CLOSED_MS = 45_000;
/** Whether the shop is there, by its signs of life. */
export class Life {
  #at: number | undefined;
  #since = -Infinity;
  /** The first sign may be old, by a clock that is not the one here. A second one shows that the shop is there, unless it is 0, of one
   * that only starts. */
  saw(at: number, now: number) {
    if (at !== this.#at) [this.#since, this.#at] = [this.#at === undefined || !at ? at : now, at];
  }
  isOpen(now: number) {
    return Math.abs(now - this.#since) < CLOSED_MS;
  }
}
/** Whoever has paid for so many that the shop has not answered pays no more until it does. */
export const MOST_OPEN = 10;

/** One second of Bitcoin's price, in dollars, and which program's order paid for it. */
export interface Bought { by: string; order: string; second: number; low: number; high: number }
/** What a budget has got from the shop. */
export interface Sold {
  /** The first and the last second. All between them were sold too, apart from those without a price. */
  first?: number;
  last?: number;
  low: number;
  high: number;
  count: number;
  /** All that was paid, by now and up to which block, as text. Of that block's payments `nth` were counted, or all without it. */
  paid: string;
  block: string;
  nth?: number;
  /** All that was paid while the shop was away and that it can't answer any more, as text. */
  missed?: string;
  /** The newest, oldest first. */
  bought: Bought[];
}

/** What the shop is done with, answered or missed. */
export const settled = (sold?: Sold) => BigInt(sold?.paid ?? 0) + BigInt(sold?.missed ?? 0);
/** How many payments these are, at least. */
export const purchases = (amount: bigint) => Math.max(0, Math.ceil(Number(amount) / Number(PRICE)));
export const missedOf = (sold?: Sold) => purchases(BigInt(sold?.missed ?? 0));

/** What a budget's programs have paid `shop` together. */
export const spentAt = (programs: { to: ContractAddress; spent: bigint }[], shop: string) =>
  programs.reduce((sum, { to, spent }) => (toBase58(to) === shop ? sum + spent : sum), 0n);

/** Reads a file of the shop's. Nothing if there is none: some servers give a page for what they don't have. */
async function read<T>(url: string): Promise<T | undefined> {
  const answer = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(5000) });
  if (answer.status === 404) return undefined;
  if (!answer.ok) throw new Error(`${url} gave ${answer.status}`);
  return answer.json().catch((e) => { if (e instanceof SyntaxError) return undefined; throw e; });
}
/** The shop at this page, if it is of this contract. */
export async function signAt(page: string, app: string) {
  const sign = await read<Sign>(`${page}/shop.json`);
  return sign?.app === app ? sign : undefined;
}
export const soldTo = (page: string, app: string, budget: bigint) => read<Sold>(`${page}/shop/${app}/${budget}.json`);

export const dollars = (price: number) => price.toLocaleString("en", { style: "currency", currency: "USD" });
/** A second as a time of day, in UTC. */
export const clockOf = (second: number) => new Date(second * 1000).toISOString().slice(11, 19);
