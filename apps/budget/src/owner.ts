import { clientOptions, engineAddress, type Flyby, gas, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/budget/index.js";
import { Account } from "../../account.ts";
import { send, unsure } from "../../send.ts";
import { Budgets } from "./budget.ts";
import { Program } from "./program.ts";

const { budget: read, fund, close } = Budgets.v0_1;
export const START = 100;

/** A budget's number on Stellar, and on the session. */
interface Place {
  id: bigint;
  session: bigint;
  /** What its program signs with. */
  key: Uint8Array;
}

export class Owner extends Account {
  #contract: string;

  constructor(flyby: Flyby, contracts: { home: string; app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "budget", start: BigInt(START) * TOKEN, spends: [token] });
    this.#contract = contracts.home;
  }

  /** The last budget opened in this browser on this session. */
  get place(): Place | undefined {
    const saved = localStorage.getItem(this.#saved);
    if (!saved) return undefined;
    const { id, session, key } = JSON.parse(saved);
    return { id: BigInt(id), session: BigInt(session), key: Uint8Array.from(key) };
  }

  /** The program that spends it. */
  get program() {
    return new Program(this.flyby, this.app, this.place!.key);
  }

  /** Signs the limits on Stellar, and waits until the session has them. `ends` is in Unix time. The
   * program gets a new key each time, or one that was stolen could spend this budget too. */
  async open(perMinute: bigint, ends: number) {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const program = new Program(this.flyby, this.app, key);
    await program.ready();
    const home = this.#home;
    const terms = { owner: this.stellar.publicKey(), agent: program.address, per_minute: perMinute, ends: BigInt(ends) };
    await this.flyby.hasRoom();
    const id = (await send(await home.open(terms))).unwrap();
    const { session } = (await home.budget({ id }).catch(unsure)).result.unwrap();
    localStorage.setItem(this.#saved, JSON.stringify({ id: String(id), session: String(session), key: [...key] }));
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
    return `budget-open-${this.#contract}-${this.flyby.status.operator}`;
  }

  get #home() {
    return new Home({ ...clientOptions(this.flyby.status.network, this.stellar), contractId: this.#contract });
  }
}
