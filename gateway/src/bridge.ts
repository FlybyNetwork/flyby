// Carries records and tokens between the hub on Stellar and one engine.
//
// Everything can be stopped and repeated at any point. The engine's port takes
// each arrival once and in order, and the hub takes each commit once and pays
// only what a total adds, so the chains themselves say what is still due.
//
// What the engine sent and Stellar has not taken yet waits in `Progress`, saved
// together with how far the engine was read. Each app has its own queue there.
// Cash-outs wait in `Payments`.
//
// What goes at once, what waits, and what follows a refusal, a lost answer or a restart: https://flyby.network/docs/project/#bridge

import type { rpc } from "@stellar/stellar-sdk";
import { type ContractAddress, type Invocation, toBase58 } from "@thruputchain/client";
import type { Clock } from "./clock.ts";
import { FlybyApp } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import type { ContractEvent } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { type Client, fromEngine, gas, refusal, run, toEngine, type Wallet } from "@flyby/sdk";
import type { Missed } from "./absence.ts";
import type { Payments } from "./payments.ts";
import { Posting } from "./posting.ts";
import { type OpenBooks, stateAfter } from "./results.ts";
import { sentIn, type Token, toStellar, withPayers } from "./sent.ts";
import { DAY_MS, isWithin, use } from "./share.ts";
import { AGAINST_RULES, type Bundle, type CashOut, type HubCalls, isThere, NOT_COUNTED, OVER_LIMIT, PAUSED, type Queued, Refused, refusedWith, wasTakenBack } from "./stellar.ts";
import { type EngineEvent, groups, readEvents } from "./tail.ts";
import { Turns } from "./turns.ts";
import { answered } from "./within.ts";

/** How long an app may take over a record, and how often it is asked. */
const RECEIVE_MS = 3000;
const RECEIVE_TRIES = 3;
/** How long an app may take to let go of a record. It gets twice as long with each try up to this, as one in use can be slow, and
 * most that take long never answer. */
const RELEASE_MOST_MS = 20_000;
/** Those who wait for a cash-out whose results go along with another's. */
const MOST_ALONG = 50;
/** How long a record handed over again waits for its app to let go of it from before. */
const LET_GO_MS = 10_000;
/** Most engine transactions of one app that go into one on Stellar. */
const MOST_AT_ONCE = 64;
/** Waiting commits without actions are joined, up to this many records or as many
 * as one of them has. */
const MOST_JOINED = 8;
/** With more bundles than this waiting, an app's older states are skipped. */
const MOST_WAITING = 200;
/** An app with this many waiting for their actions gets no more of them, only its state. */
const MOST_ACTING = 1000;
/** The same two limits by size: all that waits is written to disk each second. */
const MOST_BYTES = 1_000_000;
/** And for all apps together, who share it equally once there are too many for that. */
const MOST_BYTES_ALL = 16_000_000;
/** Apps with less than this waiting lose nothing and do not count in that. */
const FEW_BYTES = 16_000;
/** Calls to apps that are out at once, of one owner and of all. Anyone can bring an app that
 * does not answer, or hundreds of them. */
const EACH = 4;
const ASKING = 32;
/** How many of them for records that were asked for in vain. Those get longer, and must not take the places of others. */
const ASKING_AGAIN = 16;
const OFFERING = 64;
/** The most records of one contract on Stellar that wait for their apps, and what all contracts share once they are many. The share is worked
 * out as a record arrives, so all together can have more. Past it the next go straight back. */
const MOST_OFFERED = 1000;
const MOST_OFFERED_ALL = 10_000;
/** Commits that are on their way to Stellar at once, if there are accounts for as many. */
export const MOST_OUT = 8;
/** After this many refusals a bundle's actions go by themselves, behind its commits. */
const ACTION_TRIES = 3;
/** How often a commit is tried that breaks a rule of its app, over about 17 minutes: one about the time can pass later. */
const RULE_TRIES = 10;
/** How many cash-outs the hub is asked about at once, how long it may take to answer, and how long it rests after that. Commits and
 * payouts need the same server, so it rests longer after a question that failed, up to the last of these. */
const ASKED_AT_ONCE = 10;
const PAID_MS = 5000;
const REST_MS = 100;
const REST_FAILED_MS = [5000, 60_000] as const;
export const restAfter = (rest: number, hasFailed: boolean) => (hasFailed ? Math.min(Math.max(rest * 2, REST_FAILED_MS[0]), REST_FAILED_MS[1]) : REST_MS);
/** How long payouts rest once the hub said that they are paused, or that a token's limit for the day is reached. */
const CLOSED_MS = 60_000;
const LEDGERS_A_DAY = 17_280;
const LEDGER_MS = 5000;
/** How long an app that sends nothing is remembered, in ledgers. */
const AN_HOUR = 720;
/** Stellar's events on one page. */
const PAGE = 100;
/** Newer than any commit: for a record that is no longer ours. */
const GONE = 2n ** 64n;

export interface Offer {
  arrival: bigint;
  engineApp: Uint8Array;
  app: string;
  key: Uint8Array;
  state: Uint8Array;
  data: Uint8Array;
  /** The same record's delegation from before, which its app may still have. */
  before?: bigint;
}

/** How far each side has been read, and what was read but not done yet. */
export interface Progress {
  /** The first Stellar ledger to read; then, the last one an event came from. */
  ledger: number;
  cursor?: string;
  /** Next engine block to read. */
  block: bigint;
  /** One per engine transaction and app, oldest first. */
  bundles: Queued[];
  /** Records that arrived and are still to be offered to their apps. */
  offers: Offer[];
  /** Delegations Stellar wants back, with the record if it was taken back without us. */
  releases: (bigint | [delegation: bigint, record: string])[];
  /** Delegations their apps took back without us, until the engine lets go of them. */
  takenBack: bigint[];
  /** The last arrival Stellar told us of. */
  delegated: bigint;
  /** Until when what an app has cost counts against its share, as long as it does. */
  costs?: [app: string, until: number][];
  /** The share that `costs` goes by. */
  appFees?: bigint;
}

export type BridgeEvent =
  | { kind: "arrived"; arrival: bigint; refused?: string }
  | { kind: "credited"; arrival: bigint; player: string; token: string; amount: bigint }
  | { kind: "committed"; app: string; bundle: Bundle; hash: string }
  | { kind: "paid"; out: CashOut; hash: string }
  | { kind: "stuck"; what: string; why: string }
  | { kind: "retrying"; what: string; why: string }
  | { kind: "note"; why: string };

export interface BridgeOptions {
  /** Whether no cash-out may go out for now. */
  held?: () => boolean;
  /** Whether there is no room for more records. */
  isFull?: () => boolean;
  /** The most stroops that Stellar may take for one app's commits in a day. Past it they wait, but for records that go home. */
  appFees?: bigint;
  /** What came while the session was off, if Stellar's servers no longer have those events, and where to read on. */
  missed?: { events: Missed[]; ledger: number };
  stellar: rpc.Server;
  calls: HubCalls;
  client: Client;
  wallet: Wallet;
  port: ContractAddress;
  tokens: Token[];
  progress: Progress;
  payments: Payments;
  /** What players won and lost, which goes to a hub that takes results. */
  books?: OpenBooks;
  /** The operator was closed on the hub. Nothing is sent from here on. */
  onClosed?: () => void;
  /** The session's newest block when it started. */
  tip?: bigint;
  save: (progress: Progress) => void;
  report: (event: BridgeEvent) => void;
  clock: Clock;
  /** Told when Stellar's newest ledger closed, in seconds. */
  onLedger?: (closed: number) => void;
  /** Waits until all that was sent before the start has landed or no longer can. Returns the ledger of the last that did. */
  settled?: (signal: AbortSignal) => Promise<number>;
}

/** Waits longer after each failure in a row. */
class Patience {
  #failures = 0;
  #until = 0;
  #clock: Clock;
  #first: number;
  #most: number;
  constructor(clock: Clock, first: number, most: number) {
    this.#clock = clock;
    this.#first = first;
    this.#most = most;
  }
  get waiting() {
    return this.#clock.now() < this.#until;
  }
  failed() {
    this.#until = this.#clock.now() + Math.min(this.#first * 2 ** this.#failures++, this.#most);
  }
}

interface Queue {
  bundles: Queued[];
  /** The last commit of each record on Stellar, as far as we are sure of it. */
  landed: Map<bigint, bigint>;
  /** The last action that had its turn on Stellar, if we are sure of it. */
  ran?: bigint;
  /** The actions of its last try, if there was one since the start. */
  sent?: Set<bigint>;
  /** The ledger that its last commit landed in. */
  ledger: number;
  /** When its last commit landed, or when it last had none to send. */
  landedAt: number;
  /** How many bundles to try to send as one. */
  size: number;
  /** The bundle in front that was refused by itself, and how often in a row. */
  refused?: { id: string; times: number };
  patience: Patience;
  /** Records whose commit Stellar refused, by delegation. */
  held: Map<bigint, Hold>;
  /** The last try, counted over all queues. A new one goes behind those that wait, as anyone can bring any number of them. */
  tried: number;
  /** While a loop is at work on it: the contracts whose code may run. Only one loop is, so that its commits arrive in order. */
  acting?: Set<string>;
  /** Whether others had to wait for its last try, and whether that went before its turn, for a record on its way home. */
  isApart?: boolean;
  wasFirst?: boolean;
  /** Whether others were on their way with its last try. */
  beside: boolean;
  /** Whether it goes by itself until something lands, as Stellar failed it beside others. */
  alone: boolean;
}

interface Hold {
  patience: Patience;
  /** The commit that broke a rule of its app, and how often Stellar said so. */
  against?: { number: bigint; times: number };
}

interface Release {
  /** Of a record that was taken back without us. */
  record?: string;
  patience: Patience;
  /** How often its app was asked. */
  tries: number;
  /** How often it said yes. */
  agreed: number;
  asking: boolean;
  /** When the engine first said it does not hold the record. */
  missing?: number;
}

/** So often an app can say yes and keep the record, for about four minutes, before the log tells of it. */
const MOST_AGREED = 8;
const patience = (clock: Clock) => new Patience(clock, 1000, 60_000);
const longPatience = (clock: Clock) => new Patience(clock, 2000, 600_000);
const recordId = (app: string, key: Uint8Array) => `${app}/${Buffer.from(key).toString("hex")}`;

/** Whether Stellar still has every event that is to be read. It forgets them after about a week. */
export const remembered = ({ cursor, ledger }: Pick<Progress, "ledger" | "cursor">, oldestLedger: number) =>
  (cursor ? heardUpTo(cursor) + 1 : ledger) >= oldestLedger;

/** Whether Stellar has begun again since, as a test network does now and then. A server may be this many ledgers behind. */
export const beganAgain = ({ cursor, ledger }: Pick<Progress, "ledger" | "cursor">, latestLedger: number) =>
  (cursor ? heardUpTo(cursor) : ledger) > latestLedger + 100;

/** The last ledger whose events have all been read. */
export function heardUpTo(cursor: string | undefined) {
  const position = /^\d+/.exec(cursor ?? "")?.[0] ?? "0";
  return Number((BigInt(position) + 1n) >> 32n) - 1;
}

export function startBridge(options: BridgeOptions) {
  const bridge = new Bridge(options);
  const loops = [
    bridge.loop("Stellar to engine", 500, () => bridge.bringIn()),
    bridge.loop("requests from Stellar", 1000, () => bridge.readAhead()),
    bridge.loop("engine to Stellar", 100, () => bridge.collect()),
    bridge.loop("age of what waits", 1000, () => bridge.dateCashOuts()),
    ...Array.from({ length: MOST_OUT }, () => bridge.loop("commits", 100, () => bridge.sendCommits())),
    bridge.loop("cash-outs", 100, () => bridge.sendCashOuts()),
    bridge.loop("asking who was paid", 10_000, () => bridge.clearPaid()),
    bridge.loop("releases", 100, () => bridge.askReleases()),
    bridge.loop("counting results", 1000, () => bridge.countResults()),
    bridge.loop("sign of life", 1000, () => bridge.answerWhoAsked()),
    bridge.loop("saving", 1000, async () => bridge.saveChanges()),
  ];
  const stop = async () => {
    bridge.stop.abort();
    await Promise.all(loops);
    bridge.saveChanges(true);
  };
  return { stop, health: () => bridge.health(), late: (seconds: number) => bridge.late(seconds), closed: () => bridge.closedFor(), age: () => bridge.age(), shut: bridge.shut, clearPaid: () => bridge.clearPaid() };
}

class Bridge {
  readonly stop = new AbortController();
  private readonly o: BridgeOptions;
  private readonly posting?: Posting;
  private read: Pick<Progress, "ledger" | "cursor" | "block" | "delegated">;
  private readonly queues = new Map<string, Queue>();
  private readonly releases = new Map<bigint, Release>();
  private readonly takenBack: Set<bigint>;
  /** By app on the engine, so that one that does not answer holds up only itself. */
  private readonly offers = new Map<string, Offer[]>();
  private readonly offering = new Turns(EACH, OFFERING);
  private readonly returning = new Turns(EACH, OFFERING);
  /** The arrivals among them, how many each contract on Stellar has, and those that go straight back. */
  private readonly offered = new Set<bigint>();
  private readonly given = new Map<string, number>();
  private readonly extra = new Set<bigint>();
  private readonly asking = new Turns(EACH, ASKING);
  private readonly askingAgain = new Turns(EACH, ASKING_AGAIN);
  /** Records that the engine is asked about. */
  private looking = 0;
  private changed = false;
  private saveAfter = 0;
  private largest = false;
  /** Stellar has begun again without our hub. It stays so, though the new network gets as far as the old one was. */
  private isReset = false;
  private tries = 0;
  /** When it is next worth looking for something to send, as none of the loops need look again where one found nothing. */
  private lookAt = 0;
  /** Of the apps that need others to wait: since when others wait for one, when the next may go, and whether one with a record on its way home may. */
  private readonly apart: { since?: number; next: number; isHomeNext: boolean } = { next: 0, isHomeNext: true };
  private readonly costs: Map<string, number>;
  /** The tokens that the hub pays nobody for now, and until when it isn't asked again. */
  private readonly closed = new Map<string, { retry: number; opens: number; why: "paused" | "limit" }>();
  /** When the hub was last seen to pay nobody of a token. */
  readonly shut = new Map<string, number>();
  /** The tokens of which the hub pays only so much a day, and when it is asked again which. */
  private readonly limited = new Set<string>();
  private limitsAt = 0;
  /** Whether more of Stellar's events wait than were read last, and how far they were looked through for requests. */
  private isBehind = false;
  private ahead?: string;
  /** The last arrival that was taken in, and the records behind it that somebody wants back. */
  private arrived: bigint;
  private readonly early = new Set<bigint>();
  /** When Stellar's events were last taken in, and the engine's, and when a commit last landed or none was waiting. */
  private heardAt: number;
  private readAt: number;
  private landedAt: number;
  /** The newest blocks, once a second, whose cash-outs aren't yet in the sum of what waits, and when the newest one that is was made. */
  private uncounted: { height: bigint; at: number }[] = [];
  private countedAt?: number;
  private readonly clock: Clock;
  private readonly settled: Promise<number>;
  /** The ledger of the last transaction from before the start, of the last commit that landed, and by contract, that of the last whose code ran. */
  private since = 0;
  private landedIn = 0;
  private readonly actedIn = new Map<string, number>();

  constructor(options: BridgeOptions) {
    this.o = options;
    this.clock = options.clock;
    this.heardAt = this.readAt = this.landedAt = this.clock.now();
    this.settled = options.settled?.(this.stop.signal) ?? Promise.resolve(0);
    if (options.books && options.calls.results) {
      this.posting = new Posting(options.books, options.calls.results, () => this.read.block - 1n, (block) => stateAfter(options.client, block), undefined, this.clock.now);
    }
    const { bundles, offers, releases, takenBack, costs, appFees: before, ...read } = options.progress;
    const { appFees } = options;
    const [now, scale] = [this.clock.time(), before && appFees ? Number(before) / Number(appFees) : 1];
    // As if the share had been this one all along. Earlier versions went by the computer's clock: if that ran ahead, an app waits for no more than a day.
    this.costs = new Map(appFees ? costs?.map(([app, until]) => [app, Math.min(now + (until - now) * scale, now + 2 * DAY_MS)]) : undefined);
    for (const app of this.costs.keys()) this.tellOver(app);
    this.read = read;
    this.arrived = read.delegated;
    for (const b of bundles) this.queue(b.app).bundles.push(b);
    for (const offer of offers) this.expect(offer);
    for (const r of releases) {
      if (typeof r === "bigint") this.wantBack(r);
      else this.wantBack(...r);
    }
    this.takenBack = new Set(takenBack);
  }

  async loop(what: string, everyMs: number, step: () => Promise<void>) {
    const { signal } = this.stop;
    while (!signal.aborted) {
      let wait = everyMs;
      try {
        await step();
      } catch (e) {
        if (signal.aborted) return;
        this.o.report({ kind: "retrying", what, why: message(e) });
        wait = 1000;
      }
      await this.clock.sleep(wait, signal).catch(() => {});
    }
  }

  // Losing the last second does no harm: what was sent is found to be done, and
  // what was read is read again, since the position is saved with what it led to.
  private save() {
    this.o.save({
      ...this.read,
      bundles: [...this.queues.values()].flatMap((q) => q.bundles),
      offers: [...this.offers.values()].flat(),
      releases: [...this.releases].map(([d, { record }]) => (record ? [d, record] : d)),
      takenBack: [...this.takenBack],
      ...(this.costs.size && { costs: [...this.costs], appFees: this.o.appFees }),
    });
    this.changed = false;
  }

  /** With very much waiting a save takes long, so it is then made less often. */
  saveChanges(now = false) {
    if (!this.changed || (!now && this.clock.now() < this.saveAfter)) return;
    const begun = this.clock.now();
    this.save();
    this.saveAfter = this.clock.now() + 20 * (this.clock.now() - begun);
  }

  // Stellar to engine

  async bringIn() {
    const { stellar, calls, report } = this.o;
    const { hub, operator } = calls;
    if (this.isReset) return;
    const { missed } = this.o;
    if (missed) {
      for (const { name, data } of missed.events) if (name === "UndelegationRequested") this.wantOnceIn(data.delegation!);
      for (const event of missed.events) await this.take(event);
      this.read = { ...this.read, ledger: missed.ledger, cursor: undefined };
      this.o.missed = undefined;
      this.changed = true;
    }
    const topics = ["Delegated", "Deposited", "UndelegationRequested", "RolledBack"].map((name) =>
      hub.spec.eventTopicFilter(name, { operator }),
    );
    const filters: rpc.Api.EventFilter[] = [
      { type: "contract", contractIds: [hub.options.contractId], topics },
    ];
    const { cursor, ledger } = this.read;
    const page = await stellar.getEvents(
      cursor ? { filters, cursor, limit: PAGE } : { filters, startLedger: ledger, limit: PAGE },
    ).catch(async (e) => {
      // It refuses a place past its last ledger, and so does a server that is far behind.
      const { latestLedger } = await stellar.getHealth();
      if (!beganAgain(this.read, latestLedger)) throw e;
      for (let asked = 0; asked < 2; asked++) {
        if (asked) await this.clock.sleep(1000);
        if (await isThere(stellar, hub.options.contractId)) throw e;
      }
      report({ kind: "stuck", what: "the link to Stellar", why: `Stellar's network was reset: it is at ledger ${latestLedger}, this session was further, and its hub is gone with all in it` });
      this.isReset = true;
    });
    if (!page) return;
    this.o.onLedger?.(Number(page.latestLedgerCloseTime));
    const isFull = page.events.length === PAGE;
    this.isBehind ||= isFull;
    for (const { topic, value, ledger } of page.events) {
      const event = hub.parseEvent(topic, value);
      this.read.ledger = Math.max(this.read.ledger, ledger);
      // One that can't be taken in, as while there is no money for its storage, must not hide the requests behind it.
      if (event) await this.take(event).catch((e) => { this.isBehind = true; throw e; });
    }
    this.isBehind = isFull;
    this.heardAt = this.clock.now();
    if (page.cursor === cursor) return;
    this.read.cursor = page.cursor;
    this.changed = true;
  }

  /** Arrivals are taken in one after the other, and anyone can make many. Meanwhile this finds who wants a record back behind them. */
  async readAhead() {
    if (!this.isBehind || this.isReset) return void (this.ahead = undefined);
    const { stellar, calls: { hub, operator } } = this.o;
    const cursor = this.ahead ?? this.read.cursor;
    const topics = [hub.spec.eventTopicFilter("UndelegationRequested", { operator })];
    const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [hub.options.contractId], topics }];
    const page = await stellar.getEvents(cursor ? { filters, cursor, limit: PAGE } : { filters, startLedger: this.read.ledger, limit: PAGE });
    for (const { topic, value } of page.events) {
      const event = hub.parseEvent(topic, value);
      if (event?.name === "UndelegationRequested") this.wantOnceIn(event.data.delegation!);
    }
    this.ahead = page.cursor;
  }

  private wantOnceIn(delegation: bigint) {
    if (delegation <= this.arrived) this.wantBack(delegation);
    else this.early.add(delegation);
  }

  private async take(event: ContractEvent | Missed) {
    await this.takeIn(event);
    const { delegated } = this.read;
    if (delegated > this.arrived) this.arrived = delegated;
    if (this.early.delete(delegated)) this.wantBack(delegated);
  }

  private async takeIn({ name, data }: ContractEvent | Missed) {
    const { port, tokens, report } = this.o;
    if (name === "Gone") {
      const { arrival } = data;
      this.read.delegated = arrival;
      await this.arrive(arrival, () => this.must(FlybyPort.v0_1.defer.invocation(port, gas(), { arrival })));
    } else if (name === "Delegated") {
      const arrival = data.arrival!;
      this.read.delegated = arrival;
      await this.arrive(arrival, () =>
        this.must(FlybyPort.v0_1.defer.invocation(port, gas(), { arrival })),
      );
      // Also when it was taken before: we may have stopped before offering it.
      this.expect({
        arrival,
        engineApp: data.engine_app!,
        app: data.app!,
        key: data.key!,
        state: data.state!,
        data: data.data!,
        before: this.takenFrom(recordId(data.app!, data.key!)),
      });
    } else if (name === "Deposited") {
      const arrival = data.arrival!;
      const { token, player, amount } = data;
      this.read.delegated = arrival;
      const credit = FlybyPort.v0_1.credit.invocation(port, gas(), {
        arrival,
        stellar: toEngine(token),
        player: player! as ContractAddress,
        amount: amount!,
      });
      await this.arrive(arrival, async () => {
        if (!tokens.some((t) => t.stellar === token)) {
          // The operator allowed it on Stellar only. Its tokens stay in the hub, and all others go on.
          await this.must(FlybyPort.v0_1.defer.invocation(port, gas(), { arrival }));
          return report({ kind: "stuck", what: `deposit ${arrival}`, why: `the session does not have the token ${token}` });
        }
        await this.must(credit);
        report({ kind: "credited", arrival, player: toBase58(player!), token, amount: amount! });
      });
    } else if (name === "UndelegationRequested" || name === "RolledBack") {
      const taken = name === "RolledBack";
      this.wantBack(data.delegation!, taken ? recordId(data.app!, data.key!) : undefined);
      if (!taken) return;
      this.takenBack.add(data.delegation!);
      // One that is not tried again would never find out.
      const q = this.queues.get(data.app!);
      if (!q?.held.get(data.delegation!)?.against) return;
      q.landed.set(data.delegation!, GONE);
      this.settle(q);
    }
  }

  /** The last delegation of a record that was taken back and that the engine may still hold. */
  private takenFrom(record: string) {
    return [...this.releases].findLast(([, r]) => r.record === record)?.[0];
  }

  /** Runs `step` only when `arrival` is the next one due, and never skips one. */
  private async arrive(arrival: bigint, step: () => Promise<void>) {
    const { client, port } = this.o;
    const due = () => FlybyPort.v0_1.nextArrival.view({ client, address: port });
    let next = await due();
    // A view can be a block behind the arrival just taken.
    for (let i = 0; arrival > next.value && i < 100; i++) {
      await this.clock.sleep(10);
      next = await due();
    }
    if (arrival < next.value) return;
    if (arrival > next.value) throw new Error(`Arrival ${next.value} is missing`);
    await step();
  }

  private expect(offer: Offer) {
    const { arrival, app, engineApp } = offer;
    if (this.offered.has(arrival)) return;
    this.offered.add(arrival);
    const given = (this.given.get(app) ?? 0) + 1;
    this.given.set(app, given);
    // Arrivals come in one line, so none can be left on Stellar without all behind it.
    const isExtra = given > Math.max(EACH, Math.min(MOST_OFFERED, MOST_OFFERED_ALL / this.given.size));
    if (isExtra) this.extra.add(arrival);
    // Anyone may hand records to any app here, so each contract on Stellar has a line of its own.
    const line = `${isExtra ? arrival % BigInt(EACH) : toBase58(engineApp)} ${app}`;
    const waiting = this.offers.get(line);
    if (waiting) return void waiting.push(offer);
    this.offers.set(line, [offer]);
    void this.deliver(line);
  }

  /** Offers an app the records of one contract one by one until none are left. */
  private async deliver(line: string) {
    const { signal } = this.stop;
    const waiting = this.offers.get(line)!;
    /** Records that go back unasked, because the app did not answer for one before them. */
    let back = 0;
    while (waiting.length) {
      try {
        const next = waiting[0]!;
        const isExtra = this.extra.has(next.arrival);
        const why = isExtra ? "Too many records of its contract wait" : back > 0 ? "No answer in time" : "";
        const silent = await (isExtra ? this.returning : this.offering).run(next.app, () => this.offer(next, why));
        back = silent ? waiting.length : back;
        waiting.shift();
        this.offered.delete(next.arrival);
        const left = this.given.get(next.app)! - 1;
        if (left) this.given.set(next.app, left);
        else this.given.delete(next.app);
        back = Math.max(back - 1, 0);
        this.changed = true;
      } catch (e) {
        if (signal.aborted) return;
        const what = `record ${waiting[0]!.arrival}`;
        this.o.report({ kind: "retrying", what, why: message(e) });
        await this.clock.sleep(1000, signal).catch(() => {});
      }
      if (signal.aborted) return;
    }
    this.offers.delete(line);
  }

  /** Hands a record to its app, or sends it back, at once if there is a reason to. Returns whether the app gave no answer. */
  private async offer({ arrival, engineApp, app, key, state, data, before }: Offer, back: string) {
    const { client, wallet, port, report } = this.o;
    if (before) await this.letGo(before);
    const { receive, refuse } = FlybyPort.v0_1;
    const args = { arrival, app: toEngine(app), key, state };
    const to = engineApp as ContractAddress;
    const call = receive.invocation(port, gas(), { ...args, engineApp: to, data });
    let refused = back || (this.o.isFull?.() ? "The session is full" : "");
    for (let i = 0; !refused && i < RECEIVE_TRIES; i++) {
      try {
        await run(wallet, call, undefined, RECEIVE_MS);
        report({ kind: "arrived", arrival });
        return false;
      } catch (e) {
        if (refusal(e)) refused = message(e);
        // Fails if it is the engine that does not answer.
        else await client.getChainTip();
      }
    }
    try {
      await run(wallet, refuse.invocation(port, gas(), args), refuse);
      report({ kind: "arrived", arrival, refused: refused || "No answer in time" });
    } catch (e) {
      // The port has it already: an offer landed after all.
      if (message(e) !== "WrongArrival") throw e;
      // Or, of one that wasn't offered this time, the refusal did. The port then has no record of it.
      const isBack = back && !(await FlybyPort.v0_1.delegation.view({ client, address: port, args: { delegation: arrival } })).value;
      if (!isBack) this.extra.delete(arrival);
      report({ kind: "arrived", arrival, ...(isBack && { refused: back }) });
      return false;
    }
    return !refused;
  }

  /** An app with room for one record would refuse it while it has the old one. */
  private async letGo(delegation: bigint) {
    const { client, port } = this.o;
    const held = () => FlybyPort.v0_1.delegation.view({ client, address: port, args: { delegation } });
    for (const end = this.clock.now() + LET_GO_MS; this.clock.now() < end && (await held()).value; ) {
      await this.clock.sleep(100, this.stop.signal);
    }
  }

  private async must(invocation: Invocation) {
    await run(this.o.wallet, invocation);
  }

  private wantBack(delegation: bigint, record?: string) {
    const known = this.releases.get(delegation);
    if (known) known.record ??= record;
    else this.releases.set(delegation, { record, patience: longPatience(this.clock), tries: 0, agreed: 0, asking: false });
  }

  async askReleases() {
    for (const [delegation, r] of this.releases) {
      // The apps of those that are offered do not have them yet.
      if (r.asking || r.patience.waiting || this.offered.has(delegation)) continue;
      if (this.looking >= ASKING) return;
      r.asking = true;
      // Side by side: a busy record can keep its release waiting for seconds.
      void this.askRelease(delegation, r)
        .catch((e) => {
          r.patience.failed();
          this.o.report({ kind: "stuck", what: `release of ${delegation}`, why: message(e) });
        })
        .finally(() => (r.asking = false));
    }
  }

  private async askRelease(delegation: bigint, r: Release) {
    const { client, port, wallet } = this.o;
    const args = { delegation };
    this.looking++;
    const { value } = await FlybyPort.v0_1.delegation.view({ client, address: port, args }).finally(() => this.looking--);
    // It may have come in since.
    if (this.offered.has(delegation)) return;
    if (value) {
      r.missing = undefined;
      const { engine_app, app } = value;
      const release = FlybyApp.v0_1.flybyRelease.invocation(engine_app, gas(), args);
      // Its contract on Stellar can name any number of apps here.
      const owner = fromEngine(app);
      const ask = () => this.asking.run(owner, () => run(wallet, release, undefined, Math.min(RECEIVE_MS * 2 ** r.tries++, RELEASE_MOST_MS)));
      // Those asked least go first, as apps that never answer have been asked often.
      await (r.tries ? this.askingAgain.run(owner, ask, undefined, r.tries) : ask());
      // Asked again later if the app said yes but kept it.
      r.patience.failed();
      if (++r.agreed === MOST_AGREED) this.o.report({ kind: "stuck", what: `release of ${delegation}`, why: `${toBase58(engine_app)} says yes each time that it's asked, and keeps the record` });
      return;
    }
    // A view can be behind an arrival, so once is not enough.
    r.missing ??= this.clock.now();
    if (this.clock.now() - r.missing < 2000) return;
    // We may have stopped before the engine took in the last one, and its request can be far behind it.
    if (this.isBehind && delegation === this.read.delegated) this.early.add(delegation);
    this.releases.delete(delegation);
    this.changed = true;
  }

  // Engine to Stellar

  private queue(app: string) {
    let q = this.queues.get(app);
    if (!q) {
      q = { bundles: [], landed: new Map(), ledger: 0, landedAt: this.clock.now(), size: 16, patience: patience(this.clock), held: new Map(), tried: this.tries, beside: false, alone: false };
      this.queues.set(app, q);
    }
    return q;
  }

  /** Reads what the engine sent and puts it in the queues. */
  async collect() {
    const { client, port, tokens, report } = this.o;
    const from = this.read.block;
    const read = await readEvents(client, toStellar(port, tokens), from);
    // Before more comes in, and not where commits are sent, as that never pauses while enough apps are busy.
    const idle = [...this.queues].filter(([app, q]) => !this.open(app, q).some((b) => !isHeld(q, b)));
    if (idle.length === this.queues.size) this.landedAt = this.clock.now();
    for (const [app, q] of idle) {
      q.landedAt = this.clock.now();
      if (!q.bundles.length && !q.acting && q.ledger + AN_HOUR < this.landedIn) this.queues.delete(app);
    }
    // Going on would skip what its next blocks send, cash-outs included.
    if (read.tip < from - 1n) throw new Error(`The engine is at block ${read.tip}, but was read up to ${from - 1n}: its chain is an older copy`);
    // A kill can undo the newest block after its events were out, but none with one after it.
    const upTo = read.upTo < read.tip ? read.upTo : read.tip - 1n;
    const events = read.events.filter((e) => e.blockHeight <= upTo);
    if (upTo < from) return void (this.readAt = this.clock.now());
    const { bundles, exits } = sentIn(events, tokens);
    if (bundles.length) this.lookAt = 0;
    // First, since it may fail, and then all of these are read again.
    this.o.payments.owe(await withPayers(client, tokens, exits, from, upTo));
    const waiting = new Map([...this.queues].map(([app, q]) => [app, weight(q.bundles)]));
    for (const b of bundles) waiting.set(b.app, (waiting.get(b.app) ?? 0) + weight([b]));
    const busy = [...waiting.values()].filter((bytes) => bytes > FEW_BYTES).length;
    const share = Math.max(FEW_BYTES, Math.min(MOST_BYTES, MOST_BYTES_ALL / Math.max(1, busy)));
    for (const bundle of bundles) {
      const { app, commits } = bundle;
      for (const c of commits) if (c.release && this.extra.delete(c.delegation)) c.isExtra = true;
      // An action waits for the commit of its record that was made with it, so it needs one.
      const actions = bundle.actions.filter((a) => commits.some((c) => c.delegation === a.delegation));
      if (actions.length < bundle.actions.length) report({ kind: "stuck", what: `actions of ${app}`, why: "sent without a commit of their record" });
      bundle.actions = actions;
      if (!commits.length) continue;
      const queue = this.queue(app);
      const { bundles: q } = queue;
      const acting = actions.length ? q.filter((b) => b.actions.length) : [];
      if (acting.length >= MOST_ACTING || weight(acting) >= share) {
        report({ kind: "stuck", what: `actions of ${app}`, why: "too many are waiting" });
        bundle.actions = [];
      }
      const last = isHeld(queue, bundle) ? undefined : q.findLast((b) => !isHeld(queue, b));
      const joined = last && merge([last, bundle]);
      const most = Math.max(MOST_JOINED, last?.commits.length ?? 0, commits.length);
      if (joined && isExtra(last) === isExtra(bundle) && !joined.actions.length && joined.commits.length <= most) {
        q[q.indexOf(last)] = joined;
      } else {
        q.push(bundle);
        this.setAside(queue);
      }
    }
    for (const app of new Set([...bundles.values()].map((b) => b.app))) {
      const q = this.queues.get(app);
      if (q && (q.bundles.length > MOST_WAITING || weight(q.bundles) > share)) {
        q.bundles = newestStates(q.bundles);
      }
    }
    this.read.block = upTo + 1n;
    this.readAt = this.clock.now();
    this.changed = true;
  }

  async dateCashOuts() {
    // Not by the time in the blocks, which stands still after the computer's clock was set back.
    const at = this.clock.now();
    const { blockHeight: height } = await this.o.client.getChainTip();
    if (height > (this.uncounted.at(-1)?.height ?? -1n)) this.uncounted.push({ height, at });
    this.countedAt = this.uncounted.findLast((seen) => seen.height < this.read.block)?.at ?? this.countedAt;
    this.uncounted = this.uncounted.filter((seen) => seen.height >= this.read.block);
  }

  /** How many seconds ago that block was made, whatever holds up the later ones. */
  age() {
    return this.countedAt === undefined ? undefined : Math.ceil((this.clock.now() - this.countedAt) / 1000);
  }

  /** The app whose last try is longest ago, and the contracts whose code it may run. Every other time it is one that lets a record go
   * home, if any did not have such a turn last, as its contract can take the record back after an hour.
   *
   * Some need others to wait: those that go alone, and those that act on another one's contract. They share a quarter of the time,
   * however many they are: after each, the next waits three times as long as that one kept others waiting. With a record on its way
   * home they go as soon as any other had a turn since the last of these, as they'd wait too long in that quarter. */
  private nextToSend() {
    const { calls: { atOnce } } = this.o;
    const out = [...this.queues.values()].filter((q) => q.acting);
    if (out.length >= atOnce() || out.some((q) => q.alone) || this.clock.now() < this.lookAt) return;
    // Two at once may each change what the other's action was tried on, and Stellar then fails one.
    const taken = new Set(out.flatMap((q) => [...q.acting!]));
    const now = this.clock.now();
    const waiting = [...this.queues].flatMap(([app, q]) => {
      const front = q.acting || q.patience.waiting ? [] : this.front(app, q);
      if (!front.length) return [];
      const acting = new Set(front.flatMap(actedOn));
      const isApart = atOnce() > 1 && (q.alone || [...acting].some((c) => c !== app && this.queues.has(c)));
      const isHome = this.open(app, q).some((b) => b.commits.some((c) => goesHome(c) && !q.held.has(c.delegation)));
      const isFirst = isHome && (isApart ? this.apart.isHomeNext : !q.wasFirst && this.tries % 2 === 1);
      return [{ app, q, acting, isApart, isHome, isFirst }];
    });
    const { since } = this.apart;
    const isFree = !out.some((q) => q.isApart);
    const isOnly = !out.length && waiting.every((w) => w.isApart);
    if (isFree) this.apart.since = undefined;
    const rank = (w: (typeof waiting)[number]) => Number(w.isFirst) * (w.isApart ? 2 : 1);
    for (const next of waiting.sort((a, b) => rank(b) - rank(a) || a.q.tried - b.q.tried)) {
      const { q, acting, isApart, isHome } = next;
      if (isApart) {
        const isDue = isHome ? this.apart.isHomeNext : now >= this.apart.next;
        if (!isFree || this.apart.since !== undefined || !(isDue || isOnly)) continue;
        this.apart.since = since ?? now;
      }
      if (q.alone && out.length) break;
      if (q.alone || ![...acting].some((c) => taken.has(c))) return next;
      // Kept for it, or those behind it could go before it for ever.
      for (const c of acting) taken.add(c);
    }
    this.lookAt = now + 100;
  }

  /** What an app's share lets go. Past it a record still goes home, with all that was made before it. One that Stellar
   * keeps refusing takes nothing along, or a single one like that would open the way for all others. */
  private open(app: string, q: Queue) {
    if (!this.isOver(app)) return q.bundles;
    const last = q.bundles.findLastIndex((b) => b.commits.some((c) => goesHome(c) && !q.held.has(c.delegation)));
    return q.bundles.filter((b, i) => (i <= last && !isExtra(b)) || b.commits.some(goesHome));
  }

  /** What an app sends next. */
  private front(app: string, q: Queue) {
    const front: Queued[] = [];
    const newest = q.held.size ? newestOf(q.bundles) : undefined;
    // Thousands can wait behind these.
    for (const b of this.open(app, q)) {
      if (front.length === q.size) break;
      if (!newest || maySend(q, b, newest)) front.push(b);
    }
    return front;
  }

  private cost(app: string, fee: bigint) {
    const { appFees } = this.o;
    if (!appFees) return;
    const now = this.clock.time();
    for (const [other, until] of this.costs) if (until < now) this.costs.delete(other);
    // What goes home past the share counts no more, or an app with many of those would wait for ever.
    if (this.isOver(app)) return;
    this.costs.set(app, use(this.costs.get(app) ?? 0, now, Number(fee), Number(appFees)));
    this.changed = true;
    this.tellOver(app);
  }

  private isOver(app: string) {
    return !!this.o.appFees && !isWithin(this.costs.get(app) ?? 0, this.clock.time());
  }

  private tellOver(app: string) {
    if (this.isOver(app)) this.o.report({ kind: "stuck", what: `commits of ${app}`, why: "it has cost its share of a day's fees, so they wait and go more slowly. Records that go home don't" });
  }

  /** Bundles that wait for no more than their turn. */
  private due(queues = [...this.queues]) {
    return queues.reduce((sum, [app, q]) => sum + this.open(app, q).filter((b) => !isHeld(q, b)).length, 0);
  }

  /** The apps that have waited so long for a commit of their own to land. */
  late(seconds: number) {
    return [...this.queues].flatMap((one) => (this.due([one]) && this.clock.now() - one[1].landedAt >= seconds * 1000 ? one[0] : [])).sort();
  }

  health() {
    const waiting = this.due();
    const ago = (at: number) => Math.round((this.clock.now() - at) / 1000);
    const longest = Math.max(0, ...[...this.queues].map((one) => (this.due([one]) ? ago(one[1].landedAt) : 0)));
    const holds = [...this.queues.values()].flatMap((q) => [...q.held.values()]);
    const againstRules = holds.filter((h) => h.against).length;
    const over = [...this.queues].filter(([app, q]) => this.open(app, q).length < q.bundles.length).length;
    return {
      waiting, seconds: waiting ? ago(this.landedAt) : 0, longest, refused: holds.length, againstRules, heard: ago(this.heardAt), read: ago(this.readAt), ...(over && { over }), ...(this.isReset && { reset: true }),
      ...(this.posting && { results: this.posting.health() }),
    };
  }

  async sendCommits() {
    this.since = await this.settled;
    this.landedIn = Math.max(this.landedIn, this.since);
    for (let next; !this.stop.signal.aborted && (next = this.nextToSend()); ) {
      const { app, q, acting, isApart, isHome, isFirst } = next;
      const others = [...this.queues.values()].filter((other) => other.acting);
      q.tried = ++this.tries;
      q.acting = acting;
      q.isApart = isApart;
      q.beside = others.length > 0;
      for (const other of others) other.beside = true;
      try {
        const isLater = await this.sendOne(app, q);
        // One that failed keeps its precedence.
        q.wasFirst = isFirst && !isLater;
        if (isLater) q.patience.failed();
        else q.patience = patience(this.clock);
      } catch (e) {
        if (this.stop.signal.aborted) return;
        q.landed.clear();
        q.ran = undefined;
        q.patience.failed();
        this.o.report({ kind: "retrying", what: `commits of ${app}`, why: message(e) });
      } finally {
        q.acting = undefined;
        this.lookAt = 0;
        this.apart.isHomeNext = !(isApart && isHome);
        if (isApart) {
          const now = this.clock.now();
          if (!isHome) this.apart.next = now + 3 * (now - this.apart.since!);
          this.apart.since = undefined;
        }
      }
    }
  }

  /** Sends as much of an app's queue as Stellar takes at once. Whatever it refuses
   * is made smaller until the rest gets through, and a single record it still
   * refuses waits by itself. Returns whether to wait before trying the same again. */
  private async sendOne(app: string, q: Queue) {
    const { report } = this.o;
    // After a restart the engine's blocks are read again, so what comes in can also be older than what Stellar has.
    const isDue = (c: { delegation: bigint; number: bigint }) => c.number > (q.landed.get(c.delegation) ?? GONE);
    const news = merge(this.front(app, q)).commits.filter((c) => !isDue(c));
    const isUnsure = q.ran === undefined && this.front(app, q).some((b) => b.actions.length);
    if (news.length || isUnsure) await this.look(app, q, news);
    // More may have come in meanwhile, which has to be looked at first, or acts on what another is at.
    const picked = this.front(app, q);
    const upTo = picked.findIndex((b) =>
      b.commits.some((c) => !q.landed.has(c.delegation)) || (b.actions.length > 0 && q.ran === undefined) || actedOn(b).some((c) => !q.acting!.has(c)));
    const ready = upTo < 0 ? picked : picked.slice(0, upTo);
    const [bundle] = ready;
    if (!bundle) return;
    const id = named(bundle);
    if (ready.length > 1 || q.refused?.id !== id) q.refused = undefined;
    const times = q.refused?.times ?? 0;
    const whole = merge(ready);
    if (!whole.commits.every(isDue)) return;
    const why = await this.tryCommit(app, q, ready, whole);
    if (!why) return void (this.landedAt = q.landedAt = this.clock.now());
    // A record may have been taken back meanwhile, or an earlier try have landed
    // after all; look before blaming the bundle.
    const sent = whole.commits.map((c) => q.landed.get(c.delegation));
    q.ran = undefined;
    await this.look(app, q, whole.commits);
    if (whole.commits.some((c, i) => q.landed.get(c.delegation) !== sent[i]) || whole.actions.some((a) => a.number <= (q.ran ?? 0n))) return;
    // It may have failed only for what the others changed in the same ledger.
    if (q.beside && why.fee) {
      q.alone = true;
      return true;
    }
    if (ready.length > 1) {
      q.size = Math.ceil(ready.length / 2);
      return;
    }
    if (refusedWith(why) === AGAINST_RULES && bundle.commits.length === 1) return this.breaksRule(app, q, bundle.commits[0]!, why.message);
    if (times < (bundle.commits.length && bundle.actions.length ? ACTION_TRIES : 1)) {
      q.refused = { id, times: times + 1 };
      return true;
    }
    q.refused = undefined;
    // Newer commits may have joined it meanwhile, which makes it another object.
    const same = q.bundles.indexOf(bundle);
    const at = same < 0 ? q.bundles.findIndex((b) => named(b) === id) : same;
    if (at < 0) return;
    const parts = split(q.bundles[at]!);
    if (parts.length > 1) {
      q.bundles.splice(at, 1, ...parts);
      this.changed = true;
      return;
    }
    const [commit] = bundle.commits;
    // An action is given up only for what it does with nothing of ours beside it.
    if (!commit && q.beside) {
      q.alone = true;
      return true;
    }
    q.alone = false;
    if (!commit) {
      q.bundles.splice(at, 1);
      this.changed = true;
      report({ kind: "stuck", what: `action ${bundle.actions[0]!.number} of ${app}`, why: why.message });
      return;
    }
    this.hold(q, commit, why.message);
  }

  private hold(q: Queue, { delegation, number }: Queued["commits"][number], why: string, against?: Hold["against"]) {
    const patience = q.held.get(delegation)?.patience ?? longPatience(this.clock);
    patience.failed();
    q.held.set(delegation, { patience, against });
    q.alone = false;
    this.setAside(q);
    this.o.report({ kind: "stuck", what: `commit ${number} of ${delegation}`, why });
  }

  /** The app's own contract on Stellar does not allow what this commit makes of its record. What was sent with it must never run. */
  private breaksRule(app: string, q: Queue, commit: Queued["commits"][number], why: string) {
    const { delegation, number } = commit;
    const newer = q.bundles.findIndex((b) => b.commits.some((c) => c.delegation === delegation && c.number > number));
    const lost = new Set(q.bundles.slice(0, newer < 0 ? undefined : newer).flatMap((b) => b.actions));
    this.dropActions(q, (a) => a.delegation === delegation && lost.has(a), "its commit breaks a rule of its app");
    const last = q.held.get(delegation)?.against;
    const times = last?.number === number ? last.times + 1 : 1;
    const until = times < RULE_TRIES ? "" : ". It is not tried again, and its record stays as it is until there is a newer one or its app takes it back";
    this.hold(q, commit, `It breaks a rule of ${app}${until}: ${why}`, { number, times });
  }

  /** Parts held records, and the actions sent with them, from others they share a
   * bundle with, and puts them at the back. The actions come last: one must not run for
   * a state Stellar never took. Bundles that need no change stay the same objects,
   * which is how one being sent is found again. */
  private setAside(q: Queue) {
    if (!q.held.size) return;
    const isHeld = (x: { delegation: bigint }) => q.held.has(x.delegation);
    const commits: Queued[] = [];
    const actions: Queued[] = [];
    const free = q.bundles.flatMap((b) => {
      const all = [...b.commits, ...b.actions];
      if (!all.some(isHeld)) return b;
      if (all.length === 1) {
        (b.commits.length ? commits : actions).push(b);
        return [];
      }
      const { app } = b;
      commits.push(...b.commits.filter(isHeld).map((c) => ({ app, commits: [c], actions: [] })));
      actions.push(...b.actions.filter(isHeld).map((a) => ({ app, commits: [], actions: [a] })));
      const rest = <T extends { delegation: bigint }>(of: T[]) => of.filter((x) => !isHeld(x));
      return { app, commits: rest(b.commits), actions: rest(b.actions) };
    });
    // Of a record whose commit broke a rule only the newest state is worth a try.
    const newest = newestOf(commits);
    const isLast = ({ commits: [c] }: Queued) => !q.held.get(c!.delegation)!.against || newest.get(c!.delegation) === c!.number;
    q.bundles = [...free.filter(isWork), ...commits.filter(isLast), ...actions];
  }

  /** The ledger that a server must have come to, to try this on what is there now. */
  private newest(q: Queue, sent: Queued[]) {
    if (q.alone || !q.beside) return this.landedIn;
    return Math.max(this.since, q.ledger, ...sent.flatMap(actedOn).map((c) => this.actedIn.get(c) ?? 0));
  }

  /** Returns why Stellar refused the bundle, or nothing when it landed. */
  private async tryCommit(app: string, q: Queue, sent: Queued[], { commits, ...rest }: Queued) {
    const after = (c: Queued["commits"][number]) => q.landed.get(c.delegation)!;
    const bundle = { ...rest, commits: commits.map(({ isExtra: _, ...c }) => ({ ...c, after: after(c) })) };
    q.sent = new Set(rest.actions.map((a) => a.number));
    try {
      const { hash, fee, ledger } = await this.o.calls.commit(bundle, this.stop.signal, this.newest(q, sent));
      this.cost(app, fee);
      q.ledger = ledger;
      q.alone = false;
      this.landedIn = Math.max(this.landedIn, ledger);
      for (const c of sent.flatMap(actedOn)) this.actedIn.set(c, Math.max(this.actedIn.get(c) ?? 0, ledger));
      for (const [c, last] of this.actedIn) if (last < ledger - 100) this.actedIn.delete(c);
      q.bundles = q.bundles.filter((b) => !sent.includes(b));
      for (const c of commits) {
        q.held.delete(c.delegation);
        q.landed.set(c.delegation, c.release ? GONE : c.number);
      }
      const ran = rest.actions.at(-1)?.number;
      if (ran) {
        q.ran = ran;
        this.dropActions(q, (a) => a.number < ran, "a later one has run");
      }
      this.settle(q);
      q.refused = undefined;
      q.size = Math.min(Math.max(q.size, sent.length * 2), MOST_AT_ONCE);
      this.changed = true;
      this.o.report({ kind: "committed", app, bundle, hash });
      return;
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      if (e.fee) this.cost(app, e.fee);
      return e;
    }
  }

  /** Asks Stellar where these records are, and which actions had their turn if we aren't sure, and drops what it already has. */
  private async look(app: string, q: Queue, commits: Queued["commits"]) {
    const { hub, operator } = this.o.calls;
    let asOf = 0;
    let least = Math.max(this.since, this.read.ledger, q.ledger);
    // Before the records, or an action could have run whose commit is not among them yet.
    if (q.ran === undefined && q.bundles.some((b) => b.actions.length)) {
      const { result, simulation } = await hub.held({ operator, app });
      if (simulation!.latestLedger < Math.max(this.since, q.ledger)) throw new Error("Stellar's server is behind");
      q.ran = result.action;
      least = Math.max(least, simulation!.latestLedger);
    }
    for (const some of groups(commits, 10)) {
      const ask = some.map(async ({ key, delegation }) => {
        const { result: record, simulation } = await hub.record({ app, key });
        // One of several servers may not have the record yet that another told us of, or our last commit.
        if (simulation && simulation.latestLedger < least) {
          throw new Error("Stellar's server is behind");
        }
        const ours = record?.delegation === delegation && record.operator === operator;
        // Just started again, we have yet to hear of the newest records, and so may the server.
        if (!ours && delegation > this.read.delegated) throw new Error("Not told yet of a record");
        asOf = Math.max(asOf, simulation?.latestLedger ?? 0);
        q.landed.set(delegation, ours ? record.commits : GONE);
      });
      await Promise.all(ask);
    }
    // Our release and the app's rollback look the same here, but only a rollback is
    // announced, and only after a rollback must the record's actions not run.
    const acting = new Set(q.bundles.flatMap((b) => b.actions.map((a) => a.delegation)));
    // The hub knows it sooner than its events tell, as anyone can put thousands of arrivals before those, and also after a long absence.
    const gone = commits.filter((c) => acting.has(c.delegation) && q.landed.get(c.delegation) === GONE);
    for (const some of groups(gone, 10)) await Promise.all(some.map(async ({ delegation }) => {
      const isBack = await wasTakenBack(hub, operator, delegation, asOf);
      if (isBack) this.takenBack.add(delegation);
      if (isBack === undefined && heardUpTo(this.read.cursor) < asOf) throw new Error("Not told yet why a record left");
    }));
    this.settle(q);
  }

  private settle(q: Queue) {
    const due = (c: { delegation: bigint; number: bigint }) =>
      c.number > (q.landed.get(c.delegation) ?? 0n);
    this.dropActions(q, (a) => this.takenBack.has(a.delegation), "its record was taken back");
    for (const { commits } of q.bundles) {
      for (const c of commits) if (c.release && !due(c)) this.takenBack.delete(c.delegation);
    }
    q.bundles = q.bundles
      .map((b) => (b.commits.every(due) ? b : { ...b, commits: b.commits.filter(due) }))
      .filter(isWork);
    if (q.ran) this.dropRan(q, q.ran);
    const waiting = new Set(q.bundles.flatMap((b) => b.commits.map((c) => c.delegation)));
    for (const d of q.held.keys()) if (!waiting.has(d)) q.held.delete(d);
    for (const [d, n] of q.landed) if (n === GONE && !waiting.has(d)) q.landed.delete(d);
    this.changed = true;
  }

  /** Drops the actions up to this one: they ran, and only the answer was lost. One whose commit still waits did not, and never will. */
  private dropRan(q: Queue, last: bigint) {
    const waiting = new Set<bigint>();
    const [ran, missed] = [new Set<unknown>(), new Set<unknown>()];
    for (const { commits, actions } of q.bundles) {
      for (const c of commits) waiting.add(c.delegation);
      for (const a of actions) {
        if (a.number > last) continue;
        // If our last try ran the last one, those that weren't in it had no turn, though their states landed.
        if (!waiting.has(a.delegation)) (q.sent?.has(last) && !q.sent.has(a.number) ? missed : ran).add(a);
        // Of the others nobody has looked yet.
        else if (q.landed.has(a.delegation)) missed.add(a);
      }
    }
    this.dropActions(q, (a) => ran.has(a));
    this.dropActions(q, (a) => missed.has(a), "a later one has run");
  }

  private dropActions(q: Queue, which: (a: Queued["actions"][number]) => boolean, why?: string) {
    q.bundles = q.bundles
      .map((b) => {
        const dropped = b.actions.filter(which);
        if (!dropped.length) return b;
        if (why) for (const { number } of dropped) {
          this.o.report({ kind: "stuck", what: `action ${number} of ${b.app}`, why });
        }
        return { ...b, actions: b.actions.filter((a) => !dropped.includes(a)) };
      })
      .filter(isWork);
  }

  /** One at a time. Every other one is the largest, so that a flood of tiny ones
   * cannot hold up the rest. A refused one goes to the back. */
  async sendCashOuts() {
    const { payments } = this.o;
    while (!this.stop.signal.aborted) {
      // In between, as it is sent from the same account.
      const hasPosted = await this.postResults();
      if (payments.owes() && !this.o.held?.()) await this.askLimits();
      const out = this.o.held?.() || this.stop.signal.aborted ? undefined : payments.next(this.largest, this.resting(), this.limited);
      if (!out) {
        if (hasPosted) continue;
        return;
      }
      this.largest = !this.largest;
      let paid: bigint;
      try {
        paid = await this.pay(out);
        this.closed.delete(out.token);
      } catch (e) {
        if (this.stop.signal.aborted) return;
        const code = refusedWith(e);
        if (code === PAUSED || code === OVER_LIMIT) {
          payments.unsent(out);
          await this.close(out.token, code === PAUSED);
          continue;
        }
        payments.failed(out, e instanceof Refused, refusedWith(e), e instanceof Refused && e.fee > 0n);
        this.o.report({ kind: "stuck", what: `cash-out to ${out.to}`, why: message(e) });
        continue;
      }
      payments.paid({ ...out, total: paid }, out.total);
    }
  }

  private async askLimits() {
    if (this.clock.now() < this.limitsAt) return;
    this.limitsAt = this.clock.now() + CLOSED_MS;
    const { hub, operator } = this.o.calls;
    await Promise.all(this.o.tokens.map(async ({ stellar: token }) => {
      const asked = await answered(hub.limit({ operator, token }), PAID_MS, this.clock.sleep).catch(() => undefined);
      if (asked?.result) this.limited.add(token);
      else if (asked) this.limited.delete(token);
    }));
  }

  private resting() {
    return [...this.closed].flatMap(([token, { retry }]) => (this.clock.now() < retry ? token : []));
  }

  /** Why the hub pays nobody of these tokens for now, and in about how many seconds it does again. */
  closedFor() {
    // One that nobody waits for is not asked about again.
    const fresh = [...this.closed].filter(([, { retry }]) => retry > this.clock.now() - 5000);
    return Object.fromEntries(fresh.map(([token, { why, opens }]) => [token, { why, seconds: Math.max(0, Math.round((opens - this.clock.now()) / 1000)) }]));
  }

  private async close(token: string, isPaused: boolean) {
    const why = isPaused ? "paused" : "limit";
    const { hub, operator } = this.o.calls;
    // Without an answer it is tried again all the same, and only said to open then.
    const wait = await (isPaused
      ? hub.paused({ operator }).then(({ result, simulation }) => result!.until - simulation!.latestLedger)
      : hub.limit({ operator, token }).then(({ result, simulation }) => result!.day + LEDGERS_A_DAY - simulation!.latestLedger)
    ).catch(() => 0);
    const [retry, opens] = [this.clock.now() + CLOSED_MS, this.clock.now() + Math.max(wait * LEDGER_MS, CLOSED_MS)];
    for (const one of isPaused ? new Set([token, ...this.o.tokens.map((t) => t.stellar)]) : [token]) {
      if (this.closed.get(one)?.why !== why) {
        this.o.report({ kind: "note", why: isPaused ? `The hub pays no ${one}, as the operator's owner paused payouts. They go on by themselves` : `The hub pays no more ${one} today, as the operator's limit is reached. The rest waits` });
      }
      this.closed.set(one, { retry, opens, why });
      this.shut.set(one, this.clock.time());
    }
  }

  private async postResults() {
    // The next results come only minutes after the first, so those have in them all that was done before the start.
    if (this.read.block <= (this.o.tip ?? 0n)) return;
    try {
      return await this.posting?.step(this.stop.signal);
    } catch (e) {
      if (!this.stop.signal.aborted) this.o.report({ kind: "retrying", what: "results", why: message(e) });
    }
  }

  async countResults() {
    await this.posting?.count(this.stop.signal);
  }

  async answerWhoAsked() {
    await this.posting?.answer(this.stop.signal);
    if (!this.posting?.health().closed || this.stop.signal.aborted) return;
    // Whoever left has the same money here still. A commit could give them something for it.
    this.stop.abort();
    this.o.onClosed?.();
  }

  /** Asks the hub about all who wait, and takes off what it has paid, whoever sent that: anyone may send a payout that was signed, and
   * a stop can bring one back. Kept, it would count as owed. Also while cash-outs are held, as such a one can be why. */
  async clearPaid() {
    const { payments, calls: { hub, operator }, report } = this.o;
    const { signal } = this.stop;
    let rest = 0;
    let isTold = false;
    for (const outs of payments.all(ASKED_AT_ONCE)) {
      await this.clock.sleep(rest, signal).catch(() => {});
      if (signal.aborted) return;
      let why: unknown;
      await Promise.all(outs.map(async (out) => {
        try {
          // Without an account it is one question to the server, not two.
          const { result } = await answered(hub.paid({ operator, token: out.token, player: out.player, to: out.to }, { publicKey: undefined }), PAID_MS, this.clock.sleep);
          if (!signal.aborted) payments.settle(out, result);
        } catch (e) {
          why = e;
        }
      }));
      rest = restAfter(rest, !!why);
      if (why && !isTold && !signal.aborted) report({ kind: "retrying", what: "asking who was paid", why: message(why) });
      isTold ||= !!why;
    }
  }

  /** Returns what the hub has paid of it in all. */
  private async pay(out: CashOut) {
    const { calls, report } = this.o;
    const { token, player, to, total } = out;
    const paidSoFar = async () => (await calls.hub.paid({ operator: calls.operator, token, player, to })).result;
    let brought: bigint;
    try {
      const { signal } = this.stop;
      const { hash, paid } = await calls.cashOut(out, signal).catch(async (e) => {
        if (refusedWith(e) !== NOT_COUNTED || !this.posting) throw e;
        // A refusal of the results says nothing about this cash-out.
        await this.posting.include(out, this.o.payments.waiting(MOST_ALONG), signal).catch((why) => {
          throw new Error(`What this player won is not on the hub yet: ${message(why)}`, { cause: why });
        });
        return calls.cashOut(out, signal);
      });
      report({ kind: "paid", out: { ...out, amount: paid }, hash });
      brought = paid;
    } catch (e) {
      // It may be paid already, by an earlier try that we did not see land.
      if ((await paidSoFar()) < total) throw e;
      return total;
    }
    if (brought >= out.amount) return total;
    // A limit left no room for the rest, or an earlier try had paid a part.
    const paid = await paidSoFar();
    return paid < total ? paid : total;
  }
}

/** The newest commit of each record, and every action in the order they were made. */
function merge(bundles: Queued[]): Queued {
  const commits = new Map<bigint, Queued["commits"][number]>();
  for (const c of bundles.flatMap((b) => b.commits)) {
    if (c.number > (commits.get(c.delegation)?.number ?? 0n)) commits.set(c.delegation, c);
  }
  const actions = bundles.flatMap((b) => b.actions).sort((a, b) => Number(a.number - b.number));
  return { app: bundles[0]?.app ?? "", commits: [...commits.values()], actions };
}

/** Roughly the bytes these take. */
function weight(bundles: Queued[]) {
  let bytes = 0;
  for (const { commits, actions } of bundles) {
    for (const c of commits) bytes += 300 + c.state.length;
    for (const a of actions) bytes += 200 + a.data.length;
  }
  return bytes;
}

/** Without the states that newer ones further back replace, but with those that an
 * action in between has to wait for. */
function newestStates(bundles: Queued[]) {
  const newer = new Map<bigint, bigint>();
  return bundles
    .toReversed()
    .map((b) => {
      for (const a of b.actions) newer.delete(a.delegation);
      const kept = b.commits.filter((c) => c.number >= (newer.get(c.delegation) ?? 0n));
      for (const c of kept) newer.set(c.delegation, c.number);
      return b.actions.length || kept.length === b.commits.length ? b : { ...b, commits: kept };
    })
    .filter(isWork)
    .toReversed();
}

/** The records that a bundle's commits and actions belong to. */
const about = (b: Queued) => [...b.commits, ...b.actions].map((x) => x.delegation);

/** The contracts on Stellar whose code it runs: each commit asks the app's own, and a release calls it. */
const actedOn = (b: Queued) => [...b.actions.map((a) => a.contract), ...(b.commits.length ? [b.app] : [])];

/** Whether its record goes home as an app or its contract wants it to. */
const goesHome = (c: Queued["commits"][number]) => c.release && !c.isExtra;

const isExtra = (b: Queued) => b.commits.some((c) => c.isExtra);

const isHeld = (q: Queue, b: Queued) => q.held.size > 0 && about(b).some((d) => q.held.has(d));

/** The number of each record's newest commit among these. */
function newestOf(bundles: Queued[]) {
  const newest = new Map<bigint, bigint>();
  for (const { commits } of bundles) for (const c of commits) if (c.number > (newest.get(c.delegation) ?? -1n)) newest.set(c.delegation, c.number);
  return newest;
}

const maySend = (q: Queue, b: Queued, newest: Map<bigint, bigint>) => !about(b).some((d) => {
  const hold = q.held.get(d);
  const isGivenUp = hold?.against && hold.against.times >= RULE_TRIES && (newest.get(d) ?? 0n) <= hold.against.number;
  return hold?.patience.waiting || isGivenUp;
});

const isWork = (b: Queued) => b.commits.length > 0 || b.actions.length > 0;

/** Tells a bundle from the others in its queue, also after newer commits joined it. */
function named({ commits, actions }: Queued) {
  const [action] = actions;
  return action ? `action ${action.number}` : `record ${commits[0]!.delegation}`;
}

/** What Stellar refused, as smaller pieces: first the commits without the actions, then
 * halves of either. A single commit or action stays as it is. */
function split({ app, commits, actions }: Queued): Queued[] {
  const half = <T>(all: T[]) => groups(all, Math.ceil(all.length / 2));
  if (!actions.length) return half(commits).map((c) => ({ app, commits: c, actions }));
  if (!commits.length) return half(actions).map((a) => ({ app, commits, actions: a }));
  return [{ app, commits, actions: [] }, { app, commits: [], actions }];
}

function message(e: unknown) {
  return e instanceof Error ? e.message : typeof e === "object" ? JSON.stringify(e) : String(e);
}
