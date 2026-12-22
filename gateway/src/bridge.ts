// Carries records and tokens between the hub on Stellar and one engine.
//
// Everything can be stopped and repeated at any point. The engine's port takes
// each arrival once and in order, and the hub takes each commit once and pays
// only what a total adds, so the chains themselves say what is still due.
//
// What the engine sent and Stellar has not taken yet waits in `Progress`, saved
// together with how far the engine was read. Each app has its own queue there.

import { setTimeout as sleep } from "node:timers/promises";
import type { rpc } from "@stellar/stellar-sdk";
import { type ContractAddress, type Invocation, toBase58 } from "@thruputchain/client";
import { FlybyApp } from "@flyby/sdk/bindings/flyby_counter.ts";
import { flyby_engine, FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { flyby_engine as token_events } from "@flyby/sdk/bindings/flyby_token.ts";
import type { Commit, ContractEvent } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { type Client, fromEngine, gas, refusal, run, toEngine, type Wallet } from "@flyby/sdk";
import { type Bundle, type CashOut, type HubCalls, Refused } from "./stellar.ts";
import { type EngineEvent, groups, readEvents } from "./tail.ts";

/** An app may keep one arrival waiting this long; the queue behind it is everyone's. */
const RECEIVE_MS = 3000;
const RECEIVE_TRIES = 3;
/** Most engine transactions of one app that go into one on Stellar. */
const MOST_AT_ONCE = 64;
/** Commits without actions are joined while they wait, up to this many records. */
const MOST_JOINED = 8;
/** An app with this many bundles waiting gets no more actions, only its state. */
const MOST_WAITING = 200;

export interface Token {
  stellar: string;
  engine: ContractAddress;
}

/** How far each side has been read, and what was read but not done yet. */
export interface Progress {
  /** First Stellar ledger to read when there is no cursor yet. */
  ledger: number;
  cursor?: string;
  /** Next engine block to read. */
  block: bigint;
  /** One per engine transaction and app, oldest first. */
  bundles: Bundle[];
  cashOuts: CashOut[];
  /** Delegations Stellar wants back. */
  releases: bigint[];
}

export type BridgeEvent =
  | { kind: "arrived"; arrival: bigint; refused?: string }
  | { kind: "credited"; arrival: bigint; player: string; token: string; amount: bigint }
  | { kind: "committed"; app: string; bundle: Bundle; hash: string; withoutActions: boolean }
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
  bundles: Bundle[];
  /** Whether some of it may have landed, or lost its record, without us seeing. */
  unsure: boolean;
  /** How many bundles to try to send as one. */
  size: number;
  /** The record in front that was refused by itself, and how often in a row. */
  refused?: { delegation: bigint; times: number };
  patience: Patience;
  /** Records whose commit Stellar refused, by delegation. */
  held: Map<bigint, Patience>;
}

interface Payment {
  out: CashOut;
  patience: Patience;
}

interface Release {
  patience: Patience;
  asking: boolean;
  /** When the engine first said it does not hold the record. */
  missing?: number;
}

const patience = () => new Patience(1000, 60_000);
const longPatience = () => new Patience(2000, 600_000);

export function startBridge(options: BridgeOptions) {
  const bridge = new Bridge(options);
  const loops = [
    bridge.loop("Stellar to engine", 500, () => bridge.bringIn()),
    bridge.loop("engine to Stellar", 100, () => bridge.collect()),
    bridge.loop("commits", 100, () => bridge.sendCommits()),
    bridge.loop("cash-outs", 100, () => bridge.sendCashOuts()),
    bridge.loop("releases", 100, () => bridge.askReleases()),
    bridge.loop("saving", 5000, async () => bridge.saveChanges()),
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
  private read: Pick<Progress, "ledger" | "cursor" | "block">;
  private readonly queues = new Map<string, Queue>();
  private readonly payments = new Map<string, Payment>();
  private readonly releases = new Map<bigint, Release>();
  private changed = false;

  constructor(options: BridgeOptions) {
    this.o = options;
    const { bundles, cashOuts, releases, ...read } = options.progress;
    this.read = read;
    for (const b of bundles) this.queue(b.app).bundles.push(b);
    for (const out of cashOuts) this.owe(out);
    for (const d of releases) this.wantBack(d);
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

  // Losing a few seconds of what is only `changed` does no harm: what was sent
  // is found to be done, and what was read is read again. What is newly owed is
  // saved along with the position that would no longer lead to it.
  private save() {
    this.changed = false;
    this.o.save({
      ...this.read,
      bundles: [...this.queues.values()].flatMap((q) => q.bundles),
      cashOuts: [...this.payments.values()].map((p) => p.out),
      releases: [...this.releases.keys()],
    });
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
    for (const { topic, value } of page.events) {
      const event = hub.parseEvent(topic, value);
      if (event) await this.take(event);
    }
    if (page.cursor === cursor) return;
    this.read.cursor = page.cursor;
    if (page.events.length) this.save();
    else this.changed = true;
  }

  private async take({ name, data }: ContractEvent) {
    const { port, tokens, report } = this.o;
    if (name === "Delegated") {
      const arrival = data.arrival!;
      const app = toEngine(data.app);
      const [key, state] = [data.key!, data.state!];
      const receive = FlybyPort.v0_1.receive.invocation(port, gas(), {
        arrival,
        engineApp: data.engine_app! as ContractAddress,
        app,
        key,
        state,
        data: data.data!,
      });
      const refuse = FlybyPort.v0_1.refuse.invocation(port, gas(), { arrival, app, key, state });
      await this.arrive(arrival, async () => {
        let refused = await this.offer(receive);
        for (let i = 1; refused === null && i < RECEIVE_TRIES; i++) {
          refused = await this.offer(receive);
        }
        refused ??= "No answer in time";
        if (refused) await this.must(refuse);
        report({ kind: "arrived", arrival, refused: refused || undefined });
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
      this.wantBack(data.delegation!);
    }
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

  /** Offers a record to its app; returns why it was refused, "" if it was taken and
   * null if the app was too busy to say. */
  private async offer(receive: Invocation) {
    const { client, wallet } = this.o;
    try {
      await run(wallet, receive, undefined, RECEIVE_MS);
      return "";
    } catch (e) {
      if (refusal(e)) return message(e);
      // Fails if it is the engine that does not answer. And if the offer lands after
      // all, the port refuses the next step and the arrival is found to be done.
      await client.getChainTip();
      return null;
    }
  }

  private async must(invocation: Invocation) {
    await run(this.o.wallet, invocation);
  }

  private wantBack(delegation: bigint) {
    if (this.releases.has(delegation)) return;
    this.releases.set(delegation, { patience: longPatience(), asking: false });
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
      q = { bundles: [], unsure: true, size: 16, patience: patience(), held: new Map() };
      this.queues.set(app, q);
    }
    return q;
  }

  private owe(out: CashOut) {
    const id = `${out.token} ${toBase58(out.player)} ${out.to}`;
    const old = this.payments.get(id);
    // Totals only grow, so the last one covers every exit before it.
    if (old && old.out.total >= out.total) return;
    this.payments.set(id, { patience: longPatience(), ...old, out });
  }

  /** Reads what the engine sent and puts it in the queues. */
  async collect() {
    const { client, port, tokens, report } = this.o;
    const from = this.read.block;
    const { events, upTo } = await readEvents(client, [port, ...tokens.map((t) => t.engine)], from);
    if (upTo < from) return;
    const bundles = new Map<string, Bundle>();
    const parts = new Map<string, Uint8Array[]>();
    for (const e of events) {
      const token = tokens.find((t) => toBase58(t.engine) === toBase58(e.event.address));
      if (token) {
        const exit = token_events.v0_1.ExitEvent.decode(e.event);
        if (!exit) continue;
        const { to, total } = exit.fields;
        this.owe({ token: token.stellar, player: exit.topics.player, to: fromEngine(to), total });
      } else {
        addToBundle(bundles, parts, e);
      }
    }
    for (const bundle of bundles.values()) {
      const { app, commits, actions } = bundle;
      if (!commits.length) {
        report({ kind: "stuck", what: `actions of ${app}`, why: "sent without a commit" });
        continue;
      }
      const { bundles: q, held } = this.queue(app);
      if (actions.length && q.length >= MOST_WAITING) {
        report({ kind: "stuck", what: `actions of ${app}`, why: "too many are waiting" });
        bundle.actions = [];
      }
      const last = q.at(-1);
      const stuck = last?.commits.some((c) => held.has(c.delegation));
      const joined = last && !stuck && merge([last, bundle]);
      if (joined && !joined.actions.length && joined.commits.length <= MOST_JOINED) {
        q[q.length - 1] = joined;
      } else {
        q.push(bundle);
      }
    }
    this.read.block = upTo + 1n;
    if (events.length) this.save();
    else this.changed = true;
  }

  /** One attempt for each app in turn, so a busy app cannot hold up the others. */
  async sendCommits() {
    for (const [app, q] of this.queues) {
      if (this.stop.signal.aborted) return;
      if (!q.bundles.length || q.patience.waiting) continue;
      try {
        await this.sendOne(app, q);
        q.patience = patience();
      } catch (e) {
        if (this.stop.signal.aborted) return;
        q.unsure = true;
        q.patience.failed();
        this.o.report({ kind: "retrying", what: `commits of ${app}`, why: message(e) });
      }
    }
  }

  /** Sends as much of an app's queue as Stellar takes at once. Whatever it refuses
   * is made smaller until the rest gets through, and a single record it still
   * refuses waits by itself. */
  private async sendOne(app: string, q: Queue) {
    const { report } = this.o;
    if (q.unsure) await this.prune(q);
    const ready = q.bundles
      .filter((b) => !b.commits.some((c) => q.held.get(c.delegation)?.waiting))
      .slice(0, q.size);
    const [bundle] = ready;
    if (!bundle) return;
    const { commits, actions } = bundle;
    const { delegation, number } = commits[0]!;
    if (ready.length > 1 || q.refused?.delegation !== delegation) q.refused = undefined;
    const times = q.refused?.times ?? 0;
    // An action too heavy for Stellar must not hold the state back.
    const bare = actions.length > 0 && times >= 2;
    const whole = merge(ready);
    const why = await this.tryCommit(app, q, ready, bare ? { ...whole, actions: [] } : whole, bare);
    if (!why) return;
    // A record may have been taken back meanwhile; look before blaming the rest.
    q.unsure = true;
    if (ready.length > 1) {
      q.size = Math.ceil(ready.length / 2);
      return;
    }
    if (times < (actions.length ? 2 : 1)) {
      q.refused = { delegation, times: times + 1 };
      return;
    }
    q.refused = undefined;
    if (commits.length > 1) {
      const at = q.bundles.indexOf(bundle);
      if (at < 0) return;
      const halves = groups(commits, Math.ceil(commits.length / 2));
      q.bundles.splice(at, 1, ...halves.map((c) => ({ app, commits: c, actions: [] })));
      // Before either half is sent, or a restart could run the actions with each.
      this.save();
      if (actions.length) report({ kind: "stuck", what: `actions of ${app}`, why });
      return;
    }
    const hold = q.held.get(delegation) ?? longPatience();
    hold.failed();
    q.held.set(delegation, hold);
    // To the back, so that others it shares a later bundle with get their turn.
    q.bundles = [...q.bundles.filter((b) => b !== bundle), bundle];
    report({ kind: "stuck", what: `commit ${number} of ${delegation}`, why });
  }

  /** Returns why Stellar refused the bundle, or nothing when it landed. */
  private async tryCommit(
    app: string,
    q: Queue,
    sent: Bundle[],
    bundle: Bundle,
    withoutActions: boolean,
  ) {
    try {
      const hash = await this.o.calls.commit(bundle, this.stop.signal);
      q.bundles = q.bundles.filter((b) => !sent.includes(b));
      for (const c of bundle.commits) q.held.delete(c.delegation);
      q.refused = undefined;
      q.size = Math.min(Math.max(q.size, sent.length * 2), MOST_AT_ONCE);
      this.changed = true;
      this.o.report({ kind: "committed", app, bundle, hash, withoutActions });
      return "";
    } catch (e) {
      if (e instanceof Refused) return e.message;
      throw e;
    }
  }

  /** Drops what Stellar already has, and what belongs to records it took back. */
  private async prune(q: Queue) {
    const { hub } = this.o.calls;
    const next = merge(q.bundles.slice(0, q.size));
    const done = new Map<bigint, bigint>();
    for (const some of groups(next.commits, 10)) {
      const look = some.map(async ({ key, delegation, number }) => {
        const { result: record } = await hub.record({ app: next.app, key });
        done.set(delegation, record?.delegation === delegation ? record.commits : number);
      });
      await Promise.all(look);
    }
    const due = (c: Commit) => c.number > (done.get(c.delegation) ?? 0n);
    q.bundles = q.bundles
      .map((b) => (b.commits.every(due) ? b : { ...b, commits: b.commits.filter(due) }))
      .filter((b) => b.commits.length);
    for (const d of q.held.keys()) {
      if (!q.bundles.some((b) => b.commits.some((c) => c.delegation === d))) q.held.delete(d);
    }
    q.unsure = false;
    this.changed = true;
  }

  async sendCashOuts() {
    for (const [id, p] of this.payments) {
      if (this.stop.signal.aborted) return;
      if (p.patience.waiting) continue;
      const { out } = p;
      try {
        await this.pay(p);
        if (this.payments.get(id)?.out === out) this.payments.delete(id);
        this.changed = true;
      } catch (e) {
        if (this.stop.signal.aborted) return;
        p.patience.failed();
        this.o.report({ kind: "stuck", what: `cash-out to ${out.to}`, why: message(e) });
      }
    }
  }

  private async pay({ out }: Payment) {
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

/** The newest commit of each record, and every action. */
function merge(bundles: Bundle[]): Bundle {
  const commits = new Map<bigint, Commit>();
  for (const c of bundles.flatMap((b) => b.commits)) {
    if (c.number > (commits.get(c.delegation)?.number ?? 0n)) commits.set(c.delegation, c);
  }
  const actions = bundles.flatMap((b) => b.actions);
  return { app: bundles[0]?.app ?? "", commits: [...commits.values()], actions };
}

function addToBundle(
  bundles: Map<string, Bundle>,
  parts: Map<string, Uint8Array[]>,
  { event, transactionHash }: EngineEvent,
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
    bundle.actions.push({ contract: fromEngine(contract), data });
  }
}

function message(e: unknown) {
  return e instanceof Error ? e.message : typeof e === "object" ? JSON.stringify(e) : String(e);
}
