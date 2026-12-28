// A witness: runs a session's blocks again up to one of them, and compares every commit and cash-out that
// reached Stellar by then with what its own engine says. It isn't on the hub, so it stops nothing.

import { setTimeout as sleep } from "node:timers/promises";
import { Address, type rpc, scValToNative, TransactionBuilder, type Transaction, type Operation } from "@stellar/stellar-sdk";
import { type openHub, openHub as hubOf, openRpc, type StellarNetwork, type Status } from "@flyby/sdk";
import { heardUpTo } from "./bridge.ts";
import { type Claim, MOST_BODY, said } from "./council.ts";
import { blocksIn, startMember } from "./member.ts";
import type { CashOut } from "./stellar.ts";

/** How far the session's clock and Stellar's may be apart. */
const APART_MS = 60_000;
/** Transactions held while our engine has not come to their blocks. */
const MOST_HELD = 1000;
const AT_ONCE = 4;
/** Nothing has moved for this long, so somebody's server does not answer. */
const STILL_MS = 300_000;
const SAY_MS = 60_000;
/** After a server refused, as it may be busy. */
const REST_MS = 10_000;

/** What is on Stellar is not what the blocks say. All other trouble is no verdict on the operator. */
export class Differs extends Error {}

type Stellar = Pick<rpc.Server, "getEvents" | "getHealth" | "getTransaction">;
type Hub = Pick<ReturnType<typeof openHub>, "spec" | "options" | "parseEvent">;
interface Landed {
  hash: string;
  at: number;
  claim: Claim;
}

const clock = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace(/\.\d+Z/, " UTC");
const number = (n: number) => n.toLocaleString("en");
const many = (n: number, what: string) => `${number(n)} ${what}${n === 1 ? "" : "s"}`;
const words = (e: unknown) => (e as { message?: string })?.message ?? String(e);

/** What a transaction committed, as its events do not say which state it was. */
export function commitIn(tx: Transaction, hub: string, operator: number): Claim {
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

/** Reads what reached the hub since the first block, and compares it. */
export class OnStellar {
  commits = 0;
  actions = 0;
  cashOuts = 0;
  last?: { hash: string; at: number };
  readonly #hub: Hub;
  readonly #operator: number;
  readonly #stellar: Stellar;
  readonly #from: number;
  readonly #known = new Set<string>();
  /** Those of a page that is not whole yet, so that asking again gets further. */
  readonly #got = new Map<string, Claim>();
  #held: Landed[] = [];
  #cursor?: string;
  /** Everything up to then has been read. */
  #read = 0;

  constructor(hub: Hub, operator: number, stellar: Stellar, from: number) {
    this.#hub = hub;
    this.#operator = operator;
    this.#stellar = stellar;
    this.#from = from;
  }

  /** Compares what landed until `time`, by when our engine has run every block. Gives up to when it could, as the server may be behind. */
  async compare(supports: (claim: Claim) => boolean, time: number) {
    while (this.#read < time && this.#held.length < MOST_HELD) {
      const [cursor, read] = [this.#cursor, this.#read];
      await this.#page();
      if (cursor === this.#cursor && read === this.#read) break;
    }
    const upTo = Math.min(time, this.#read);
    this.#held = this.#held.filter((landed) => landed.at > upTo || !this.#fits(landed, supports));
    const wrong = this.#held.find(({ at }) => at <= time - APART_MS);
    if (wrong) throw new Differs(`${tell(wrong)}, and no block made by then says so`);
    return upTo;
  }

  /** How many landed so close to `time` that their block may still come. */
  open(time: number) {
    return this.#held.filter(({ at }) => at <= time).length;
  }

  #fits(landed: Landed, supports: (claim: Claim) => boolean) {
    const { claim, hash, at } = landed;
    try {
      if (!supports(claim)) return false;
    } catch (e) {
      throw new Differs(`${tell(landed)}. ${words(e)}`);
    }
    if ("out" in claim) this.cashOuts++;
    else {
      this.commits += claim.bundle.commits.length;
      this.actions += claim.bundle.actions.length;
    }
    if (at >= (this.last?.at ?? 0)) this.last = { hash, at };
    return true;
  }

  async #page() {
    const contractId = this.#hub.options.contractId;
    const topics = ["Committed", "ActionRan", "CashedOut"].map((name) => this.#hub.spec.eventTopicFilter(name, { operator: this.#operator }));
    const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [contractId], topics }];
    const cursor = this.#cursor;
    const page = await this.#stellar.getEvents(cursor
      ? { filters, cursor, limit: 100 }
      : { filters, startLedger: (await this.#stellar.getHealth()).oldestLedger + 10, limit: 100 });
    const oldest = Number(page.oldestLedgerCloseTime) * 1000;
    if (!cursor && !(oldest < this.#from)) {
      throw new Error(`This Stellar server knows nothing from before ${clock(oldest)}, and the session began at ${clock(this.#from)}. Name one that does with --rpc`);
    }
    const found: Landed[] = [];
    const commits = new Map<string, number>();
    for (const { txHash: hash, ledgerClosedAt, topic, value } of page.events) {
      const at = Date.parse(ledgerClosedAt);
      const event = this.#hub.parseEvent(topic, value);
      // One from before the first block is of an engine that this operator ran earlier.
      if (at < this.#from || !event) continue;
      if (event.name === "CashedOut") found.push({ hash, at, claim: { out: event.data as CashOut } });
      else if (!this.#known.has(hash)) commits.set(hash, at);
    }
    const list = [...commits];
    for (let i = 0; i < list.length; i += AT_ONCE) {
      found.push(...await Promise.all(list.slice(i, i + AT_ONCE).map(async ([hash, at]) => ({ hash, at, claim: await this.#commit(hash) }))));
    }
    for (const [hash] of list) this.#known.add(hash);
    this.#got.clear();
    this.#held.push(...found);
    const newest = page.events.at(-1);
    if (heardUpTo(page.cursor) >= page.latestLedger) this.#read = Number(page.latestLedgerCloseTime) * 1000;
    // More of its ledger may follow.
    else if (newest) this.#read = Date.parse(newest.ledgerClosedAt) - 1;
    this.#cursor = page.cursor;
  }

  async #commit(hash: string) {
    const got = this.#got.get(hash) ?? await this.#ask(hash);
    this.#got.set(hash, got);
    return got;
  }

  async #ask(hash: string) {
    const answer = await this.#stellar.getTransaction(hash);
    if (answer.status !== "SUCCESS") throw new Error(`The Stellar server does not show transaction ${hash}`);
    const tx = TransactionBuilder.fromXdr(answer.envelopeXdr.toXdr("base64"), this.#hub.options.networkPassphrase);
    try {
      return commitIn("innerTransaction" in tx ? tx.innerTransaction : tx, this.#hub.options.contractId, this.#operator);
    } catch (e) {
      throw new Unreadable(`Transaction ${hash}: ${words(e)}`);
    }
  }
}

/** Asking again does not help. */
class Unreadable extends Error {}

function tell({ claim, hash, at }: Landed) {
  const what = "out" in claim
    ? `a cash-out to ${claim.out.to}, ${claim.out.total} in all`
    : [
      ...claim.bundle.commits.map((c) => `commit ${c.number} of record ${c.delegation}, with the state ${Buffer.from(c.state).toString("hex").slice(0, 200) || "(empty)"}`),
      ...claim.bundle.actions.map((a) => `action ${a.number}`),
    ].join(", ") + ` for ${claim.bundle.app}`;
  return `Transaction ${hash} took ${what} to Stellar at ${clock(at)}`;
}

export interface WitnessOptions {
  /** Ends in a slash. */
  session: string;
  dir: string;
  port: number;
  stellar: StellarNetwork;
  /** Ends once it has run this block. Without it, it goes on with each new one. */
  upTo?: number;
  say: (text: string) => void;
}

/** Ends when all of it was compared, or when told to. Throws `Differs`, or something else when it could not be checked. */
export async function witness({ session, dir, port, stellar, upTo, say }: WitnessOptions, stop: AbortSignal) {
  const get = async (path: string, most: number) => {
    const answer = await fetch(new URL(path, session), { signal: AbortSignal.any([stop, AbortSignal.timeout(20_000)]) });
    if (!answer.ok) throw new Error(`The session answers ${answer.status}`);
    return said(answer, most);
  };
  const { block, hub, operator } = await get("status", MOST_BODY) as Status & { block: number };
  if (upTo !== undefined && !(upTo >= 2 && upTo < block)) throw new Error(`The session is at block ${number(block)}, so name one from 2 to ${number(block - 1)}`);
  const [first] = blocksIn(await get("blocks?from=2", 40_000_000));
  if (first?.height !== 2) throw new Error("The session does not show its first blocks");
  const from = Number(BigInt(first.time) / 1_000_000n);
  say(`Running every block of ${session} again${upTo ? ` up to ${number(upTo)}` : ""}. It began at ${clock(from)} and is at ${number(block)}`);
  say(`Hub ${hub}, operator ${operator}, read from ${new URL(stellar.rpcUrl).host}`);

  let ended: Error | undefined;
  let trouble = "";
  const member = await startMember({
    session, dir, port, stellar, host: "127.0.0.1",
    report: (event) => {
      const { kind, what, why, isOtherCode } = event as { kind: string; what?: string; why?: string; isOtherCode?: boolean };
      if (kind === "retrying") say(`Still trying: ${trouble = [what, why].filter(Boolean).join(": ")}`);
      if (kind === "stuck") ended ??= new Error(why);
      if (kind === "disagrees") ended ??= isOtherCode ? new Error(`${why}. Take the version of Flyby that the session was opened with`) : new Differs(why);
    },
    onExit: (why) => void (ended ??= new Error(why)),
  });
  const onStellar = new OnStellar(hubOf(stellar, hub), operator, openRpc(stellar), from);
  const tellAll = (block: number, time: number) => {
    const { commits, actions, cashOuts, last } = onStellar;
    say(`All right up to block ${number(block)}, made at ${clock(time)}. ${many(commits, "commit")}, ${many(actions, "action")} and ${many(cashOuts, "cash-out")} on Stellar match${last ? `, the last ${last.hash}` : ""}`);
  };
  /** The last block up to which all was compared. */
  let right: { block: number; time: number } | undefined;
  /** What is to be compared next. It stays until Stellar's server has come to it. */
  let next: { block: number; time: number } | undefined;
  try {
    let [spoke, moved] = [Date.now(), Date.now()];
    let began: { block: number; at: number } | undefined;
    for (;;) {
      if (ended) throw ended;
      if (stop.aborted) {
        if (right) tellAll(right.block, right.time);
        if (upTo || !right) throw new Error("It was stopped before the end. The same command goes on from here");
        return;
      }
      if (member.session && (member.session.hub !== hub || member.session.operator !== operator)) throw new Error(`${dir} belongs to another session. Name an empty folder with --dir`);
      next ??= member.at;
      const behind = next && await onStellar.compare(member.supports, next.time).then((upTo) => upTo < next!.time, (e) => {
        if (e instanceof Differs || e instanceof Unreadable) throw e;
        trouble = words(e);
        return true;
      });
      if (next && !behind) {
        if (next.block !== right?.block) [moved, trouble] = [Date.now(), ""];
        right = next;
        next = undefined;
        if (upTo && right.block >= upTo) {
          tellAll(right.block, right.time);
          const open = onStellar.open(right.time);
          if (open) say(`${many(open, "transaction")} landed within a minute of that block, too close to tell. Name a later block to compare ${open === 1 ? "it" : "them"}`);
          return;
        }
      }
      const block = member.at?.block ?? 0;
      began ??= member.at && { block, at: Date.now() };
      const stillFor = Date.now() - moved;
      // It reads its own blocks back first, and says nothing until then.
      if (member.state !== "waiting" && stillFor > STILL_MS) {
        const why = `Nothing could be compared for ${Math.round(stillFor / 60_000)} minutes, at block ${number(block)}${trouble && `: ${trouble}`}`;
        if (upTo) throw new Error(why);
        if (Date.now() - spoke > SAY_MS) say(why);
      } else if (right && Date.now() - spoke > SAY_MS) {
        const rate = (block - began!.block) / (Date.now() - began!.at) * 1000;
        tellAll(right.block, right.time);
        say(`  ${rate.toFixed(0)} blocks a second${upTo && upTo > block && rate > 0 ? `, about ${number(Math.ceil((upTo - block) / rate / 60))} min to go` : ""}`);
      }
      if (Date.now() - spoke > SAY_MS) spoke = Date.now();
      await sleep(trouble ? REST_MS : 1000, undefined, { signal: stop }).catch(() => {});
    }
  } finally {
    await member.stop();
  }
}
