import { clientOptions, type ContractSigner, engineAddress, type Flyby, gas, NotTaken, type StellarSigner, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/budget/index.js";
import type { Keypair } from "@stellar/stellar-sdk";
import { Account } from "../../account.ts";
import { sendAs } from "../../agree.ts";
import { unsure } from "../../send.ts";
import type { SignedIn } from "../../signin.ts";
import { Budgets } from "./budget.ts";
import { Program } from "./program.ts";

const { budget: read, fund, close } = Budgets.v0_1;
export const START = 100;

/** Whether an open budget still waits for its first money. Until that comes, its end is only that of the wait. */
export const isWaiting = ({ left, spent }: { left: bigint; spent: bigint }) => left + spent === 0n;
/** Of two budgets the one that was opened last. The other ends by itself. */
const later = (one: string, other: string) => (BigInt(JSON.parse(one).id) > BigInt(JSON.parse(other).id) ? one : other);

/** A budget's number on Stellar, and on the session. */
interface Place {
  id: bigint;
  session: bigint;
  /** What its program signs with. */
  key: Uint8Array;
  /** Who signed its limits. None before there was a sign-in: then this browser's own key did. */
  owner?: string;
}

const fresh = () => crypto.getRandomValues(new Uint8Array(32));

export class Owner extends Account {
  #contract: string;
  /** Of the next budget's program. Each has its own, or one that was stolen could spend this budget too. */
  #key = fresh();

  constructor(flyby: Flyby, contracts: { home: string; app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "budget", start: BigInt(START) * TOKEN, spends: [token] });
    this.#contract = contracts.home;
  }

  /** The last budget that this player opened in this browser on this session. */
  get place(): Place | undefined {
    const saved = localStorage.getItem(this.#saved);
    if (!saved) return undefined;
    const { id, session, key, owner } = JSON.parse(saved);
    return { id: BigInt(id), session: BigInt(session), key: Uint8Array.from(key), owner };
  }

  /** The program that spends it. */
  get program() {
    return new Program(this.flyby, this.app, this.place!.key);
  }

  /** The key of the shop that this player's program buys from, which earns only from them. */
  get shopKey() {
    const place = this.mine("budget-key-shop");
    const saved = localStorage.getItem(place);
    if (saved) return Uint8Array.from(JSON.parse(saved));
    const key = fresh();
    localStorage.setItem(place, JSON.stringify([...key]));
    return key;
  }

  /** Has the next budget's program ready. It can take a while, so it goes before the press that `open` needs. */
  prepare() {
    return new Program(this.flyby, this.app, this.#key).ready();
  }

  /** Has whoever signed in sign the limits on Stellar, and waits until the session has them. What is left goes back to them.
   * It runs for `time` seconds from the first money. */
  async open(who: SignedIn, perMinute: bigint, time: number) {
    const from = await who.signer();
    const key = this.#key;
    const home = this.#home(from);
    const terms = { owner: who.address, agent: new Program(this.flyby, this.app, key).address, per_minute: perMinute, time: BigInt(time), from: this.address };
    await this.flyby.hasRoom();
    const tx = await home.open(terms);
    this.#key = fresh();
    const id = (await sendAs(tx, from).catch((e) => {
      // Nothing has this key yet, and its program is ready.
      if (e instanceof NotTaken) this.#key = key;
      throw e;
    })).unwrap();
    const { session } = (await home.budget({ id }).catch(unsure)).result.unwrap();
    localStorage.setItem(this.#saved, JSON.stringify({ id: String(id), session: String(session), key: [...key], owner: who.address }));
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

  /** Ends the last one early. The session then sends back what is left. */
  async end(who: SignedIn) {
    const { id, owner } = this.place!;
    const from = owner ? await who.signer() : this.stellar;
    (await sendAs(await this.#home(from).end({ id }), from)).unwrap();
  }

  /** What went into the last one, seen while it ran: the session forgets that once it is over. */
  get put() {
    return BigInt(localStorage.getItem(this.#putAt) ?? 0);
  }
  set put(amount: bigint) {
    localStorage.setItem(this.#putAt, String(amount));
  }

  /** Another session, or the same after its contracts were replaced, uses the same numbers for its own. */
  get #putAt() {
    return `budget-put-${this.#contract}-${this.flyby.status.operator}-${this.place?.session}`;
  }

  get #saved() {
    return this.mine(`budget-open-${this.#contract}-${this.flyby.status.operator}`, later);
  }

  #home(from: Keypair | StellarSigner | ContractSigner) {
    return new Home({ ...clientOptions(this.flyby.status.network, "payer" in from ? from.payer : from), contractId: this.#contract });
  }
}
