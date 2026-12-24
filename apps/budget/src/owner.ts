import { clientOptions, engineAddress, type Flyby, gas, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/budget/index.js";
import type { ContractAddress } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { send, unsure } from "../../send.ts";
import { Budgets } from "./budget.ts";

const { budget: read, fund, close } = Budgets.v0_1;
export const START = 100;

/** A budget's number on Stellar, and on the session. */
interface Place {
  id: bigint;
  session: bigint;
}

export class Owner extends Account {
  #contract: string;

  constructor(flyby: Flyby, contracts: { home: string; app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "budget", start: BigInt(START) * TOKEN, spends: [token] });
    this.#contract = contracts.home;
  }

  /** The last budget opened in this browser. */
  get place(): Place | undefined {
    const saved = localStorage.getItem(this.#saved);
    if (!saved) return undefined;
    const { id, session } = JSON.parse(saved);
    return { id: BigInt(id), session: BigInt(session) };
  }

  /** Signs the limits on Stellar, and waits until the session has them. `ends` is in Unix time. */
  async open(program: ContractAddress, perMinute: bigint, ends: number) {
    const home = this.#home;
    const terms = { owner: this.stellar.publicKey(), agent: program, per_minute: perMinute, ends: BigInt(ends) };
    const id = (await send(await home.open(terms))).unwrap();
    const { session } = (await home.budget({ id }).catch(unsure)).result.unwrap();
    localStorage.setItem(this.#saved, JSON.stringify({ id: String(id), session: String(session) }));
    await this.flyby.arrived(session).catch(unsure);
    return session;
  }

  async fund(id: bigint, amount: bigint) {
    await this.call(fund.invocation(this.app, gas(), { id, amount }), fund);
  }

  /** As it stands on the session. */
  async look(id: bigint) {
    return (await read.view({ client: this.flyby.client, address: this.app, args: { id } })).value ?? undefined;
  }

  /** Sends back what is left, in case the timer did not. */
  async close(id: bigint) {
    await this.call(close.invocation(this.app, gas(), { id }), close);
  }

  /** Ends it early. The session then sends back what is left. */
  async end(id: bigint) {
    (await send(await this.#home.end({ id }))).unwrap();
  }

  get #saved() {
    return `budget-last-${this.#contract}`;
  }

  get #home() {
    return new Home({ ...clientOptions(this.flyby.status.network, this.stellar), contractId: this.#contract });
  }
}
