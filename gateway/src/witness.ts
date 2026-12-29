// A witness: runs a session's blocks again up to one of them, and compares every commit and cash-out that
// reached Stellar by then with what its own engine says. It isn't on the hub, so it stops nothing.

import timers from "node:timers/promises";
import { Address, type rpc, scValToNative, TransactionBuilder, type Transaction, type Operation } from "@stellar/stellar-sdk";
import { type openHub, openHub as hubOf, openRpc, type StellarNetwork, type Status } from "@flyby/sdk";
import { heardUpTo, remembered } from "./bridge.ts";
import { MOST_BODY, said, type Sent } from "./council.ts";
import { Contradiction, type Doubt, type Seen, startMember } from "./member.ts";
import type { CashOut } from "./stellar.ts";
import { clock, type Compared, describe, Differs, number, unsettled, words } from "./verdict.ts";
import { THRUPUT } from "./version.ts";
import { within } from "./within.ts";

/** How far the session's clock and Stellar's may be apart. */
const APART_MS = 60_000;
/** What no block says by then differs, even if a later one does: else a block could be made up for it afterwards. */
const LATE_MS = 300_000;
/** Reading begins a few ledgers after the oldest one a server has, as that one is soon forgotten. */
const SPARE = 10;
/** At least the time that those took. */
const SPARE_MS = SPARE * 10_000;
const AT_ONCE = 4;
/** With nothing new for this long, somebody's server does not answer. One that follows a session waits longer once it has begun. */
const STILL_MS = 300_000;
const STILL_LATER_MS = 3_600_000;
const SAY_MS = 60_000;
/** After a server refused, as it may be busy, and while it's a ledger behind. */
const REST_MS = 10_000;
const LEDGER_MS = 3000;

type Stellar = Pick<rpc.Server, "getEvents" | "getHealth" | "getTransaction">;
type Hub = Pick<ReturnType<typeof openHub>, "spec" | "options" | "parseEvent">;
interface Engine {
  seen: Pick<Seen, "saidIn" | "rest" | "mayBeBefore" | "from" | "fromTime">;
  timeOf(block: number): Promise<number | undefined>;
  /** The hash of all that contracts stored after a block, or `null` if ours can't be the session's. */
  stateOf(block: number): Promise<string | undefined | null>;
}
interface Landed {
  hash: string;
  at: number;
  /** Its place among all that landed. */
  order: number;
  /** With the results of players, the operator signs the hash of the state after a block. */
  claim: Sent | { signed: { block: number; state: string } };
  /** It was compared, and no block explained it. */
  isOpen?: boolean;
}

/** The time that passed while it ran: a computer that slept does not look like a server that is silent. */
function awake() {
  let [sum, was] = [0, Date.now()];
  return () => {
    const now = Date.now();
    sum += Math.min(now - was, SAY_MS);
    was = now;
    return sum;
  };
}

/** Stellar's server did not answer, or not with all of it. Asking again may help. */
class Busy extends Error {}

/** Another session answers at the address, so what is open or differs says nothing about the first. */
class Replaced extends Error {}

/** What a transaction committed, as its events do not say which state it was. */
export function commitIn(tx: Transaction, hub: string, operator: number): Sent {
  const func = (tx.operations[0] as Operation.InvokeHostFunction).func;
  if (func?.type === "hostFunctionTypeInvokeContract") {
    const { contractAddress, functionName, args } = func.invokeContract;
    const [by, ...rest] = args.map((arg) => scValToNative(arg));
    if (Address.fromScAddress(contractAddress).toString() === hub && by === operator && String(functionName) === "commit") {
      return { bundle: { app: rest[0], commits: rest[1], actions: rest[2] } };
    }
  }
  throw new Error("It reached the hub through another contract, which this check can't read");
}

/** Reads what reached the hub, and compares it. */
export class OnStellar {
  readonly #hub: Hub;
  readonly #operator: number;
  readonly #stellar: Stellar;
  /** What each call of `commit` holds and the hub has not said yet. Its events can be on two pages. */
  readonly #unsaid = new Map<string, Set<string>>();
  /** Those of a page that is not whole yet, so that asking again gets further. */
  readonly #got = new Map<string, Sent | string>();
  /** The commits of each delegation, as they landed. */
  readonly #commits = new Map<bigint, { order: number; number: bigint }[]>();
  readonly #matched: Landed[] = [];
  readonly #early: Landed[] = [];
  /** No block says them, and they can be from before the state that the engine began with. */
  readonly #before: Landed[] = [];
  /** Those that landed so long after it that nothing explains them. */
  readonly #slow: Landed[] = [];
  readonly #unlike: Landed[] = [];
  /** How many actions ran in each transaction. The hub leaves out one that had its turn before. */
  readonly #ran = new Map<string, number>();
  readonly #failed: { at: number; text: string }[] = [];
  #open: Landed[] = [];
  #count = 0;
  #hasSent = false;
  /** It was read from where the operator was registered, before which it can't have sent anything. */
  #isWhole = false;
  readonly #isRecent: boolean;
  #cursor?: string;
  /** Everything up to then has been read. */
  #read = 0;
  /** Everything there was has been read. */
  #isNewest = false;
  /** The first that this check can't read. What came before it is compared, and nothing after it. */
  #unread?: { order: number; at: number; why: string };
  /** The same once the comparing has come to it. */
  unread?: string;
  /** Goes up with everything that Stellar's server gave. */
  given = 0;

  /** Everything since then was read, if that is not since the operator was registered. */
  since?: number;

  /** If it `isRecent`, it reads whatever Stellar's server still has. */
  constructor(hub: Hub, operator: number, stellar: Stellar, isRecent = false) {
    this.#isRecent = isRecent;
    this.#hub = hub;
    this.#operator = operator;
    this.#stellar = stellar;
  }

  /** Reads on to where the operator was registered. So a wrong operator, hub or server shows before the engine starts. */
  async begin(stop: AbortSignal, say: (text: string) => void) {
    const now = awake();
    for (let [since, given] = [0, 0]; !(this.#isWhole || this.since) && !stop.aborted; ) {
      try {
        await this.#page();
      } catch (e) {
        if (!(e instanceof Busy)) throw e;
        if (this.given !== given) [since, given] = [now(), this.given];
        if (now() - since > STILL_MS) throw new Error(`The Stellar server showed nothing for ${STILL_MS / 60_000} minutes: ${e.message}`);
        say(`Still trying: ${e.message}`);
        await timers.setTimeout(REST_MS, undefined, { signal: stop }).catch(() => {});
      }
    }
  }

  /** Whether a later block can still explain something that landed by then. */
  isWaiting(time: number) {
    return this.#open.some(({ at }) => at <= time);
  }

  /** Whether no commit and no cash-out was found so far, compared or not. */
  get isEmpty() {
    return !this.#hasSent;
  }

  /** Reads one more page if it's needed, and compares what landed up to `limit`. The engine has run every block
   * up to `time`. */
  async step(engine: Engine, time: number, limit = time) {
    if (!this.#unread && (this.#read < time || limit > time)) await this.#page();
    await this.#compare(engine, time, limit);
  }

  /** Whether all that landed by then was read, and all there is if `isAll`. */
  isRead(time: number, isAll = false) {
    return !!this.#unread || (this.#read >= time && (!isAll || this.#isNewest));
  }

  /** What was compared and isn't settled, whether or not the reading came to an end. */
  get unsettled() {
    return { open: [...this.#slow, ...this.#open.filter((l) => l.isOpen)].map((l) => l.hash), early: this.#early.map((l) => l.hash) };
  }

  /** What came of all that landed by `time`. */
  upTo(time: number): Omit<Compared, "block" | "time" | "isUnheard"> {
    const by = <T extends { at: number }>(all: T[]) => all.filter(({ at }) => at <= time);
    const hashes = (all: Landed[]) => by(all).map(({ hash }) => hash);
    const matched = by(this.#matched);
    const bundles = matched.flatMap(({ claim, hash }) => ("bundle" in claim ? [{ ...claim.bundle, ran: this.#ran.get(hash) ?? 0 }] : []));
    const signed = matched.flatMap(({ claim, hash }) => ("signed" in claim ? [{ block: claim.signed.block, hash }] : []));
    const sum = (all: number[]) => all.reduce((a, b) => a + b, 0);
    return {
      commits: sum(bundles.map((b) => b.commits.length)),
      actions: sum(bundles.map((b) => b.ran)),
      cashOuts: matched.length - bundles.length - signed.length,
      ...(signed.length && { signed: signed.reduce((a, b) => (a.block < b.block ? a : b)) }),
      ...(this.#unlike.length && { unlike: by(this.#unlike).length }),
      ...(this.#before.length && { before: by(this.#before).length }),
      last: matched.reduce<Landed | undefined>((a, b) => (a && a.order > b.order ? a : b), undefined)?.hash,
      failed: by(this.#failed).map(({ text }) => text),
      open: hashes([...this.#slow, ...this.#open]),
      early: hashes(this.#early),
    };
  }

  /** It goes by the time of the block that said it, so it's the same however far the engine is by now. */
  async #compare({ seen, timeOf, stateOf }: Engine, time: number, limit: number) {
    const open: Landed[] = [];
    for (const landed of this.#open) {
      const { claim } = landed;
      if ("signed" in claim && landed.at <= limit && claim.signed.block < seen.from) {
        this.#before.push(landed);
        continue;
      }
      const block = landed.at > limit ? undefined : "signed" in claim ? await signedIn(landed, claim.signed, stateOf) : this.#saidIn(landed, claim, seen);
      if (block === null) {
        this.#unlike.push(landed);
        continue;
      }
      // An engine that began again may not have come to it yet.
      const made = block && await timeOf(block);
      const wait = (made ?? time) - landed.at;
      if (landed.at <= limit && wait > LATE_MS && !made && !("signed" in claim) && honest(landed, () => seen.mayBeBefore(claim))) {
        // One that landed long after is named, as an honest operator sends what it has at once.
        (landed.at > seen.fromTime + LATE_MS ? this.#slow : this.#before).push(landed);
        continue;
      }
      if (landed.at <= limit && wait > LATE_MS) {
        throw new Differs(`${tell(landed)}, and ${!made
          ? `no block made by ${LATE_MS / 60_000} minutes later says so`
          : `the first block that says so, ${number(block!)}, was made ${Math.floor(wait / 60_000)} minutes later, so it may have been made for it`}. If the session's clock is that far ahead of Stellar's, this looks the same`);
      }
      landed.isOpen = landed.at <= limit && !made;
      (!made ? open : wait > APART_MS ? this.#early : this.#matched).push(landed);
    }
    this.#open = open;
    if (!this.#unread || this.#unread.at > limit) return;
    this.unread = this.#unread.why;
    if (!open.length) throw new Error(this.unread);
  }

  #saidIn(landed: Landed, claim: Sent, seen: Engine["seen"]) {
    const { order } = landed;
    const block = honest(landed, () => seen.saidIn(claim));
    // As a member does before it signs: else the record could be taken back as it was before what the action pays for.
    const { app, actions } = "bundle" in claim && block !== undefined ? claim.bundle : { app: "", actions: [] };
    for (const { number: action } of actions) {
      const rest = seen.rest(app, action);
      if (!rest) throw new Differs(`${tell(landed)}. Action ${action} rests on no commit`);
      const isThere = this.#commits.get(rest.delegation)?.some((c) => c.order <= order && c.number >= rest.number);
      if (!isThere) throw new Differs(`${tell(landed)}. Action ${action} rests on commit ${rest.number} of record ${rest.delegation}, which was not on Stellar by then`);
    }
    return block;
  }

  async #page() {
    const contractId = this.#hub.options.contractId;
    const cursor = this.#cursor;
    const busy = (e: unknown) => {
      throw new Busy(words(e));
    };
    const topics = ["OperatorRegistered", "Committed", "ActionRan", "CashedOut", "ResultsPosted"].map((name) => this.#hub.spec.eventTopicFilter(name, { operator: this.#operator }));
    const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [contractId], topics }];
    const page = await (async () => this.#stellar.getEvents(cursor
      ? { filters, cursor, limit: 100 }
      : { filters, startLedger: (await this.#stellar.getHealth()).oldestLedger + SPARE, limit: 100 }))().catch(async (e) => {
      if (!cursor || !/within the ledger range/.test(words(e))) return busy(e);
      const { oldestLedger } = await this.#stellar.getHealth().catch(busy);
      // This server is only behind the one that was asked before.
      if (remembered({ cursor, ledger: 0 }, oldestLedger)) return;
      throw new Busy("The Stellar server has forgotten what comes next. It keeps events for about seven days, so this check may have been too slow for a session that old");
    });
    if (!page) return;
    const found: Omit<Landed, "claim">[] = [];
    const claims = new Map<number, Landed["claim"]>();
    /** All that the hub says of calls of `commit`. */
    const says: { hash: string; what: string; at: number; order: number; ran?: { number: bigint; ok: boolean } }[] = [];
    let unread: { order: number; at: number; why: string } | undefined;
    let order = this.#count;
    let isWhole = this.#isWhole || this.#isRecent;
    if (this.#isRecent && !Number(page.oldestLedgerCloseTime)) throw new Error("This Stellar server doesn't say how far back it goes. Name another one with --rpc");
    this.since ??= this.#isRecent ? Number(page.oldestLedgerCloseTime) * 1000 + SPARE_MS : undefined;
    const isNewest = heardUpTo(page.cursor) >= page.latestLedger;
    for (const { txHash: hash, ledgerClosedAt, topic, value } of page.events) {
      const at = Date.parse(ledgerClosedAt);
      const event = this.#hub.parseEvent(topic, value);
      isWhole ||= event?.name === "OperatorRegistered";
      if (!isWhole) break;
      if (event?.name === "OperatorRegistered") continue;
      if (event?.name === "CashedOut") claims.set(order, { out: event.data as CashOut });
      else if (event?.name === "ResultsPosted") {
        const { block, state } = event.data as { block: bigint; state?: Uint8Array };
        // Without one there is nothing to compare.
        if (!state) continue;
        claims.set(order, { signed: { block: Number(block), state: Buffer.from(state).toString("hex") } });
      } else {
        const isKnown = this.#unsaid.has(hash) || says.some((s) => s.hash === hash);
        if (event?.name === "Committed") says.push({ hash, at, order, what: commitName(event.data as Numbers) });
        else if (event?.name === "ActionRan") {
          const ran = event.data as { number: bigint; ok: boolean };
          says.push({ hash, at, order, what: actionName(ran), ran });
        } else {
          unread = { order, at, why: `The hub says ${event?.name ?? "something"} in ${hash}, which this check can't read` };
          break;
        }
        if (isKnown) continue;
      }
      found.push({ hash, at, order: order++ });
    }
    if (!isWhole && (isNewest || page.events.length)) {
      throw new Error(`This Stellar server doesn't go back to where operator ${this.#operator} was registered, so something could be missing. Name one that does with --rpc, or begin at the session's newest state with --recent`);
    }
    const list = found.filter((f) => !claims.has(f.order));
    for (let i = 0; i < list.length; i += AT_ONCE) {
      await Promise.all(list.slice(i, i + AT_ONCE).map(async ({ hash }) => {
        if (this.#got.has(hash)) return;
        this.#got.set(hash, await this.#ask(hash));
        this.given++;
      }));
    }
    // From here on nothing can fail and be tried again, so a page counts once.
    for (const { hash, order } of list) {
      const got = this.#got.get(hash)!;
      if (typeof got !== "string") claims.set(order, got);
      this.#unsaid.set(hash, new Set(typeof got !== "string" && "bundle" in got ? [...got.bundle.commits.map(commitName), ...got.bundle.actions.map(actionName)] : []));
    }
    for (const { hash, what, at, order, ran } of says) {
      if (!this.#unsaid.get(hash)!.delete(what)) {
        const got = this.#got.get(hash);
        unread = { order, at, why: typeof got === "string" ? got : `The hub says ${what} in transaction ${hash}, and the call there doesn't hold it, which this check can't read` };
        break;
      }
      if (ran) this.#ran.set(hash, (this.#ran.get(hash) ?? 0) + 1);
      if (ran && !ran.ok) this.#failed.push({ at, text: `${ran.number} in ${hash}` });
    }
    this.#got.clear();
    this.#unread = unread;
    this.#count = order;
    this.#isWhole = isWhole;
    for (const f of found) {
      if (unread && f.order >= unread.order) break;
      const claim = claims.get(f.order)!;
      this.#hasSent ||= !("signed" in claim);
      this.#open.push({ ...f, claim });
      for (const { delegation, number } of "bundle" in claim ? claim.bundle.commits : []) {
        this.#commits.set(delegation, [...(this.#commits.get(delegation) ?? []), { order: f.order, number }]);
      }
    }
    const newest = page.events.at(-1);
    const [was, read] = [this.#cursor, this.#read];
    this.#isNewest = isNewest;
    if (isNewest) this.#read = Number(page.latestLedgerCloseTime) * 1000;
    // More of its ledger may follow.
    else if (newest) this.#read = Date.parse(newest.ledgerClosedAt) - 1;
    this.#cursor = page.cursor;
    if (was !== this.#cursor || read !== this.#read) this.given++;
  }

  /** What a transaction committed, or why that can't be read. */
  async #ask(hash: string): Promise<Sent | string> {
    const answer = await this.#stellar.getTransaction(hash).catch((e: unknown) => {
      throw new Busy(words(e));
    });
    if (answer.status !== "SUCCESS") throw new Busy(`The Stellar server does not show transaction ${hash}`);
    const tx = TransactionBuilder.fromXdr(answer.envelopeXdr.toXdr("base64"), this.#hub.options.networkPassphrase);
    try {
      return commitIn("innerTransaction" in tx ? tx.innerTransaction : tx, this.#hub.options.contractId, this.#operator);
    } catch (e) {
      return `Transaction ${hash}: ${words(e)}`;
    }
  }
}

type Numbers = { delegation: bigint; number: bigint };
const commitName = (c: Numbers) => `commit ${c.number} of record ${c.delegation}`;
const actionName = (a: Pick<Numbers, "number">) => `action ${a.number}`;

async function signedIn(landed: Landed, { block, state }: { block: number; state: string }, stateOf: Engine["stateOf"]) {
  const ours = await stateOf(block);
  if (ours === null) return null;
  if (ours !== undefined && ours !== state) throw new Differs(`${tell(landed)}. Our engine has another one, with the hash ${ours}`);
  return ours === undefined ? undefined : block;
}

/** Asks our engine's memory about what landed. */
function honest<T>(landed: Landed, ask: () => T) {
  try {
    return ask();
  } catch (e) {
    if (e instanceof Contradiction) throw new Differs(`${tell(landed)}. ${e.message}`);
    throw e;
  }
}

function tell({ claim, hash, at }: Landed) {
  const what = "signed" in claim ? `the hash ${claim.signed.state} of the state after block ${number(claim.signed.block)}` : "out" in claim
    ? `a cash-out to ${claim.out.to}, ${claim.out.total} in all`
    : [
      ...claim.bundle.commits.map((c) => `${commitName(c)}, with the state ${Buffer.from(c.state).toString("hex").slice(0, 200) || "(empty)"}`),
      ...claim.bundle.actions.map(actionName),
    ].join(", ") + ` for ${claim.bundle.app}`;
  return `Transaction ${hash} took ${what} to Stellar at ${clock(at)}`;
}

export interface WitnessOptions {
  /** Ends in a slash. */
  session: string;
  dir: string;
  port: number;
  stellar: StellarNetwork;
  /** Ends once all up to this block is compared. Without it, it goes on with each new one. */
  upTo?: number;
  /** Begins at the newest state that the session gives, and takes all before it on trust. */
  recent?: boolean;
  say: (text: string) => void;
  /** Told how far it came, after each step. */
  onCompared: (compared: Compared) => void;
}

/** Ends when all of it was compared, and throws why it did not get there. `verdict` says what that means. */
export async function witness(options: WitnessOptions, stop: AbortSignal, start = startMember, onStellar?: OnStellar) {
  const { session, dir, port, stellar, upTo, recent, say } = options;
  const status = (until = stop, ms = 20_000) => within(until, ms, async (signal) => {
    const answer = await fetch(new URL("status", session), { signal });
    if (!answer.ok) throw new Error(`The session answers ${answer.status}`);
    return await said(answer, MOST_BODY) as Status;
  });
  const { block, hub, operator, engine, network } = await status();
  /** The newest block, if it's still the same session. */
  const look = async (...how: Parameters<typeof status>) => {
    const now = await status(...how);
    if (now.hub === hub && now.operator === operator && now.engine === engine) return now.block;
    throw new Replaced(`Another session answers at ${session} now, or this one's engine was changed: it has hub ${now.hub}, operator ${now.operator} and engine ${now.engine ?? "not named"}`);
  };
  /** Why the last look, which a stop doesn't end, doesn't show the same session. */
  const lastLook = async (tries: number): Promise<unknown> => {
    const why = await look(new AbortController().signal, 5000).then(() => undefined, (e: unknown) => e);
    if (!why || why instanceof Replaced || tries === 1) return why;
    await timers.setTimeout(LEDGER_MS);
    return lastLook(tries - 1);
  };
  if (network.passphrase !== stellar.passphrase) throw new Error(`The session is on the network "${network.passphrase}", and this check reads "${stellar.passphrase}". Name the right one with --network`);
  if (engine && engine !== THRUPUT) throw new Error(`The session runs engine ${engine}, and this is a witness with ${THRUPUT}. Take the version of Flyby that the session runs`);
  if (upTo !== undefined && !(Number.isInteger(upTo) && upTo >= 2 && upTo < block)) throw new Error(`The session is at block ${number(block)}, so name one from 2 to ${number(block - 1)}`);
  say(`Running every block of ${session} again${recent ? " from the newest state that it gives" : ""}${upTo ? ` up to ${number(upTo)}` : ""}. It is at ${number(block)}`);
  say(`Hub ${hub}, operator ${operator}, read from ${new URL(stellar.rpcUrl).host}`);
  const landed = onStellar ?? new OnStellar(hubOf(stellar, hub), operator, openRpc(stellar), recent);
  await landed.begin(stop, say);

  /** The session's newest block as it was at the last look, and at the one before. */
  let [tip, passed] = [block, block];
  let ended: Error | undefined;
  /** Why no block comes, and why Stellar's server shows nothing. */
  let [trouble, busy] = ["", ""];
  const member = await start({
    session, dir, port, stellar, host: "127.0.0.1", isWitness: true, recent, tip: () => tip,
    report: (event) => {
      const { kind, what, why, doubt, block, state } = event as { kind: string; what?: string; why?: string; doubt?: Doubt; block?: number; state?: string };
      if (kind === "begins") say(`It begins with the state of block ${number(block!)}, whose hash is ${state}. Everything before that is taken on trust`);
      if (kind === "retrying") say(`Still trying: ${trouble = [what, why].filter(Boolean).join(": ")}`);
      if (kind === "stuck") ended ??= new Error(why);
      if (kind === "unchecked") ended ??= new Error(why);
      if (kind === "refused") ended ??= new Differs(why!);
      if (kind === "disagrees") {
        ended ??= doubt === "garbled" ? new Error(`${why}. Try once more, with an empty folder and over another line`)
          : doubt === "code" ? new Error(`${why}. Take the version of Flyby that the session was opened with`)
          : doubt === "engine" && !engine ? new Error(`${why}. This is by engine ${THRUPUT}, and the session doesn't say which one it runs`)
          : new Differs(`${why}${doubt === "engine" ? `. This is by engine ${THRUPUT}, which the session ran when this check began. If it was updated before that, it looks the same` : ""}`);
      }
    },
    onExit: (why) => void (ended ??= new Error(why)),
  });
  let stopping: Promise<void> | undefined;
  const end = () => (stopping ??= member.stop());
  // At once, whatever is being waited for: the engine hears of a Ctrl-C too, and is neither broken then nor started again.
  const stopped = new Promise<void>((done) => {
    const now = () => {
      end().catch(() => {});
      done();
    };
    if (stop.aborted) now();
    stop.addEventListener("abort", now, { once: true });
  });

  let done: Compared | undefined;
  /** Gives whether all up to the block that was named is settled. */
  async function follow() {
    const time = awake();
    let [now, ranAt, readAt, spokeAt, lookedAt] = [0, 0, 0, 0, 0];
    let ran = 0;
    let began: { block: number; at: number } | undefined;
    /** What is compared next. It stays until Stellar's server has come to it. */
    let next: { block: number; time: number } | undefined;
    /** The block named with `upTo`. */
    let goal: { block: number; time: number } | undefined;
    let { given } = landed;
    /** Whether Stellar's server gave more since the last time. */
    const isMore = () => given !== (given = landed.given);
    for (;;) {
      if (stop.aborted) return false;
      if (ended) throw ended;
      now = time();
      if (member.session && (member.session.hub !== hub || member.session.operator !== operator)) throw new Error(`${dir} belongs to another session. Name an empty folder with --dir`);
      const { at } = member;
      if (member.isStarting || (at && at.block !== ran)) [ran, ranAt, trouble] = [at?.block ?? 0, now, ""];
      began ??= at && { block: at.block, at: now };
      const from = at && member.seen.from > 1 ? { block: member.seen.from, time: member.seen.fromTime } : undefined;
      if (from && upTo && upTo <= from.block) throw new Error(`It begins with the state of block ${number(from.block)}, so name one after that with --to`);
      if (from && landed.since && landed.since > from.time) throw new Error(`The Stellar server only goes back to ${clock(landed.since)}, and the state that the session gave is from ${clock(from.time)}. Name one that goes further back with --rpc, or try with an empty folder once the session has a newer state`);
      let rest = 1000;
      if (!at) readAt = now;
      else {
        next ??= at;
        if (upTo && next.block >= upTo) goal ??= { block: upTo, time: (await member.timeOf(upTo))! };
        // The session has no more to give, so whatever is on Stellar has to be in what we ran.
        const isThere = next.block >= passed - 1;
        const isStill = isThere && now - ranAt > APART_MS;
        const isAll = isStill || (!upTo && isThere);
        const last = goal ?? next;
        const limit = isAll ? Infinity : last.time;
        try {
          await landed.step(member, next.time, limit);
          if (stop.aborted) return false;
          if (ended) throw ended;
          rest = isMore() ? 0 : LEDGER_MS;
          if (!rest) readAt = now;
          if (landed.isRead(next.time, isAll)) {
            readAt = now;
            busy = "";
            const found = landed.upTo(limit);
            const isUnheard = landed.isEmpty && member.seen.hasSaid(last.block);
            done = { ...last, ...found, ...(from && { from }), isUnheard };
            options.onCompared(done);
            // What is open is settled within minutes, or no block comes any more. And what landed after a session's last block is not left out.
            if (goal && !member.waits && !landed.isWaiting(limit) && (isStill || next.time >= goal.time + APART_MS)) return true;
            next = undefined;
            rest = isAll ? LEDGER_MS : 1000;
          }
        } catch (e) {
          if (!(e instanceof Busy)) throw e;
          busy = e.message;
          if (isMore()) readAt = now;
          rest = REST_MS;
        }
      }
      now = time();
      const limit = done && !upTo ? STILL_LATER_MS : STILL_MS;
      const because = (why: string) => why && `: ${why}`;
      if (now - readAt > limit) throw new Error(`The Stellar server showed nothing more for ${limit / 60_000} minutes${because(busy)}`);
      if (now - ranAt > limit) throw new Error(`${ran ? `No block after ${number(ran)} could be run` : "Not one block could be run"} for ${limit / 60_000} minutes${because(member.waits ? "" : trouble)}`);
      if (now - spokeAt > SAY_MS) {
        spokeAt = now;
        const rate = began && (ran - began.block) / (now - began.at) * 1000;
        const left = upTo && rate && upTo > ran ? `, about ${number(Math.ceil((upTo - ran) / rate / 60))} min to go` : "";
        say(member.isStarting ? "The engine isn't ready yet. It is being installed, or reads back its own blocks" : `${done ? `It came to ${describe(done)}` : "Nothing is compared yet"}. ${rate ? `The engine is at block ${number(ran)}, ${rate.toFixed(0)} a second${left}` : ""}`);
      }
      if (now - lookedAt > SAY_MS) {
        lookedAt = now;
        void look().then((block) => ([passed, tip] = [tip, block]), (e) => void (e instanceof Replaced && (ended ??= e)));
      }
      if (rest) await timers.setTimeout(rest, undefined, { signal: stop }).catch(() => {});
    }
  }
  try {
    let isSettled = false;
    const failed = await Promise.race([follow(), stopped]).then((all) => void (isSettled = all === true), (e: unknown) => e)
      ?? (isSettled ? undefined : ended)
      ?? (!isSettled && upTo ? new Error(`It was stopped before block ${number(upTo)} was done. The same command goes on from here`) : undefined);
    const isDifferent = failed instanceof Differs;
    const doubt = await lastLook(isDifferent ? 3 : 1);
    const why = doubt instanceof Replaced ? doubt.message
      : isDifferent ? `The session didn't say whether it's still the same one (${words(doubt)})`
      : failed ? words(failed) : "";
    // Whatever it came upon and couldn't settle is named by each end, and none is all right with it. A verdict without a
    // difference names what `done` holds.
    const isProven = isDifferent && !doubt;
    const isUnnamed = (hash: string) => !(failed && words(failed).includes(hash)) && (isProven || !(done?.open.includes(hash) || done?.early.includes(hash)));
    const left = unsettled({ open: landed.unsettled.open.filter(isUnnamed), early: landed.unsettled.early.filter(isUnnamed) });
    if (isProven) throw left.length ? new Differs([failed.message, ...left].join(". ")) : failed;
    if (isSettled && !why) return;
    const found = isDifferent ? [`So this isn't proven, but it was found: ${failed.message}`]
      : [member.waits, landed.unread, stop.aborted && busy].filter((what) => what && !why.includes(what));
    if (why || found.length || left.length) throw new Error([why || "It was stopped while it waited", ...found, ...left].join(". "));
  } finally {
    await end();
  }
}
