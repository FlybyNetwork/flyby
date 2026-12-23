// Carries records and tokens between the hub on Stellar and one engine.
//
// Everything can be stopped and repeated at any point. The engine's port takes
// each arrival once and in order, and the hub takes each commit once and pays
// only what a total adds, so the chains themselves say what is still due.
//
// What the engine sent and Stellar has not taken yet waits in `Progress`, saved
// together with how far the engine was read. Each app has its own queue there.
// Cash-outs wait in `Payments`.

import { setTimeout as sleep } from "node:timers/promises";
import type { rpc } from "@stellar/stellar-sdk";
import { type ContractAddress, type Invocation, toBase58 } from "@thruputchain/client";
import { FlybyApp } from "@flyby/sdk/bindings/flyby_counter.ts";
import { flyby_engine, FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { flyby_engine as token_events } from "@flyby/sdk/bindings/flyby_token.ts";
import type { ContractEvent } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { type Client, fromEngine, gas, refusal, run, toEngine, type Wallet } from "@flyby/sdk";
import type { Payments } from "./payments.ts";
import { type Bundle, type CashOut, type HubCalls, type Queued, Refused } from "./stellar.ts";
import { type EngineEvent, groups, readEvents } from "./tail.ts";

/** How long an app may take over a record, and how often it is asked. */
const RECEIVE_MS = 3000;
const RECEIVE_TRIES = 3;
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
/** After this many refusals a bundle's actions go by themselves, behind its commits. */
const ACTION_TRIES = 3;
/** Newer than any commit: for a record that is no longer ours. */
const GONE = 2n ** 64n;

export interface Token {
  stellar: string;
  engine: ContractAddress;
}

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
  /** The last delegation Stellar told us of. */
  delegated: bigint;
}

export type BridgeEvent =
  | { kind: "arrived"; arrival: bigint; refused?: string }
  | { kind: "credited"; arrival: bigint; player: string; token: string; amount: bigint }
  | { kind: "committed"; app: string; bundle: Bundle; hash: string }
  | { kind: "paid"; out: CashOut; hash: string }
  | { kind: "stuck"; what: string; why: string }
  | { kind: "retrying"; what: string; why: string };

export interface BridgeOptions {
  stellar: rpc.Server;
  calls: HubCalls;
  client: Client;
  wallet: Wallet;
  port: ContractAddress;
  tokens: Token[];
  progress: Progress;
  payments: Payments;
  save: (progress: Progress) => void;
  report: (event: BridgeEvent) => void;
}

/** Waits longer after each failure in a row. */
class Patience {
  #failures = 0;
  #until = 0;
  #first: number;
  #most: number;
  constructor(first: number, most: number) {
    this.#first = first;
    this.#most = most;
  }
  get waiting() {
    return Date.now() < this.#until;
  }
  failed() {
    this.#until = Date.now() + Math.min(this.#first * 2 ** this.#failures++, this.#most);
  }
}

interface Queue {
  bundles: Queued[];
  /** The last commit of each record on Stellar, as far as we are sure of it. */
  landed: Map<bigint, bigint>;
  /** How many bundles to try to send as one. */
  size: number;
  /** The bundle in front that was refused by itself, and how often in a row. */
  refused?: { id: string; times: number };
  patience: Patience;
  /** Records whose commit Stellar refused, by delegation. */
  held: Map<bigint, Patience>;
}

interface Release {
  /** Of a record that was taken back without us. */
  record?: string;
  patience: Patience;
  asking: boolean;
  /** When the engine first said it does not hold the record. */
  missing?: number;
}

const patience = () => new Patience(1000, 60_000);
const longPatience = () => new Patience(2000, 600_000);
const recordId = (app: string, key: Uint8Array) => `${app}/${Buffer.from(key).toString("hex")}`;

export function startBridge(options: BridgeOptions) {
  const bridge = new Bridge(options);
  const loops = [
    bridge.loop("Stellar to engine", 500, () => bridge.bringIn()),
    bridge.loop("engine to Stellar", 100, () => bridge.collect()),
    bridge.loop("commits", 100, () => bridge.sendCommits()),
    bridge.loop("cash-outs", 100, () => bridge.sendCashOuts()),
    bridge.loop("releases", 100, () => bridge.askReleases()),
    bridge.loop("saving", 1000, async () => bridge.saveChanges()),
  ];
  return async () => {
    bridge.stop.abort();
    await Promise.all(loops);
    bridge.saveChanges();
  };
}

class Bridge {
  readonly stop = new AbortController();
  private readonly o: BridgeOptions;
  private read: Pick<Progress, "ledger" | "cursor" | "block" | "delegated">;
  private readonly queues = new Map<string, Queue>();
  private readonly releases = new Map<bigint, Release>();
  private readonly takenBack: Set<bigint>;
  /** By app on the engine, so that one that does not answer holds up only itself. */
  private readonly offers = new Map<string, Offer[]>();
  private changed = false;
  private largest = false;

  constructor(options: BridgeOptions) {
    this.o = options;
    const { bundles, offers, releases, takenBack, ...read } = options.progress;
    this.read = read;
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
      await sleep(wait, undefined, { signal }).catch(() => {});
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
    });
    this.changed = false;
  }

  saveChanges() {
    if (this.changed) this.save();
  }

  // Stellar to engine

  async bringIn() {
    const { stellar, calls } = this.o;
    const { hub, operator } = calls;
    const topics = ["Delegated", "Deposited", "UndelegationRequested", "RolledBack"].map((name) =>
      hub.spec.eventTopicFilter(name, { operator }),
    );
    const filters: rpc.Api.EventFilter[] = [
      { type: "contract", contractIds: [hub.options.contractId], topics },
    ];
    const { cursor, ledger } = this.read;
    const page = await stellar.getEvents(
      cursor ? { filters, cursor, limit: 100 } : { filters, startLedger: ledger, limit: 100 },
    );
    for (const { topic, value, ledger } of page.events) {
      const event = hub.parseEvent(topic, value);
      this.read.ledger = Math.max(this.read.ledger, ledger);
      if (event) await this.take(event);
    }
    if (page.cursor === cursor) return;
    this.read.cursor = page.cursor;
    this.changed = true;
  }

  /** The last Stellar ledger whose events have all been read. */
  private heardUpTo() {
    const position = /^\d+/.exec(this.read.cursor ?? "")?.[0] ?? "0";
    return Number((BigInt(position) + 1n) >> 32n) - 1;
  }

  private async take({ name, data }: ContractEvent) {
    const { port, tokens, report } = this.o;
    if (name === "Delegated") {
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
      const credit = FlybyPort.v0_1.credit.invocation(port, gas(), {
        arrival,
        stellar: toEngine(token),
        player: player! as ContractAddress,
        amount: amount!,
      });
      await this.arrive(arrival, async () => {
        if (!tokens.some((t) => t.stellar === token)) throw new Error(`Unknown token ${token}`);
        await this.must(credit);
        report({ kind: "credited", arrival, player: toBase58(player!), token, amount: amount! });
      });
    } else if (name === "UndelegationRequested" || name === "RolledBack") {
      const taken = name === "RolledBack";
      this.wantBack(data.delegation!, taken ? recordId(data.app!, data.key!) : undefined);
      if (taken) this.takenBack.add(data.delegation!);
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
      await sleep(10);
      next = await due();
    }
    if (arrival < next.value) return;
    if (arrival > next.value) throw new Error(`Arrival ${next.value} is missing`);
    await step();
  }

  private expect(offer: Offer) {
    const app = toBase58(offer.engineApp);
    const waiting = this.offers.get(app);
    if (!waiting) {
      this.offers.set(app, [offer]);
      void this.deliver(app);
    } else if (!waiting.some((o) => o.arrival === offer.arrival)) {
      waiting.push(offer);
    }
  }

  /** Offers an app its records one by one until none are left. */
  private async deliver(app: string) {
    const { signal } = this.stop;
    const waiting = this.offers.get(app)!;
    /** Records that go back unasked, because the app did not answer for one before them. */
    let back = 0;
    while (waiting.length) {
      try {
        const silent = await this.offer(waiting[0]!, back > 0);
        back = silent ? waiting.length : back;
        waiting.shift();
        back = Math.max(back - 1, 0);
        this.changed = true;
      } catch (e) {
        if (signal.aborted) return;
        const what = `record ${waiting[0]!.arrival}`;
        this.o.report({ kind: "retrying", what, why: message(e) });
        await sleep(1000, undefined, { signal }).catch(() => {});
      }
      if (signal.aborted) return;
    }
    this.offers.delete(app);
  }

  /** Hands a record to its app, or sends it back. Returns whether the app gave no answer. */
  private async offer({ arrival, engineApp, app, key, state, data, before }: Offer, back: boolean) {
    const { client, wallet, port, report } = this.o;
    if (before) await this.letGo(before);
    const { receive, refuse } = FlybyPort.v0_1;
    const args = { arrival, app: toEngine(app), key, state };
    const to = engineApp as ContractAddress;
    const call = receive.invocation(port, gas(), { ...args, engineApp: to, data });
    let refused = "";
    for (let i = 0; !back && !refused && i < RECEIVE_TRIES; i++) {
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
      report({ kind: "arrived", arrival });
      return false;
    }
    return !back && !refused;
  }

  /** An app with room for one record would refuse it while it has the old one. */
  private async letGo(delegation: bigint) {
    const { client, port } = this.o;
    const held = () => FlybyPort.v0_1.delegation.view({ client, address: port, args: { delegation } });
    for (const end = Date.now() + LET_GO_MS; Date.now() < end && (await held()).value; ) {
      await sleep(100, undefined, { signal: this.stop.signal });
    }
  }

  private async must(invocation: Invocation) {
    await run(this.o.wallet, invocation);
  }

  private wantBack(delegation: bigint, record?: string) {
    const known = this.releases.get(delegation);
    if (known) known.record ??= record;
    else this.releases.set(delegation, { record, patience: longPatience(), asking: false });
  }

  async askReleases() {
    for (const [delegation, r] of this.releases) {
      if (r.asking || r.patience.waiting) continue;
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
    const { value } = await FlybyPort.v0_1.delegation.view({ client, address: port, args });
    const offered = [...this.offers.values()].some((l) => l.some((o) => o.arrival === delegation));
    if (offered) return;
    if (value) {
      r.missing = undefined;
      await run(wallet, FlybyApp.v0_1.flybyRelease.invocation(value.engine_app, gas(), args));
      // Asked again later if the app said yes but kept it.
      r.patience.failed();
      return;
    }
    // A view can be behind an arrival, so once is not enough.
    r.missing ??= Date.now();
    if (Date.now() - r.missing < 2000) return;
    this.releases.delete(delegation);
    this.changed = true;
  }

  // Engine to Stellar

  private queue(app: string) {
    let q = this.queues.get(app);
    if (!q) {
      q = { bundles: [], landed: new Map(), size: 16, patience: patience(), held: new Map() };
      this.queues.set(app, q);
    }
    return q;
  }

  /** Reads what the engine sent and puts it in the queues. */
  async collect() {
    const { client, port, tokens, report } = this.o;
    const from = this.read.block;
    const read = await readEvents(client, [port, ...tokens.map((t) => t.engine)], from);
    // A kill can undo the newest block after its events were out, but none with one after it.
    const upTo = read.upTo - 1n;
    const events = read.events.filter((e) => e.blockHeight <= upTo);
    if (upTo < from) return;
    const bundles = new Map<string, Queued>();
    const parts = new Map<string, Uint8Array[]>();
    const turns = new Map<string, bigint>();
    const exits: CashOut[] = [];
    for (const e of events) {
      const token = tokens.find((t) => toBase58(t.engine) === toBase58(e.event.address));
      if (token) {
        const exit = token_events.v0_1.ExitEvent.decode(e.event);
        if (!exit) continue;
        const { to, total, amount } = exit.fields;
        const { player } = exit.topics;
        exits.push({ token: token.stellar, player, to: fromEngine(to), total, amount });
      } else {
        addToBundle(bundles, parts, turns, e);
      }
    }
    // First, since it may fail, and then all of these are read again.
    this.o.payments.owe(exits);
    const busy = new Set([...bundles.values()].map((b) => b.app));
    for (const [app, q] of this.queues) if (q.bundles.length) busy.add(app);
    const share = Math.min(MOST_BYTES, MOST_BYTES_ALL / busy.size);
    for (const bundle of bundles.values()) {
      const { app, commits, actions } = bundle;
      if (!commits.length) {
        report({ kind: "stuck", what: `actions of ${app}`, why: "sent without a commit" });
        continue;
      }
      const queue = this.queue(app);
      const { bundles: q, held } = queue;
      const acting = actions.length ? q.filter((b) => b.actions.length) : [];
      if (acting.length >= MOST_ACTING || weight(acting) >= share) {
        report({ kind: "stuck", what: `actions of ${app}`, why: "too many are waiting" });
        bundle.actions = [];
      }
      const isHeld = (b: Queued) => about(b).some((d) => held.has(d));
      const last = isHeld(bundle) ? undefined : q.findLast((b) => !isHeld(b));
      const joined = last && merge([last, bundle]);
      const most = Math.max(MOST_JOINED, last?.commits.length ?? 0, commits.length);
      if (joined && !joined.actions.length && joined.commits.length <= most) {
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
    this.changed = true;
  }

  /** One attempt for each app in turn, so a busy app cannot hold up the others. */
  async sendCommits() {
    for (const [app, q] of this.queues) {
      if (this.stop.signal.aborted) return;
      if (!q.bundles.length || q.patience.waiting) continue;
      try {
        if (await this.sendOne(app, q)) q.patience.failed();
        else q.patience = patience();
      } catch (e) {
        if (this.stop.signal.aborted) return;
        q.landed.clear();
        q.patience.failed();
        this.o.report({ kind: "retrying", what: `commits of ${app}`, why: message(e) });
      }
    }
  }

  /** Sends as much of an app's queue as Stellar takes at once. Whatever it refuses
   * is made smaller until the rest gets through, and a single record it still
   * refuses waits by itself. Returns whether to wait before trying the same again. */
  private async sendOne(app: string, q: Queue) {
    const { report } = this.o;
    const pick = () =>
      q.bundles
        .filter((b) => !about(b).some((d) => q.held.get(d)?.waiting))
        .slice(0, q.size);
    const unknown = (b: Queued) => b.commits.some((c) => !q.landed.has(c.delegation));
    const news = merge(pick()).commits.filter((c) => !q.landed.has(c.delegation));
    if (news.length) await this.look(app, q, news);
    // More may have come in meanwhile, which has to be looked at first.
    const picked = pick();
    const upTo = picked.findIndex(unknown);
    const ready = upTo < 0 ? picked : picked.slice(0, upTo);
    const [bundle] = ready;
    if (!bundle) return;
    const id = named(bundle);
    if (ready.length > 1 || q.refused?.id !== id) q.refused = undefined;
    const times = q.refused?.times ?? 0;
    const whole = merge(ready);
    const why = await this.tryCommit(app, q, ready, whole);
    if (!why) return;
    // A record may have been taken back meanwhile, or an earlier try have landed
    // after all; look before blaming the bundle.
    const sent = whole.commits.map((c) => q.landed.get(c.delegation));
    await this.look(app, q, whole.commits);
    if (whole.commits.some((c, i) => q.landed.get(c.delegation) !== sent[i])) return;
    if (ready.length > 1) {
      q.size = Math.ceil(ready.length / 2);
      return;
    }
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
    if (!commit) {
      q.bundles.splice(at, 1);
      this.changed = true;
      report({ kind: "stuck", what: `action ${bundle.actions[0]!.number} of ${app}`, why });
      return;
    }
    const { delegation, number } = commit;
    const hold = q.held.get(delegation) ?? longPatience();
    hold.failed();
    q.held.set(delegation, hold);
    this.setAside(q);
    report({ kind: "stuck", what: `commit ${number} of ${delegation}`, why });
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
    q.bundles = [...free.filter(isWork), ...commits, ...actions];
  }

  /** Returns why Stellar refused the bundle, or nothing when it landed. */
  private async tryCommit(app: string, q: Queue, sent: Queued[], { commits, ...rest }: Queued) {
    const after = (c: Queued["commits"][number]) => q.landed.get(c.delegation)!;
    const bundle = { ...rest, commits: commits.map((c) => ({ ...c, after: after(c) })) };
    try {
      const hash = await this.o.calls.commit(bundle, this.stop.signal);
      q.bundles = q.bundles.filter((b) => !sent.includes(b));
      for (const c of commits) {
        q.held.delete(c.delegation);
        q.landed.set(c.delegation, c.release ? GONE : c.number);
      }
      const ran = rest.actions.at(-1)?.number ?? 0n;
      this.dropActions(q, (a) => a.number < ran, "a later one has run");
      this.settle(q);
      q.refused = undefined;
      q.size = Math.min(Math.max(q.size, sent.length * 2), MOST_AT_ONCE);
      this.changed = true;
      this.o.report({ kind: "committed", app, bundle, hash });
      return "";
    } catch (e) {
      if (e instanceof Refused) return e.message;
      throw e;
    }
  }

  /** Asks Stellar where these records are, and drops what it already has. */
  private async look(app: string, q: Queue, commits: Queued["commits"]) {
    const { hub, operator } = this.o.calls;
    let asOf = 0;
    for (const some of groups(commits, 10)) {
      const ask = some.map(async ({ key, delegation }) => {
        const { result: record, simulation } = await hub.record({ app, key });
        // One of several servers may not have the record yet that another told us of.
        if (simulation && simulation.latestLedger < this.read.ledger) {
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
    const left = commits.some((c) => acting.has(c.delegation) && q.landed.get(c.delegation) === GONE);
    if (left && this.heardUpTo() < asOf) throw new Error("Not told yet why a record left");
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
    const waiting = new Set(q.bundles.flatMap((b) => b.commits.map((c) => c.delegation)));
    for (const d of q.held.keys()) if (!waiting.has(d)) q.held.delete(d);
    for (const [d, n] of q.landed) if (n === GONE && !waiting.has(d)) q.landed.delete(d);
    this.changed = true;
  }

  private dropActions(q: Queue, which: (a: Queued["actions"][number]) => boolean, why: string) {
    q.bundles = q.bundles
      .map((b) => {
        const dropped = b.actions.filter(which);
        if (!dropped.length) return b;
        for (const { number } of dropped) {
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
      const out = payments.next(this.largest);
      if (!out) return;
      this.largest = !this.largest;
      try {
        await this.pay(out);
      } catch (e) {
        if (this.stop.signal.aborted) return;
        payments.failed(out, e instanceof Refused);
        this.o.report({ kind: "stuck", what: `cash-out to ${out.to}`, why: message(e) });
        continue;
      }
      payments.paid(out);
    }
  }

  private async pay(out: CashOut) {
    const { calls, report } = this.o;
    const { token, player, to, total } = out;
    try {
      const hash = await calls.cashOut(out, this.stop.signal);
      report({ kind: "paid", out, hash });
    } catch (e) {
      // It may be paid already, by an earlier try that we did not see land.
      const { result: paid } = await calls.hub.paid({ operator: calls.operator, token, player, to });
      if (paid < total) throw e;
    }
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

function addToBundle(
  bundles: Map<string, Queued>,
  parts: Map<string, Uint8Array[]>,
  turns: Map<string, bigint>,
  { event, blockHeight, transactionHash }: EngineEvent,
) {
  const { StateEvent, CommitEvent, ActionEvent } = flyby_engine.v0_1;
  const transaction = toBase58(transactionHash);
  const part = StateEvent.decode(event);
  if (part) {
    const id = `${transaction} ${part.topics.delegation}`;
    parts.set(id, [...(parts.get(id) ?? []), part.fields.part]);
    return;
  }
  const commit = CommitEvent.decode(event);
  const action = commit ? null : ActionEvent.decode(event);
  const found = commit ?? action;
  if (!found) return;
  const app = fromEngine(found.fields.app);
  const id = `${transaction} ${app}`;
  const bundle = bundles.get(id) ?? { app, commits: [], actions: [] };
  bundles.set(id, bundle);
  if (commit) {
    const { key, number, release } = commit.fields;
    const { delegation } = commit.topics;
    const before = `${transaction} ${delegation}`;
    const state = Buffer.concat([...(parts.get(before) ?? []), commit.fields.state]);
    parts.delete(before);
    bundle.commits.push({ key, delegation, number, state, release });
  } else if (action) {
    const { contract, data } = action.fields;
    // Its place on the engine, so that reading it again gives it the same number.
    const inBlock = `${blockHeight} ${app}`;
    const turn = turns.get(inBlock) ?? 0n;
    turns.set(inBlock, turn + 1n);
    const number = (blockHeight << 20n) + turn;
    const { delegation } = action.topics;
    bundle.actions.push({ delegation, number, contract: fromEngine(contract), data });
  }
}

function message(e: unknown) {
  return e instanceof Error ? e.message : typeof e === "object" ? JSON.stringify(e) : String(e);
}
