import { clientOptions, engineAddress, type Flyby, gas, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/stream/index.js";
import { Account } from "../../account.ts";
import { type stream, Streams } from "./stream.ts";

const { stream: read, fund } = Streams.v0_1;
export const START = 100;

/** A stream's number on Stellar, and on the session. */
interface Place {
  id: bigint;
  session: bigint;
}

export class Payer extends Account {
  #contract: string;

  constructor(flyby: Flyby, contracts: { home: string; app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "stream", start: BigInt(START) * TOKEN, spends: [token] });
    this.#contract = contracts.home;
  }

  /** The last stream opened in this browser. */
  get place(): Place | undefined {
    const saved = localStorage.getItem(this.#saved);
    if (!saved) return undefined;
    const { id, session } = JSON.parse(saved);
    return { id: BigInt(id), session: BigInt(session) };
  }

  /** Signs the terms on Stellar, and waits until the session has them. `ends` is in Unix time. */
  async open(to: string, perSecond: bigint, ends: number) {
    const home = this.#home;
    const terms = { payer: this.stellar.publicKey(), to, per_second: perSecond, ends: BigInt(ends) };
    const id = (await (await home.open(terms)).signAndSend()).result.unwrap();
    const { session } = (await home.stream({ id })).result.unwrap();
    localStorage.setItem(this.#saved, JSON.stringify({ id: String(id), session: String(session) }));
    await this.flyby.arrived(session);
    return session;
  }

  async fund(id: bigint, amount: bigint) {
    await this.call(fund.invocation(this.app, gas(), { id, amount }), fund);
  }

  /** As of the last call that changed it. */
  async look(id: bigint) {
    return (await read.view({ client: this.flyby.client, address: this.app, args: { id } })).value ?? undefined;
  }

  /** Ends it early. The session then pays what was earned and sends back the rest. */
  async end(id: bigint) {
    (await (await this.#home.end({ id })).signAndSend()).result.unwrap();
  }

  get #saved() {
    return `stream-last-${this.#contract}`;
  }

  get #home() {
    return new Home({ ...clientOptions(this.flyby.status.network, this.stellar), contractId: this.#contract });
  }
}

/** All that was earned by `now`, in milliseconds: the contract's own sum, counted on from its last call. */
export function earned({ left, owed, paid, per_second, since, ends }: stream.v0_1.Stream, now: number) {
  const until = BigInt(Math.floor(now * 1e6));
  const time = (until < ends ? until : ends) - since;
  const more = time > 0n ? (per_second * time) / 1_000_000_000n : 0n;
  return paid + owed + (more < left ? more : left);
}
