import { clientOptions, type ContractSigner, engineAddress, type Flyby, gas, NotTaken, oldestKept, readOptions, type StellarSigner, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/budget/index.js";
import { Address, type Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { sendAs } from "../../agree.ts";
import { broke } from "../../broke.ts";
import { ours } from "../../ours.ts";
import { unsure } from "../../send.ts";
import type { SignedIn } from "../../signin.ts";
import { fund as fundCalls } from "../../storage.ts";
import { Budgets, budget } from "./budget.ts";
import { LIFE_MS, look, Program, through } from "./program.ts";

const { fund, close } = Budgets.v0_1;
const { OverEvent } = budget.v0_1;
export const START = 100;
/** Before it asks once more whether the rest has arrived. */
const AGAIN_MS = 1000;
/** So often it asks for the end of a budget. The session may have dropped that. */
const TRIES = 60;
/** So many of an owner's budgets are asked for at once. */
const ABREAST = 5;

/** Whether an open budget still waits for its first money. Until that comes, its end is only that of the wait. */
export const isWaiting = ({ left, spent }: { left: bigint; spent: bigint }) => left + spent === 0n;
/** Of two budgets the one that was opened last. The other ends by itself. */
const later = (one: string, other: string) => (BigInt(JSON.parse(one).session) > BigInt(JSON.parse(other).session) ? one : other);

/** A budget's number among its owner's on Stellar, and on the session. */
export interface Place {
  id: bigint;
  session: bigint;
  /** What its program signs with, if that runs here. */
  key?: Uint8Array;
  /** Who signed its limits. None before there was a sign-in: then this browser's own key did. */
  owner?: string;
}

/** What the contract on the session writes to Stellar. */
export function paid(agent: Uint8Array, to: Uint8Array, spent: bigint) {
  const amount = Buffer.alloc(16);
  amount.writeBigUInt64BE(BigInt.asUintN(64, spent >> 64n));
  amount.writeBigUInt64BE(BigInt.asUintN(64, spent), 8);
  return spent ? Buffer.concat([agent, to, amount]) : Buffer.alloc(0);
}

const fresh = () => crypto.getRandomValues(new Uint8Array(32));

export class Owner extends Account {
  #contract: string;
  /** Of the next budget's program. Each has its own, or one that was stolen could spend this budget too. */
  #key = fresh();
  /** How many of an owner's budgets are known to be over, the oldest first. */
  #past = new Map<string, number>();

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

  /** The program of this browser that spends this budget. Another tab may have opened a later one, which has its own. */
  async program(id: bigint, isOn?: () => boolean) {
    const agent = (await through(() => this.look(id), isOn))?.agent;
    if (!agent) throw new Error("NotHere");
    for (const key of [this.place?.key, this.#waiting(agent)]) {
      const it = key && new Program(this.flyby, this.app, Uint8Array.from(key));
      if (it && toBase58(it.address) === toBase58(agent)) return it;
    }
    throw new Error("The budget's program isn't in this browser");
  }

  /** Has the next budget's program ready. It can take a while, so it goes before the press that `open` needs. */
  prepare() {
    return new Program(this.flyby, this.app, this.#key).ready();
  }

  /** Has whoever signed in sign the limits on Stellar, and waits until the session has them. What is left goes back to them.
   * It pays only `to`, takes `total` at most, and runs for `time` seconds from the first money. `agent` is the address of a program that runs elsewhere. */
  async open(who: SignedIn, { perMinute, time, total, to, agent }: { perMinute: bigint; time: number; total: bigint; to: ContractAddress; agent?: ContractAddress }) {
    const from = await who.signer();
    const key = this.#key;
    const home = this.#home(from);
    const { address } = agent ? { address: agent } : new Program(this.flyby, this.app, key);
    const terms = { owner: who.address, agent: address, to, per_minute: perMinute, time: BigInt(time), total, from: this.address };
    await this.flyby.hasRoom();
    const tx = await home.open(terms);
    this.#key = fresh();
    if (!agent) localStorage.setItem(this.#program(address), JSON.stringify([...key]));
    const id = (await sendAs(tx, from).catch((e) => {
      // Nothing has this key yet, and its program is ready.
      if (e instanceof NotTaken) this.#key = key;
      throw e;
    })).unwrap();
    const { session, operator } = await home.budget({ owner: who.address, id }).then(({ result }) => result.unwrap()).catch(unsure);
    ours(this.flyby, operator, "budget");
    this.#keep(who.address, { id, session, agent: address });
    await this.flyby.arrived(session).catch(unsure);
    return { id, session, key: agent ? undefined : key, owner: who.address };
  }

  /** Refuses a budget that Stellar gave to another session, which an older page may have kept here: money must not go into its number. */
  async check({ id, owner = this.stellar.publicKey() }: Place, home: Pick<Home, "budget"> = new Home({ ...readOptions(this.flyby.status.network), contractId: this.#contract })) {
    ours(this.flyby, (await home.budget({ owner, id })).result.unwrap().operator, "budget");
  }

  async fund(id: bigint, amount: bigint) {
    await this.call(fund.invocation(this.app, gas(), { id, amount }), fund);
  }

  /** As it stands on the session. */
  look(id: bigint) {
    return look(this.flyby, this.app, id);
  }

  /** Looks on Stellar for the last budget of whoever signed in that still runs, and keeps it as the last one here. Another
   * browser may have opened it, which has what its program signs with. Says whether one runs: the session may not have it yet. */
  async find(owner: string, home: Pick<Home, "budgets" | "budget"> = new Home({ ...readOptions(this.flyby.status.network), contractId: this.#contract })) {
    const before = localStorage.getItem(this.#saved);
    const all = Number((await home.budgets({ owner })).result), past = this.#past.get(owner) ?? 0;
    for (let count = all; count > past; count -= ABREAST) {
      const ids = Array.from({ length: Math.min(count - past, ABREAST) }, (_, i) => BigInt(count - 1 - i));
      const newest = await Promise.all(ids.map(async (id) => {
        const one = { id, ...(await home.budget({ owner, id })).result.unwrap() };
        const isHere = one.operator === this.flyby.status.operator, there = isHere ? await this.look(one.session) : undefined;
        // The session knows first that one is over.
        const runs = !one.over && isHere && !there?.over;
        return { ...one, runs, ends: there && Number(there.ends / 1_000_000n), agent: Uint8Array.from(one.agent) as ContractAddress };
      }));
      for (const { over, agent } of newest) if (over) localStorage.removeItem(this.#program(agent));
      const one = newest.find(({ runs }) => runs);
      if (!one) {
        // Those before it were opened before it ended.
        if (newest.some(({ ends }) => ends && ends + LIFE_MS < Date.now())) break;
        continue;
      }
      // Another tab may have opened one meanwhile.
      if (localStorage.getItem(this.#saved) === before) this.#keep(owner, one);
      return true;
    }
    this.#past.set(owner, all);
    return false;
  }

  /** Waits until Stellar has paid the owner what was left of one that ended in the block `over_in`, and says whether it saw that, or that
   * the session doesn't go back that far. */
  async returned(id: bigint, { over_in }: { over_in: bigint }) {
    const { client } = this.flyby;
    const filters = [OverEvent.filter({ addresses: [this.app], topics: { budget: id } })];
    let receipt: Awaited<ReturnType<typeof client.getTransactionReceipt>> = null;
    for (let i = 0; i < TRIES && !receipt; i++) {
      if (i) await new Promise((done) => setTimeout(done, AGAIN_MS));
      try {
        const { events: [over] } = await client.getEvents({ filters, limit: 1, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: over_in } } });
        // The session tells of an event a moment after what it did.
        if (over) receipt = await client.getTransactionReceipt({ transactionHash: over.transactionHash });
      } catch (e) {
        if (oldestKept(e) !== undefined) return "too old";
        console.warn("Could not see how it ended yet:", e);
      }
    }
    if (!receipt) return false;
    return this.flyby.paidOut(engineAddress(this.flyby.status.tokens[0]!.engine), receipt).then(() => true, (e) => {
      console.warn("Could not see the rest arrive:", e);
      return false;
    });
  }

  /** Whether Stellar refuses what the session says was spent, as it's more than the owner signed for. */
  broke({ id, session, owner = this.stellar.publicKey() }: Place) {
    const home = new Home({ ...readOptions(this.flyby.status.network), contractId: this.#contract });
    const key = xdr.ScVal.scvVec([new Address(owner).toScVal(), nativeToScVal(id, { type: "u64" })]).toXdr();
    return broke(async () => (await home.budget({ owner, id })).result.unwrap(), async () => {
      const { agent, to, spent } = (await this.look(session))!;
      return (await home.flyby_check({ key: Buffer.from(key), old: Buffer.alloc(0), new: paid(agent, to, spent) })).result.isOk();
    });
  }

  /** Sends back what is left, in case the timer did not. */
  async close(id: bigint) {
    // On a new device its owner has no session tokens yet. If the faucet has none either, the call says so.
    await fundCalls(this.flyby, this.address).catch(console.warn);
    await this.call(close.invocation(this.app, gas(), { id }), close);
  }

  /** Ends one early, the last one if none is named. The session then sends back what is left. */
  async end(who: SignedIn, { id, owner }: Place = this.place!) {
    const from = owner ? await who.signer() : this.stellar;
    (await sendAs(await this.#home(from).end({ owner: owner ?? this.stellar.publicKey(), id }), from)).unwrap();
  }

  /** Keeps the last budget. One that this browser gave a program to has its key, which is never without a place: another tab may
   * do the same at this moment. */
  #keep(owner: string, { id, session, agent }: { id: bigint; session: bigint; agent: ContractAddress }) {
    const waiting = this.#waiting(agent);
    // After that, as it's there by the time it no longer waits.
    const last = this.place, isSame = last?.owner === owner && last.session === session;
    if (last?.key && !isSame) localStorage.setItem(this.#program(new Program(this.flyby, this.app, last.key).address), JSON.stringify([...last.key]));
    const key = waiting ?? (isSame && last.key ? [...last.key] : undefined);
    localStorage.setItem(this.#saved, JSON.stringify({ id: String(id), session: String(session), key, owner }));
    localStorage.removeItem(this.#program(agent));
  }

  #waiting(agent: ContractAddress): number[] | null {
    return JSON.parse(localStorage.getItem(this.#program(agent)) ?? "null");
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
