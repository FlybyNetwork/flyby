import { clientOptions, type ContractSigner, engineAddress, type Flyby, gas, NotTaken, oldestKept, openHub, readOptions, type StellarSigner, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_port.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/budget/index.js";
import { Address, type contract, type Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { sendAs } from "../../agree.ts";
import { broke } from "../../broke.ts";
import { ours } from "../../ours.ts";
import { ended, unsure } from "../../send.ts";
import type { SignedIn } from "../../signin.ts";
import { fund as fundCalls } from "../../storage.ts";
import { Budgets, budget } from "./budget.ts";
import { LIFE_MS, look, partOf, Program, through } from "./program.ts";

const { fund, close } = Budgets.v0_1;
const { OverEvent } = budget.v0_1;
const { ReceiveEvent } = flyby_engine.v0_1;
export const START = 100;
/** Before it asks once more whether the rest has arrived. */
const AGAIN_MS = 1000;
/** So often it asks for the end of a budget. The session may have dropped that. */
const TRIES = 60;
/** So many of an owner's budgets are asked for at once. */
const ABREAST = 5;
/** So long a call that is ready waits for a second press. */
const WAITS_MS = 30_000;

/** Whether an open budget still waits for its first money. Until that comes, its end is only that of the wait. */
export const isWaiting = ({ left, spent }: { left: bigint; spent: bigint }) => left + spent === 0n;
/** Of two budgets the one that was opened last. The other ends by itself. */
const later = (one: string, other: string) => (BigInt(JSON.parse(one).session) > BigInt(JSON.parse(other).session) ? one : other);

/** A budget's number among its owner's on Stellar, and on the session. */
export interface Place {
  id: bigint;
  session: bigint;
  /** What those of its programs sign with that run here. */
  keys?: Uint8Array[];
  /** Who signed its limits. None before there was a sign-in: then this browser's own key did. */
  owner?: string;
}

/** What the contract on the session writes to Stellar: what each program paid, if anything, in the order of their keys. */
export function paid(programs: { agent: Uint8Array; to: Uint8Array; spent: bigint }[]) {
  const each = programs.filter(({ spent }) => spent).sort((one, other) => {
    const i = one.agent.findIndex((byte, n) => byte !== other.agent[n]);
    return i < 0 ? 0 : one.agent[i]! - other.agent[i]!;
  });
  return Uint8Array.from(each.flatMap(({ agent, to, spent }) => {
    const amount = new Uint8Array(16), numbers = new DataView(amount.buffer);
    numbers.setBigInt64(0, spent >> 64n);
    numbers.setBigUint64(8, BigInt.asUintN(64, spent));
    return [...agent, ...to, ...amount];
  }));
}

/** One of a budget's programs, as its owner signs it: whom it can pay, and how much at once, which refills over a minute. `agent` is
 * the address of one that runs elsewhere. */
export interface Named { perMinute: bigint; to: ContractAddress; agent?: ContractAddress }

const fresh = () => crypto.getRandomValues(new Uint8Array(32));

export class Owner extends Account {
  #contract: string;
  /** Of the next budget's programs. Each has its own, or one that was stolen could spend this budget too. */
  #keys: Uint8Array[] = [];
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
    const { id, session, keys, owner } = JSON.parse(saved) as { id: string; session: string; keys?: number[][]; owner?: string };
    return { id: BigInt(id), session: BigInt(session), keys: keys?.map((key) => Uint8Array.from(key)), owner };
  }

  /** The programs of this browser that spend this budget. Another tab may have opened a later one, which has its own. */
  async programs(id: bigint, isOn?: () => boolean) {
    const budget = await through(() => this.look(id), isOn);
    if (!budget) throw new Error("NotHere");
    const kept = this.#keysFor(budget.programs.map(({ agent }) => agent), this.place?.keys);
    if (!kept.length) throw new Error("The budget's program isn't in this browser");
    return kept.map((key) => new Program(this.flyby, this.app, key));
  }

  /** Has the next budget's programs ready, `count` that run here. It can take a while, so it goes before the press that `open` needs. */
  async prepare(count = 1) {
    await Promise.all(this.#next(count).map((key) => new Program(this.flyby, this.app, key).ready()));
  }
  #next(count: number) {
    while (this.#keys.length < count) this.#keys.push(fresh());
    return this.#keys.slice(0, count);
  }

  /** Has whoever signed in sign the limits on Stellar, and waits until the session has them. What is left goes back to them.
   * All its `programs` together get `total` at most, and it runs for `time` seconds from the first money. */
  async open(who: SignedIn, { programs: named, time, total }: { programs: Named[]; time: number; total: bigint }) {
    const from = await who.signer();
    const keys = this.#next(named.filter(({ agent }) => !agent).length);
    const home = this.#home(from);
    const here = keys.map((key) => ({ key, address: new Program(this.flyby, this.app, key).address }));
    let given = 0;
    const programs = named.map(({ agent, to, perMinute }) => ({ agent: agent ?? here[given++]!.address, to, per_minute: perMinute }));
    const terms = { owner: who.address, programs, time: BigInt(time), total, from: this.address };
    await this.flyby.hasRoom();
    const tx = await home.open(terms);
    this.#keys = this.#keys.slice(keys.length);
    for (const { key, address } of here) localStorage.setItem(this.#program(address), JSON.stringify([...key]));
    const id = (await sendAs(tx, from).catch((e) => {
      // Nothing has these keys yet, and their programs are ready.
      if (e instanceof NotTaken) this.#keys = keys;
      throw e;
    })).unwrap();
    const { session, operator } = await home.budget({ owner: who.address, id }).then(({ result }) => result.unwrap()).catch(unsure);
    ours(this.flyby, operator, "budget");
    this.#keep(who.address, { id, session, agents: programs.map(({ agent }) => agent) });
    await this.flyby.arrived(session).catch(unsure);
    return { id, session, keys, owner: who.address };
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
        return { ...one, runs, ends: there && Number(there.ends / 1_000_000n), agents: one.programs.map(({ agent }) => Uint8Array.from(agent) as ContractAddress) };
      }));
      for (const { over, agents } of newest) if (over) for (const agent of agents) localStorage.removeItem(this.#program(agent));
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
  broke({ id, session, owner = this.stellar.publicKey() }: Place, home: Pick<Home, "budget" | "flyby_check"> = new Home({ ...readOptions(this.flyby.status.network), contractId: this.#contract })) {
    const key = xdr.ScVal.scvVec([new Address(owner).toScVal(), nativeToScVal(id, { type: "u64" })]).toXdr();
    return broke(async () => (await home.budget({ owner, id })).result.unwrap(), async () => {
      const { programs } = (await this.look(session))!;
      return (await home.flyby_check({ key, old: new Uint8Array(), new: paid(programs) })).result.isOk();
    });
  }

  /** Sends back what is left, in case the timer did not. */
  async close(id: bigint) {
    // On a new device its owner has no session tokens yet. If the faucet has none either, the call says so.
    await fundCalls(this.flyby, this.address).catch(console.warn);
    await this.call(close.invocation(this.app, gas(), { id }), close);
  }

  /** What was too late for a passkey, ready for the next press. */
  #ready: { name: string; at: number; tx: unknown; from: Keypair | StellarSigner | ContractSigner } | undefined;
  /** Has an owner agree to a call. Until it's ready a browser may no longer ask for a passkey, as `isLate` says. Then it's kept, and
   * nothing is returned. */
  async #agree<T>(name: string, who: SignedIn, owner: string | undefined, call: (home: Home) => Promise<contract.AssembledTransaction<T>>, isLate: () => boolean, asks?: () => void) {
    const kept = this.#kept(name);
    // Whatever is sent now, another one that is ready would have the same number at Stellar.
    this.#ready = undefined;
    const from = kept?.from ?? (owner ? await who.signer(asks) : this.stellar);
    const tx = (kept?.tx as contract.AssembledTransaction<T> | undefined) ?? (await call(this.#home(from)));
    if ("payer" in from && isLate()) return void (this.#ready = { name, at: Date.now(), tx, from });
    return sendAs(tx, from);
  }
  #kept(name: string) {
    return this.#ready?.name === name && Date.now() - this.#ready.at < WAITS_MS ? this.#ready : undefined;
  }

  /** Ends one early, the last one if none is named. The session then sends back what is left. Says whether it was sent: if not, it takes
   * another press. */
  async end(who: SignedIn, { id, owner }: Place = this.place!, isLate = () => false, asks?: () => void) {
    const by = owner ?? this.stellar.publicKey();
    const sent = await this.#agree(`end ${by} ${id}`, who, owner, (home) => home.end({ owner: by, id }), isLate, asks);
    sent?.unwrap();
    return !!sent;
  }

  /** Has Stellar tell the session to stop one of a budget's programs for good, from any browser that its owner signs in with. Gives the
   * number of the record that tells it, for `stopped`. If one is still on its way, that is it, and nothing is signed.
   * Nothing if it takes another press, as for `end`. */
  async stop(who: SignedIn, { id, owner }: Place, agent: ContractAddress, isLate = () => false, asks?: () => void, hub: Pick<ReturnType<typeof openHub>, "record"> = openHub(this.flyby.status.network, this.flyby.status.hub)) {
    const by = owner ?? this.stellar.publicKey();
    const name = `stop ${by} ${id} ${toBase58(agent)}`;
    if (!this.#kept(name)) {
      const key = xdr.ScVal.scvVec([new Address(by).toScVal(), nativeToScVal(id, { type: "u64" }), xdr.ScVal.scvBytes(agent)]).toXdr();
      const { result: before } = await hub.record({ app: this.#contract, key });
      if (before) return { arrival: before.delegation, isNew: false };
    }
    const sent = await this.#agree(name, who, owner, (home) => home.stop({ owner: by, id, agent }), isLate, asks);
    return sent && { arrival: sent.unwrap(), isNew: true };
  }

  /** What the session did with a stop: a full one sends it back, and then the program goes on. Undefined if it did neither for a minute and a
   * half: it can still do both. */
  async stopped(session: bigint, agent: ContractAddress, arrival: bigint): Promise<"stopped" | "refused" | undefined> {
    const { client, status } = this.flyby, port = engineAddress(status.port);
    const filters = [ReceiveEvent.filter({ addresses: [port], topics: { arrival } })];
    const seen = await ended(async () => {
      const budget = await this.look(session);
      if (budget && (budget.over || !partOf(budget, agent)?.per_minute)) return { over: true, how: "stopped" as const };
      const { events: [event] } = await client.getEvents({ filters, limit: 1, start: { order: "descending", anchor: { kind: "atEnd" } } });
      const isBack = !!event && toBase58(ReceiveEvent.decode(event.event)!.fields.engine_app) === toBase58(port);
      return { over: isBack, how: "refused" as const };
    });
    return seen?.how;
  }

  /** Keeps the last budget. One that this browser gave programs to has their keys, which are never without a place: another tab may
   * do the same at this moment. */
  #keep(owner: string, { id, session, agents }: { id: bigint; session: bigint; agents: ContractAddress[] }) {
    // Those that wait first, and the last place after that, as they're there by the time they no longer wait.
    const waiting = this.#keysFor(agents);
    const last = this.place, isSame = last?.owner === owner && last.session === session;
    if (!isSame) for (const key of last?.keys ?? []) localStorage.setItem(this.#program(new Program(this.flyby, this.app, key).address), JSON.stringify([...key]));
    const keys = isSame ? this.#keysFor(agents, [...waiting, ...(last.keys ?? [])]) : waiting;
    localStorage.setItem(this.#saved, JSON.stringify({ id: String(id), session: String(session), keys: keys.length ? keys.map((key) => [...key]) : undefined, owner }));
    for (const agent of agents) localStorage.removeItem(this.#program(agent));
  }

  /** What those of these programs sign with that this browser has, in their order: among `known`, or waiting for their budget. */
  #keysFor(agents: ContractAddress[], known: Uint8Array[] = []) {
    const by = new Map(known.map((key) => [toBase58(new Program(this.flyby, this.app, key).address), key]));
    return agents.flatMap((agent) => {
      const waiting = localStorage.getItem(this.#program(agent));
      return by.get(toBase58(agent)) ?? (waiting ? Uint8Array.from(JSON.parse(waiting) as number[]) : []);
    }) as Uint8Array[];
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
