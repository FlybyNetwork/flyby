import { clientOptions, type ContractSigner, engineAddress, type Flyby, gas, type StellarSigner, TOKEN } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/stream/index.js";
import type { Keypair } from "@stellar/stellar-sdk";
import { Account } from "../../account.ts";
import { sendAs } from "../../agree.ts";
import { unsure } from "../../send.ts";
import type { SignedIn } from "../../signin.ts";
import { fund as fundCalls } from "../../storage.ts";
import { type stream, Streams } from "./stream.ts";

const { stream: read, fund, collect, close } = Streams.v0_1;
export const START = 100;
/** The most seconds that a stream can run, as in stellar/src/lib.rs. */
export const LONGEST = 258_600;
/** Of two streams the one that was opened last. The other ends by itself. */
const later = (one: string, other: string) => (BigInt(JSON.parse(one).id) > BigInt(JSON.parse(other).id) ? one : other);

/** A stream's number on Stellar, and on the session. */
interface Place {
  id: bigint;
  session: bigint;
  /** Who signed its terms. None before there was a sign-in: then this browser's own key did. */
  payer?: string;
}

export class Payer extends Account {
  #contract: string;

  constructor(flyby: Flyby, contracts: { home: string; app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "stream", start: BigInt(START) * TOKEN, spends: [token] });
    this.#contract = contracts.home;
  }

  /** The last stream that this player opened in this browser on this session. */
  get place(): Place | undefined {
    const saved = localStorage.getItem(this.#saved);
    if (!saved) return undefined;
    const { id, session, payer } = JSON.parse(saved);
    return { id: BigInt(id), session: BigInt(session), payer };
  }

  /** Has what the calls on the session cost. It can take a while, so it goes before the press that `open` needs. */
  prepare() {
    return fundCalls(this.flyby, this.address);
  }

  /** Has whoever signed in sign the terms on Stellar, and waits until the session has them. What nobody earns goes back to
   * them. It runs for `time` seconds from the first money. */
  async open(who: SignedIn, to: string, perSecond: bigint, time: number) {
    const from = await who.signer();
    const home = this.#home(from);
    const terms = { payer: who.address, to, per_second: perSecond, time: BigInt(time), from: this.address };
    await this.flyby.hasRoom();
    const id = (await sendAs(await home.open(terms), from)).unwrap();
    const { session } = (await home.stream({ id }).catch(unsure)).result.unwrap();
    localStorage.setItem(this.#saved, JSON.stringify({ id: String(id), session: String(session), payer: who.address }));
    await this.flyby.arrived(session).catch(unsure);
    return session;
  }

  /** Adds enough to pay from `now`, in milliseconds, until the end. */
  async fund(id: bigint, now: number) {
    const terms = await this.look(id);
    if (!terms) throw new Error("The session does not have it");
    const amount = needed(terms, now);
    await this.call(fund.invocation(this.app, gas(), { id, amount }), fund);
  }

  /** As of the last call that changed it. */
  async look(id: bigint) {
    return (await read.view({ client: this.flyby.client, address: this.app, args: { id } })).value ?? undefined;
  }

  /** Sends what was earned to the worker on Stellar. The contract lets anyone ask, as it can go nowhere else. */
  async collect(id: bigint) {
    await this.call(collect.invocation(this.app, gas(), { id }), collect);
  }

  /** Pays everyone, in case the timer did not. */
  async close(id: bigint) {
    await this.call(close.invocation(this.app, gas(), { id }), close);
  }

  /** Ends the last one early. The session then pays what was earned and sends back the rest. */
  async end(who: SignedIn) {
    const { id, payer } = this.place!;
    const from = payer ? await who.signer() : this.stellar;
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
    return `stream-put-${this.#contract}-${this.flyby.status.operator}-${this.place?.session}`;
  }

  get #saved() {
    return this.mine(`stream-last-${this.#contract}-${this.flyby.status.operator}`, later);
  }

  #home(from: Keypair | StellarSigner | ContractSigner) {
    return new Home({ ...clientOptions(this.flyby.status.network, "payer" in from ? from.payer : from), contractId: this.#contract });
  }
}

/** What it takes to pay the signed rate from `now`, in milliseconds, until the end. The first money pays for all of the time, which starts with it. */
export function needed({ per_second, ends, time, left, owed, paid }: stream.v0_1.Stream, now: number) {
  if (left + owed + paid === 0n) return (per_second * time) / 1_000_000_000n;
  const seconds = Math.ceil((Number(ends / 1_000_000n) - now) / 1000);
  return per_second * BigInt(Math.max(1, seconds));
}

/** All that was earned by `now`, in milliseconds: the contract's own sum, counted on from its last call. */
export function earned({ left, owed, paid, per_second, since, ends }: stream.v0_1.Stream, now: number) {
  const until = BigInt(Math.floor(now * 1e6));
  const time = (until < ends ? until : ends) - since;
  const more = time > 0n ? (per_second * time) / 1_000_000_000n : 0n;
  return paid + owed + (more < left ? more : left);
}
