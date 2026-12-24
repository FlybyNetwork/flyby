import { type Flyby, gas, run, TOKEN } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { Budgets } from "./budget.ts";

const { pay } = Budgets.v0_1;

/** A program that spends a budget. It holds only its own key, so it can run
 * anywhere: in Node as it does here in the page. */
export class Program {
  readonly address: ContractAddress;
  #flyby: Flyby;
  #app: ContractAddress;
  #wallet: ReturnType<Flyby["wallet"]>;

  constructor(flyby: Flyby, app: ContractAddress, key: Uint8Array) {
    this.#flyby = flyby;
    this.#app = app;
    this.#wallet = flyby.wallet(key);
    this.address = this.#wallet.account.address;
  }

  /** Gets it what its calls cost on the session, which is worth nothing elsewhere. */
  async ready() {
    const { rawBalance } = await this.#flyby.client.getBalance({ address: this.address });
    if (rawBalance < TOKEN) await this.#flyby.faucet(this.address);
  }

  /** Pays for `order`. "TooFast" means wait, and any other refusal that this budget is done. */
  async pay(id: bigint, to: ContractAddress, amount: bigint, order: bigint) {
    await run(this.#wallet, pay.invocation(this.#app, gas(), { id, to, amount, order }), pay);
  }
}
