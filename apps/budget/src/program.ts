import { type Flyby, gas, run } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { past } from "../../past.ts";
import { fund } from "../../storage.ts";
import { Budgets, budget } from "./budget.ts";

const { budget: read, pay } = Budgets.v0_1;
const { FundEvent } = budget.v0_1;

const MINUTE_MS = 60_000;
/** Between two payments, however much the budget still allows. */
const PAUSE_MS = 50;
/** It tries again after this long at the latest, as its clock may be wrong. */
const LONGEST_MS = 1000;

/** How many milliseconds `amount` takes to come back, counted as `pay` in contract/src/lib.rs does. */
export const back = (amount: bigint, perMinute: bigint) => Number(amount * BigInt(MINUTE_MS)) / Number(perMinute);

/** A budget as it stands on the session. */
export async function look({ client }: Pick<Flyby, "client">, app: ContractAddress, id: bigint) {
  return (await read.view({ client, address: app, args: { id } })).value ?? undefined;
}

/** A program that spends a budget. It holds only its own key, so it can run
 * anywhere: in Node with agent.ts as it does here in the page. */
export class Program {
  readonly address: ContractAddress;
  #flyby: Flyby;
  #app: ContractAddress;
  #wallet: ReturnType<Flyby["wallet"]>;
  /** Budgets that are over, so not to be asked about again. */
  #over = new Set<bigint>();

  constructor(flyby: Flyby, app: ContractAddress, key: Uint8Array) {
    this.#flyby = flyby;
    this.#app = app;
    this.#wallet = flyby.wallet(key);
    this.address = this.#wallet.account.address;
  }

  /** Gets it what its calls cost on the session, which is worth nothing elsewhere. */
  ready() {
    return fund(this.#flyby, this.address);
  }

  /** The budget it can pay `amount` from now, if somebody gave it one. Budgets are found by the money that was put in them. */
  async find(amount: bigint, pages = 1) {
    const filters = [FundEvent.filter({ addresses: [this.#app], topics: { agent: this.address } })];
    const found = await past(this.#flyby.client, filters, (event) => FundEvent.decode(event)?.topics.budget, () => false, pages);
    for (const id of new Set(found)) {
      if (this.#over.has(id)) continue;
      const budget = await look(this.#flyby, this.#app, id);
      if (!budget || budget.over) this.#over.add(id);
      else if (budget.left >= amount) return { id, ...budget };
    }
    return undefined;
  }

  /** Pays for `order`. "TooFast" means wait, and any other refusal that this budget is done. */
  async pay(id: bigint, amount: bigint, order: bigint) {
    await run(this.#wallet, pay.invocation(this.#app, gas(), { id, amount, order }), pay);
  }

  /** Pays `amount` again and again, as fast as the budget lets it, until `isOn` says no. Throws what the contract refuses
   * once the budget is done. */
  async spend(id: bigint, amount: bigint, { isOn = () => true, paid = () => {}, now = Date.now }: { isOn?: () => boolean; paid?: (order: bigint) => void; now?: () => number } = {}) {
    const budget = await look(this.#flyby, this.#app, id);
    if (!budget) throw new Error("NotHere");
    const time = back(amount, budget.per_minute);
    let fullAt = Number(budget.full_at / 1_000_000n);
    while (isOn()) {
      const order = BigInt(Date.now());
      const from = now();
      try {
        await this.pay(id, amount, order);
        fullAt = Math.max(fullAt, from) + time;
        paid(order);
      } catch (e) {
        if ((e as Error).message !== "TooFast") throw e;
        fullAt = Number(((await look(this.#flyby, this.#app, id))?.full_at ?? 0n) / 1_000_000n);
      }
      const wait = fullAt + time - MINUTE_MS - now();
      await new Promise((done) => setTimeout(done, Math.min(Math.max(wait, PAUSE_MS), LONGEST_MS)));
    }
  }
}
