// A player's record on Stellar, and the ways to get it back, which need nothing of a session.

import { clientOptions, openHub, openRpc, type StellarNetwork } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/dice/index.js";
import { Address, Keypair } from "@stellar/stellar-sdk";
import { inTurn } from "../../account.ts";
import { send } from "../../send.ts";

/** About how long a ledger takes. */
const LEDGER_S = 5;
export const xdrOf = (address: string) => new Address(address).toScVal().toXdr();

export class Loan {
  readonly user: string;
  protected readonly owner;
  protected readonly stellar;
  readonly #on: { network: StellarNetwork; hub: string };
  readonly #home: string;
  /** The last call to Stellar with the browser's key. */
  #sent: Promise<unknown> = Promise.resolve();

  constructor(on: { network: StellarNetwork; hub: string }, home: string, key: Uint8Array) {
    this.owner = Keypair.fromRawEd25519Seed(key);
    this.user = this.owner.publicKey();
    this.stellar = new Home({ ...clientOptions(on.network, this.owner), contractId: home });
    [this.#on, this.#home] = [on, home];
  }

  /** Has one call to Stellar wait for the other, also in other tabs. Made at once, both would have the same number, and Stellar takes one. */
  protected inTurn<T>(call: () => Promise<T>) {
    const done = this.#sent.then(() => inTurn(`stellar-${this.user}`, call));
    this.#sent = done.catch(() => {});
    return done;
  }
  /** Once no call that was made before waits. */
  protected async idle() {
    for (let last; last !== this.#sent;) await (last = this.#sent);
  }

  /** What the hub keeps of the score while it is lent, by whichever session. */
  protected async record() {
    return (await openHub(this.#on.network, this.#on.hub).record({ app: this.#home, key: xdrOf(this.user) })).result;
  }

  /** Asks the session to give the score back. What was not banked is lost. */
  async ask() {
    await this.inTurn(async () => send(await this.stellar.request_undelegation({ user: this.user })));
  }

  /** Takes home the last score that reached Stellar, from a session that did not give it back in time. */
  async takeBack() {
    (await this.inTurn(async () => send(await this.stellar.rollback({ user: this.user })))).unwrap();
  }

  /** Whether the score is on loan, and which loan, was asked to come home, whether `takeBack` would work, and if not, in how many
   * seconds about. */
  async loan() {
    const record = await this.record();
    const from = record?.rollback_from;
    const ledgers = from ? from - (await openRpc(this.#on.network).getLatestLedger()).sequence : 0;
    return { away: !!record, delegation: record?.delegation, asked: !!from, late: !!from && ledgers <= 0, wait: Math.max(0, ledgers) * LEDGER_S };
  }
}
