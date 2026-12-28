import { clientOptions, type ContractSigner, engineAddress, type Flyby, gas, NotTaken, readOptions, type StellarSigner, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/budget/index.js";
import type { Keypair } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { sendAs } from "../../agree.ts";
import { unsure } from "../../send.ts";
import type { SignedIn } from "../../signin.ts";
import { Budgets, budget } from "./budget.ts";
import { look, Program } from "./program.ts";

const { fund, close } = Budgets.v0_1;
const { OverEvent } = budget.v0_1;
export const START = 100;
/** Before it asks once more whether the rest has arrived. */
const AGAIN_MS = 1000;
/** So many of an owner's newest budgets are looked through for one that runs. */
const NEWEST = 5;

/** Whether an open budget still waits for its first money. Until that comes, its end is only that of the wait. */
export const isWaiting = ({ left, spent }: { left: bigint; spent: bigint }) => left + spent === 0n;
/** Of two budgets the one that was opened last. The other ends by itself. */
const later = (one: string, other: string) => (BigInt(JSON.parse(one).session) > BigInt(JSON.parse(other).session) ? one : other);

/** A budget's number among its owner's on Stellar, and on the session. */
interface Place {
  id: bigint;
  session: bigint;
  /** What its program signs with, if that runs here. */
  key?: Uint8Array;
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
    return { id: BigInt(id), session: BigInt(session), key: key && Uint8Array.from(key), owner };
  }

  /** The program of this page that spends it. None if that runs elsewhere. */
  get program() {
    const key = this.place?.key;
    return key && new Program(this.flyby, this.app, key);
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
   * It pays only `to`, and runs for `time` seconds from the first money. `agent` is the address of a program that runs elsewhere. */
  async open(who: SignedIn, { perMinute, time, to, agent }: { perMinute: bigint; time: number; to: ContractAddress; agent?: ContractAddress }) {
    const from = await who.signer();
    const key = this.#key;
    const home = this.#home(from);
    const { address } = agent ? { address: agent } : new Program(this.flyby, this.app, key);
    const terms = { owner: who.address, agent: address, to, per_minute: perMinute, time: BigInt(time), from: this.address };
    await this.flyby.hasRoom();
    const tx = await home.open(terms);
    this.#key = fresh();
    if (!agent) localStorage.setItem(this.#program(address), JSON.stringify([...key]));
    const id = (await sendAs(tx, from).catch((e) => {
      // Nothing has this key yet, and its program is ready.
      if (e instanceof NotTaken) this.#key = key;
      throw e;
    })).unwrap();
    const { session } = (await home.budget({ owner: who.address, id }).catch(unsure)).result.unwrap();
    this.#keep(who.address, { id, session, agent: address });
    await this.flyby.arrived(session).catch(unsure);
    return session;
  }

  async fund(id: bigint, amount: bigint) {
    await this.call(fund.invocation(this.app, gas(), { id, amount }), fund);
  }

  /** As it stands on the session. */
  look(id: bigint) {
    return look(this.flyby, this.app, id);
  }

  /** Looks on Stellar for the last budget of whoever signed in that still runs, and keeps it as the last one here. Another
   * browser may have opened it, which has what its program signs with. `done` is one that the session has ended already. */
  async find(owner: string, done?: bigint, home: Pick<Home, "budgets" | "budget"> = new Home({ ...readOptions(this.flyby.status.network), contractId: this.#contract })) {
    const before = localStorage.getItem(this.#saved);
    const count = Number((await home.budgets({ owner })).result);
    const ids = Array.from({ length: Math.min(count, NEWEST) }, (_, i) => BigInt(count - 1 - i));
    const newest = await Promise.all(ids.map(async (id) => ({ id, ...(await home.budget({ owner, id })).result.unwrap() })));
    const one = newest.find(({ id, over, operator }) => !over && id !== done && operator === this.flyby.status.operator);
    // Another tab may have opened one meanwhile, and has kept its key with it.
    if (!one || localStorage.getItem(this.#saved) !== before || (this.place?.owner === owner && this.place.id === one.id)) return;
    this.#keep(owner, { ...one, agent: Uint8Array.from(one.agent) as ContractAddress });
  }

  /** Waits until Stellar has paid the owner what was left of one that ended in the block `over_in`, however often it has to ask. */
  async returned(id: bigint, { over_in }: { over_in: bigint }) {
    const { client } = this.flyby;
    const filters = [OverEvent.filter({ addresses: [this.app], topics: { budget: id } })];
    for (;; await new Promise((done) => setTimeout(done, AGAIN_MS))) {
      try {
        const { events: [over] } = await client.getEvents({ filters, limit: 1, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: over_in } } });
        // The session tells of an event a moment after what it did.
        if (!over) continue;
        const receipt = (await client.getTransactionReceipt({ transactionHash: over.transactionHash }))!;
        return await this.flyby.paidOut(engineAddress(this.flyby.status.tokens[0]!.engine), receipt);
      } catch (e) {
        console.warn("Could not see the rest arrive yet:", e);
      }
    }
  }

  /** Sends back what is left, in case the timer did not. */
  async close(id: bigint) {
    await this.call(close.invocation(this.app, gas(), { id }), close);
  }

  /** Ends the last one early. The session then sends back what is left. */
  async end(who: SignedIn) {
    const { id, owner } = this.place!;
    const from = owner ? await who.signer() : this.stellar;
    (await sendAs(await this.#home(from).end({ owner: owner ?? this.stellar.publicKey(), id }), from)).unwrap();
  }

  /** Keeps the last budget. One that this browser gave a program to has its key. */
  #keep(owner: string, { id, session, agent }: { id: bigint; session: bigint; agent: ContractAddress }) {
    const place = this.#program(agent), key: number[] | undefined = JSON.parse(localStorage.getItem(place) ?? "null") ?? undefined;
    localStorage.setItem(this.#saved, JSON.stringify({ id: String(id), session: String(session), key, owner }));
    localStorage.removeItem(place);
  }

  /** Where the key of a program waits until its budget is known, which a reload may come before. */
  #program(agent: ContractAddress) {
    return `budget-program-${toBase58(agent)}`;
  }

  get #saved() {
    return this.mine(`budget-open-${this.#contract}-${this.flyby.status.operator}`, later);
  }

  #home(from: Keypair | StellarSigner | ContractSigner) {
    return new Home({ ...clientOptions(this.flyby.status.network, "payer" in from ? from.payer : from), contractId: this.#contract });
  }
}
