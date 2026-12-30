import { asOf, clientOptions, type ContractSigner, engineAddress, type Flyby, fromEngine, gas, openHub, readOptions, run, standIn, type StellarSigner, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/stream/index.js";
import { Address, type Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Account } from "../../account.ts";
import { sendAs } from "../../agree.ts";
import { broke } from "../../broke.ts";
import { ours } from "../../ours.ts";
import { unsure } from "../../send.ts";
import type { SignedIn } from "../../signin.ts";
import { fund as fundCalls } from "../../storage.ts";
import { stream, Streams } from "./stream.ts";

const { stream: read, fund, collect, pause, close } = Streams.v0_1;
const { CollectEvent, OverEvent } = stream.v0_1;
export const START = 100;
/** The least that one starts with, as the contract on the session says. */
export const LEAST = TOKEN / 10n;
/** The most seconds that a stream can run, as in stellar/src/lib.rs. */
export const LONGEST = 258_600;
/** So many are looked up at the same time. */
const ABREAST = 5;
/** Of two streams the one that was opened last. The other ends by itself. */
const later = (one: string, other: string) => (BigInt(JSON.parse(one).session) > BigInt(JSON.parse(other).session) ? one : other);

/** A stream's number among its payer's on Stellar, and on the session. */
interface Place {
  id: bigint;
  session: bigint;
  /** Who signed its terms. None before there was a sign-in: then this browser's own key did. */
  payer?: string;
}

export class Payer extends Account {
  #contract: string;
  /** What the last stream that needed more test money takes. With less than that a gift that was asked for is still on its way. */
  takes = TOKEN;

  constructor(flyby: Flyby, contracts: { home: string; app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "stream", start: BigInt(START) * TOKEN, spends: [token] });
    this.#contract = contracts.home;
  }

  protected get least() {
    return this.takes;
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
    // It is signed, also if this answer comes from a server of Stellar's that has yet to hear of it.
    const { session, operator } = await home.stream({ payer: who.address, id }).then(({ result }) => result.unwrap()).catch(unsure);
    ours(this.flyby, operator, "stream");
    localStorage.setItem(this.#saved, JSON.stringify({ id: String(id), session: String(session), payer: who.address }));
    await this.flyby.arrived(session).catch(unsure);
    return session;
  }

  /** Whether Stellar refuses what the session says was earned, as it's more than the payer signed for. */
  broke({ id, session, payer = this.stellar.publicKey() }: Place, home: Pick<Home, "stream" | "flyby_check"> = new Home({ ...readOptions(this.flyby.status.network), contractId: this.#contract })) {
    const key = xdr.ScVal.scvVec([new Address(payer).toScVal(), nativeToScVal(id, { type: "u64" })]).toXdr();
    return broke(async () => (await home.stream({ payer, id })).result.unwrap(), async () => {
      const { paid } = (await this.look(session))!;
      const earned = new Uint8Array(16), numbers = new DataView(earned.buffer);
      numbers.setBigInt64(0, paid >> 64n);
      numbers.setBigUint64(8, BigInt.asUintN(64, paid));
      return (await home.flyby_check({ key, old: new Uint8Array(), new: earned })).result.isOk();
    });
  }

  /** Adds enough to pay from `now`, in milliseconds, until the end. */
  async fund(id: bigint, now: number) {
    const terms = await this.look(id);
    if (!terms) throw new Error("The session does not have it");
    const amount = needed(terms, now);
    await this.call(fund.invocation(this.app, gas(), { id, amount }), fund);
  }

  /** As of the last call that changed it, or this player's own last call. */
  async look(id: bigint) {
    return (await asOf(this.since, () => read.view({ client: this.flyby.client, address: this.app, args: { id } }), this.flyby.turn)) ?? undefined;
  }

  /** Sends what was earned to the worker on Stellar. The contract lets anyone ask, as it can go nowhere else. */
  async collect(id: bigint) {
    await this.call(collect.invocation(this.app, gas(), { id }), collect);
  }

  /** Stops the pay at once, or has it go on. Only the browser that opened the stream may. It moves no money, so it waits for no
   * other call, as a cash-out can take a while. */
  async pause(id: bigint, paused: boolean) {
    const { receipt } = await run(this.wallet, pause.invocation(this.app, gas(), { id, paused }), pause);
    this.changed(receipt.blockHeight);
  }

  /** Waits until Stellar has paid the worker all that this stream has sent them by now. Tells first how much of it is still to come. Gives
   * all that was sent there by then, for any stream, or nothing if the session has let go of all of this one's payouts. */
  async landed(id: bigint, to: string, coming: (amount: bigint) => void, hub: Pick<ReturnType<typeof openHub>, "paid"> = openHub(this.flyby.status.network, this.flyby.status.hub)) {
    const { client, status: { operator, tokens } } = this.flyby;
    const token = engineAddress(tokens[0]!.engine);
    const only = { addresses: [this.app], topics: { stream: id } };
    const start = { order: "descending", anchor: { kind: "atEnd" } } as const;
    const filters = [CollectEvent.filter(only), OverEvent.filter(only)];
    const newest = () => client.getEvents({ filters, limit: 5, start });
    const { blockHeight } = await client.getChainTip();
    let sent = await newest();
    // Events can come after the block that the page has read.
    for (; sent.latestIndexedBlockHeight < blockHeight; sent = await newest()) await new Promise((done) => setTimeout(done, 100));
    let last: Payout | undefined;
    let [paid, left] = [0n, 0n];
    const isDone = async () => {
      for (const { transactionHash } of sent.events) {
        // The event can be there before its receipt.
        const { events } = await client.waitForTransactionReceipt(transactionHash);
        const payout = payoutIn(events, { app: this.app, token, id, to });
        if (!payout) continue;
        if (!last) {
          last = payout;
          paid = (await hub.paid({ operator, token: tokens[0]!.stellar, player: standIn(to), to })).result;
        }
        // Totals run over all streams to this worker, and Stellar pays them in that order.
        const missing = payout.total - paid;
        if (missing <= 0n) return true;
        left += missing < payout.amount ? missing : payout.amount;
      }
      return false;
    };
    // A page can be empty and not the last.
    while (!(await isDone()) && sent.nextCursor) sent = await client.getEvents({ filters, limit: 5, cursor: sent.nextCursor });
    if (!last && sent.oldestIndexedBlockHeight > 1n) return;
    if (!last) throw new Error("The session does not show what it sent");
    coming(left);
    await this.flyby.paidOut(token, { events: [last.event] }, to);
    return last.total;
  }

  /** Looks on Stellar for the last stream of whoever signed in that still runs, and keeps it as the last one here: another
   * browser may have opened it. Gives whether one is signed that the session has yet to hear of. */
  async find(payer: string, home: Pick<Home, "streams" | "stream"> = new Home({ ...readOptions(this.flyby.status.network), contractId: this.#contract })) {
    const before = localStorage.getItem(this.#saved);
    // Those that are over stay so, and there can be hundreds.
    const place = `stream-done-${this.#contract}-${this.flyby.status.operator}-${payer}`;
    const done = new Set<number>(JSON.parse(localStorage.getItem(place) ?? "[]"));
    const count = Number((await home.streams({ payer })).result);
    const ids = Array.from({ length: count }, (_, i) => count - 1 - i).filter((id) => !done.has(id));
    for (let i = 0; i < ids.length; i += ABREAST) {
      const newest = await Promise.all(ids.slice(i, i + ABREAST).map(async (number) => {
        const one = { id: BigInt(number), ...(await home.stream({ payer, id: BigInt(number) })).result.unwrap() };
        if (one.over || one.operator !== this.flyby.status.operator) return void done.add(number);
        // The session knows first that one is over, but only what Stellar has is final.
        const here = await this.look(one.session);
        return here?.over ? undefined : { ...one, isComing: !here };
      }));
      localStorage.setItem(place, JSON.stringify([...done]));
      const one = newest.find((one) => one);
      if (!one) continue;
      if (one.isComing) return true;
      // Another tab may have opened one meanwhile.
      if (localStorage.getItem(this.#saved) === before) localStorage.setItem(this.#saved, JSON.stringify({ id: String(one.id), session: String(one.session), payer }));
      return false;
    }
    return false;
  }

  /** Pays everyone, in case the timer did not. */
  async close(id: bigint) {
    // On a new device whoever opens the page has no session tokens yet. If the faucet has none either, the call says so.
    await this.prepare().catch(console.warn);
    await this.call(close.invocation(this.app, gas(), { id }), close);
  }

  /** Ends the last one early. The session then pays what was earned and sends back the rest. */
  async end(who: SignedIn, asks?: () => void) {
    const { id, payer } = this.place!;
    const from = payer ? await who.signer(asks) : this.stellar;
    (await sendAs(await this.#home(from).end({ payer: payer ?? this.stellar.publicKey(), id }), from)).unwrap();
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
export function earned({ left, owed, paid, per_second, since, paused, ends }: stream.v0_1.Stream, now: number) {
  if (paused) return paid + owed;
  const until = BigInt(Math.floor(now * 1e6));
  const time = (until < ends ? until : ends) - since;
  const more = time > 0n ? (per_second * time) / 1_000_000_000n : 0n;
  return paid + owed + (more < left ? more : left);
}

type Events = Awaited<ReturnType<Flyby["client"]["waitForTransactionReceipt"]>>["events"];
interface Payout {
  amount: bigint;
  /** All that contracts had sent this account by then, for any stream. */
  total: bigint;
  event: Events[number];
}

/** What a call sent the worker of one stream. It can pay out other streams too: each one's payouts come just before its own event. */
function payoutIn(events: Events, { app, token, id, to }: { app: ContractAddress; token: ContractAddress; id: bigint; to: string }): Payout | undefined {
  let sent: (Payout & { to: string })[] = [];
  for (const event of events) {
    const one = { events: [event] };
    for (const { topics, fields } of flyby_engine.v0_1.ExitEvent.allFromReceipt(one, { address: token })) {
      const to = fromEngine(fields.to);
      if (toBase58(topics.player) === toBase58(standIn(to))) sent.push({ amount: fields.amount, total: fields.total, event, to });
    }
    const [over] = OverEvent.allFromReceipt(one, { address: app });
    const [done = over] = CollectEvent.allFromReceipt(one, { address: app });
    if (!done) continue;
    if (done.topics.stream === id) {
      // What nobody earned goes back last, and the payer can be the worker too.
      if (over?.fields.returned) sent.pop();
      return sent.find((payout) => payout.to === to);
    }
    sent = [];
  }
  return undefined;
}
