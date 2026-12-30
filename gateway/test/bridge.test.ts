// The queues between the engine and Stellar, with a pretend hub that refuses,
// fails and loses replies. Needs nothing running.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, mock, test, type TestContext } from "node:test";
import { type ContractAddress, ThruputError, toBase58 } from "@thruputchain/client";
import { StrKey } from "@stellar/stellar-sdk";
import { fromEngine, toEngine } from "@flyby/sdk";
import { FlybyApp } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort, flyby_engine } from "@flyby/sdk/bindings/flyby_port.ts";
import { flyby_engine as token_events, thruput_erc20_if } from "@flyby/sdk/bindings/flyby_token.ts";
import { whyLate } from "../../apps/payouts.ts";
import { type BridgeEvent, type BridgeOptions, type Progress, beganAgain, remembered, restAfter, startBridge } from "../src/bridge.ts";
import { Payments } from "../src/payments.ts";
import { fromText } from "../src/text.ts";
import { Waiting } from "../src/waiting.ts";
import { PretendClock } from "./clock.ts";
import { Books } from "../src/results.ts";
import {
  type Bundle,
  type CashOut,
  type HubCalls,
  NO_TRUSTLINE,
  type Queued,
  OVER_LIMIT,
  PAUSED,
  Refused,
  FULL_OR_FROZEN,
  UNSURE,
  TOO_LITTLE,
} from "../src/stellar.ts";
import type { EngineEvent } from "../src/tail.ts";
import { type Clock, ledgerClock, realClock } from "../src/clock.ts";
import { bothClocks } from "./clocks.ts";
import { asOpen, PretendResults } from "./pretend-results.ts";

/** Lets time pass only when told to. Gives back what sets the computer's clock. */
function stopTime(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  return bothClocks(t);
}

const clock = new PretendClock();

const idIn = (key: Uint8Array) => key[0]! + 256 * (key[1] ?? 0);

/** Holds to the hub's rules: each commit follows the last, all of a bundle or nothing,
 * an app's actions run in order and once, only while it has a record here, and totals
 * only grow. */
class PretendHub {
  records = new Map<string, { delegation: bigint; commits: bigint }>();
  ran: string[] = [];
  last = new Map<string, bigint>();
  paid = new Map<string, bigint>();
  /** The most that was signed for each, which anyone may send. */
  signed = new Map<string, bigint>();
  /** Why it will not take a call, if so. */
  refuses: (b: Bundle) => string | false = () => false;
  refusesPayment: (out: CashOut) => boolean = () => false;
  /** What happens to a call on its way: it may fail before landing, or after, or land
   * only once the next try has begun. */
  trouble: () => "before" | "after" | "late" | undefined = () => undefined;
  late: (() => void)[] = [];
  /** The ledger its answers are from. */
  ledger = 1;
  behind = false;
  /** How many more times its network is to say that it isn't there. */
  lacks = 0;
  /** The ledger a server that is behind answers from. */
  behindAt = 0;
  /** Records its events are still to tell of. */
  delegated: bigint[] = [];
  /** Rollbacks its events are still to tell of, and whether they lag its records. */
  rollbacks: bigint[] = [];
  /** What it says itself of records that were taken back. */
  takenBack = new Set<bigint>();
  silent = false;
  /** How long a call takes. */
  delay = 1;
  /** What was sent before the start. */
  settled = async () => 0;
  /** What a commit costs. */
  fee = 0n;
  /** How much its limit still lets go, and whether its owner paused it. */
  room?: bigint;
  isLimited = (_token: string) => this.room !== undefined;
  paused = false;
  cashOutsAsked = 0;

  give(app: string, delegation: bigint) {
    this.records.set(`${app}/${delegation}`, { delegation, commits: 0n });
  }

  calls: HubCalls = {
    operator: 1,
    atOnce: () => 1,
    hub: {
      record: async ({ app, key }: any) => {
        const found = this.records.get(`${app}/${idIn(key)}`);
        const result = this.behind ? undefined : found && { ...found, operator: 1 };
        for (const change of this.late.splice(0)) {
          try {
            change();
          } catch (e) {
            // Stellar takes it and it fails, as another came first.
            if (!(e instanceof Refused)) throw e;
          }
        }
        return { result, simulation: { latestLedger: this.behind ? this.behindAt : this.ledger } };
      },
      held: async ({ app }: any) => ({ result: { records: 0, action: this.last.get(app) ?? 0n }, simulation: { latestLedger: this.behind ? this.behindAt : this.ledger } }),
      taken_back: async ({ delegation }: any) => ({ result: this.takenBack.has(delegation), simulation: { latestLedger: this.ledger } }),
      paid: async ({ to }: any) => ({ result: this.paid.get(to) ?? 0n }),
      // An hour and half an hour until they are over.
      paused: async () => ({ result: { until: 20_720 }, simulation: { latestLedger: 20_000 } }),
      limit: async ({ token }: any) => ({ result: this.isLimited(token) ? { day: 20_360 - 17_280 } : null, simulation: { latestLedger: 20_000 } }),
      spec: { eventTopicFilter: () => [] },
      options: { contractId: "hub" },
      parseEvent: ([name]: string[], delegation: bigint) =>
        name === "Delegated"
          ? { name, data: { arrival: delegation, engine_app: new Uint8Array(32), app: "a", key: Buffer.from([Number(delegation)]), state: Buffer.alloc(8), data: Buffer.alloc(0) } }
          : { name, data: { delegation, app: "a", key: Buffer.from([Number(delegation)]) } },
    } as unknown as HubCalls["hub"],
    commit: async (b) => {
      const { hash, ledger } = await this.land(() => {
        for (const c of b.commits) {
          const record = this.records.get(`${b.app}/${idIn(c.key)}`);
          if (record?.delegation !== c.delegation || record.commits !== c.after || c.number <= c.after) {
            throw new Refused("WrongCommit");
          }
        }
        const known = [...this.records.keys()].some((id) => id.startsWith(`${b.app}/`));
        if (!b.commits.length && !known) throw new Refused("NotDelegated");
        const why = this.refuses(b);
        if (why) throw new Refused(why);
        for (const c of b.commits) {
          if (c.release) this.records.delete(`${b.app}/${idIn(c.key)}`);
          else this.records.get(`${b.app}/${idIn(c.key)}`)!.commits = c.number;
        }
        for (const a of b.actions) {
          if (a.number <= (this.last.get(b.app) ?? 0n)) continue;
          this.last.set(b.app, a.number);
          this.ran.push(Buffer.from(a.data).toString());
        }
      });
      return { hash, fee: this.fee, ledger };
    },
    cashOut: async (out) => {
      this.cashOutsAsked++;
      this.signed.set(out.to, out.total);
      let paid = 0n;
      const { hash, ledger } = await this.land(() => {
        const before = this.paid.get(out.to) ?? 0n;
        const refuse = (code: number) => { throw new Refused(`HostError: Error(Contract, #${code})`); };
        if (this.paused) refuse(PAUSED);
        if (this.refusesPayment(out)) throw new Refused("no trustline");
        if (out.total <= before) throw new Refused("NothingDue");
        if (this.room === 0n) refuse(OVER_LIMIT);
        paid = out.total - before;
        if (this.room !== undefined) {
          if (paid > this.room) paid = this.room;
          this.room -= paid;
        }
        this.paid.set(out.to, before + paid);
      });
      return { hash, fee: 0n, ledger, paid };
    },
  };

  /** The app takes its record back, at the last state Stellar has. */
  rollBack(app: string, delegation: bigint) {
    this.records.delete(`${app}/${delegation}`);
    this.rollbacks.push(delegation);
    this.takenBack.add(delegation);
  }

  getEvents = async () => {
    if (this.silent) return { events: [], cursor: "0" };
    const told = (name: string, of: bigint[]) => of.splice(0).map((value) => ({ topic: [name], value, ledger: this.ledger }));
    const events = [...told("Delegated", this.delegated), ...told("RolledBack", this.rollbacks)];
    return { events, cursor: `${(BigInt(this.ledger + 1) << 32n) - 1n}-4294967295` };
  };

  private async land(change: () => void) {
    await clock.sleep(this.delay);
    const trouble = this.trouble();
    if (trouble === "late") {
      this.late.push(change);
      throw new Error("no answer yet");
    }
    if (trouble === "before") throw new Error("lost on the way");
    change();
    if (trouble === "after") throw new Error("reply lost");
    return { hash: "hash", ledger: ++this.ledger };
  }
}

let turn = 0n;
const bundle = (app: string, delegation: bigint, number: bigint, action?: string): Queued => ({
  app,
  commits: [
    {
      key: Buffer.from([Number(delegation & 255n), ...(delegation > 255n ? [Number((delegation >> 8n) & 255n)] : [])]),
      delegation,
      number,
      state: Buffer.alloc(8),
      release: false,
    },
  ],
  actions: action ? [{ delegation, number: ++turn, contract: app, data: Buffer.from(action) }] : [],
});
const together = (...bundles: Queued[]): Queued => ({
  app: bundles[0]!.app,
  commits: bundles.flatMap((b) => b.commits),
  actions: bundles.flatMap((b) => b.actions),
});
const cashOut = (to: string, total: bigint, amount = total): CashOut => ({
  token: "xlm",
  player: new Uint8Array(32),
  to,
  total,
  amount,
});

const APP = toEngine(StrKey.encodeContract(Buffer.alloc(32, 7)));
const app = fromEngine(APP);
const address = (n: number) => toEngine(StrKey.encodeContract(Buffer.alloc(32, n)));

const XLM = { stellar: "xlm", engine: new Uint8Array(32).fill(3) as ContractAddress };

/** What the engine tells: one transaction with a commit of each record. */
class PretendEngine {
  getChainTip = async () => ({});
  getBlockByHeight = async () => ({ storageHash: new Uint8Array(32) });
  tip = 1n;
  /** No block has followed the last one yet. */
  newest = false;
  #events: { blockHeight: bigint }[] = [];

  commit(records: bigint[], number: bigint, actions: string[] = [], state = Buffer.alloc(8), block = this.tip + 1n, from = APP, about = records[0]) {
    this.tip = block;
    const transactionHash = new Uint8Array(32);
    new DataView(transactionHash.buffer).setBigUint64(0, BigInt(this.#events.length));
    const add = (event: object) =>
      this.#events.push({ blockHeight: this.tip, transactionHash, event } as { blockHeight: bigint });
    for (const d of records) {
      add({ commit: { topics: { delegation: d }, fields: { ...bundle("", d, number).commits[0], state, app: from } } });
    }
    for (const a of actions) {
      add({ action: { topics: { delegation: about }, fields: { app: from, contract: APP, data: Buffer.from(a) } } });
    }
  }

  release(record: bigint, number: bigint, from = APP) {
    this.commit([record], number, [], undefined, undefined, from);
    (this.#events.at(-1) as any).event.commit.fields.release = true;
  }

  /** What was cashed out in all, by account. */
  exits = new Map<string, bigint>();
  /** A cash-out, whose tokens are gone from the session. */
  exit(to: string, amount: bigint) {
    const total = (this.exits.get(to) ?? 0n) + amount;
    this.exits.set(to, total);
    this.tip++;
    this.#events.push({ blockHeight: this.tip, transactionHash: new Uint8Array(32), event: { address: XLM.engine, exit: { topics: { player: new Uint8Array(32) }, fields: { to: toEngine(to), total, amount } } } } as { blockHeight: bigint });
  }

  /** Fifty at a time, as the real one. */
  getEvents = async ({ cursor, start }: any) => {
    const from = cursor ? Number(cursor) : this.#index(start.anchor.blockHeight);
    const events = this.#events.slice(from, from + 50);
    const next = from + events.length;
    return {
      events,
      latestIndexedBlockHeight: this.tip + (this.newest ? 0n : 1n),
      nextCursor: next < this.#events.length ? String(next) : null,
    };
  };

  #index(block: bigint) {
    const at = this.#events.findIndex((e) => e.blockHeight >= block);
    return at < 0 ? this.#events.length : at;
  }
}
// The pretend events are already what these would make of real ones.
const { StateEvent, CommitEvent, ActionEvent } = flyby_engine.v0_1 as Record<string, any>;
StateEvent.decode = () => null;
CommitEvent.decode = (e: any) => e.commit ?? null;
ActionEvent.decode = (e: any) => e.action ?? null;
(token_events.v0_1.ExitEvent as any).decode = (e: any) => e.exit ?? null;

const dir = mkdtempSync(join(tmpdir(), "flyby-"));
after(() => rmSync(dir, { recursive: true }));
let files = 0;

const openPayments = (file: string, most?: number) => new Payments(file, most, realClock);

/** A file with these payments in it. */
function owing(outs: CashOut[]) {
  const file = join(dir, `${files++}.db`);
  const payments = openPayments(file);
  payments.owe(outs);
  payments.close();
  return file;
}

function waiting(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = db.prepare("SELECT recipient FROM payment").all();
  db.close();
  return rows.map((r) => r.recipient);
}

function open(
  hub: PretendHub,
  work: Partial<Progress>,
  engine = new PretendEngine(),
  wallet = {},
  file = owing([]),
  held = () => false,
  isFull = () => false,
  tokens: (typeof XLM)[] = [],
  books?: Books,
  appFees?: bigint,
  missed?: BridgeOptions["missed"],
  tip?: bigint,
) {
  const payments = new Payments(file, undefined, clock);
  const events: BridgeEvent[] = [];
  const saved = { current: undefined as Progress | undefined, times: 0, fails: false };
  const progress: Progress = {
    ledger: 1,
    block: 1n,
    bundles: [],
    offers: [],
    releases: [],
    takenBack: [],
    delegated: 2n ** 60n,
    ...work,
  };
  const bridge = startBridge({
    clock,
    held,
    isFull,
    settled: () => hub.settled(),
    appFees,
    missed,
    stellar: { getEvents: hub.getEvents, getHealth: async () => ({ latestLedger: hub.ledger }), getLedgerEntries: async () => ({ latestLedger: hub.ledger, entries: hub.lacks-- > 0 ? [] : [{}] }) } as never,
    client: engine as never,
    calls: hub.calls,
    wallet: wallet as never,
    port: new Uint8Array(32) as ContractAddress,
    tokens,
    progress,
    payments,
    books: books && asOpen(books, () => books.height),
    tip,
    save: (p: Progress) => {
      if (saved.fails) throw new Error("disk full");
      saved.current = structuredClone(p);
      saved.times++;
    },
    report: (e: BridgeEvent) => events.push(e),
    onClosed: () => events.push({ kind: "note", why: "closed" }),
  });
  const stop = async () => {
    await bridge.stop();
    payments.close();
  };
  return { events, saved, stop, payments, health: bridge.health, late: bridge.late, closed: bridge.closed, shut: bridge.shut, clearPaid: bridge.clearPaid };
}

/** Does it again and again until what it returns is called. */
function every(ms: number, step: () => void) {
  const over = new AbortController();
  void (async () => {
    for (; !over.signal.aborted; step()) await clock.sleep(ms, over.signal);
  })().catch(() => {});
  return () => over.abort();
}

async function until(what: string, met: () => boolean, seconds = 10) {
  for (const end = clock.now() + seconds * 1000; !met(); await clock.sleep(10)) {
    if (clock.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

test("a record Stellar will not take holds up nobody else", async () => {
  const hub = new PretendHub();
  for (let d = 1n; d <= 9n; d++) hub.give("a", d);
  hub.give("b", 1n);
  hub.refuses = (b) => b.commits.some((c) => c.delegation === 3n) && "app trapped";
  const bundles = [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n].map((d) => bundle("a", d, 1n, `a${d}`));
  bundles.push(bundle("b", 1n, 1n, "b1"));
  // The bad record shares one with good ones, which must be freed from it.
  bundles.push(together(bundle("a", 8n, 2n), bundle("a", 3n, 2n, "a10"), bundle("a", 9n, 2n)));
  const b = open(hub, { bundles });
  const at = (id: string) => hub.records.get(id)!.commits;
  await until("the others", () => at("a/8") === 2n && at("a/9") === 2n && at("b/1") === 1n, 20);
  const all = ["a1", "a2", "a4", "a5", "a6", "a7", "a8", "a9"];
  const ofA = () => hub.ran.filter((name) => name !== "b1");
  await until("their actions", () => ofA().length === all.length && hub.ran.length > all.length, 20);
  assert.deepEqual(ofA(), all);
  assert.equal(at("a/3"), 0n);
  assert(b.events.some((e) => e.kind === "stuck" && e.what === "commit 1 of 3"));
  hub.refuses = () => false;
  await until("the record once its app takes it", () => at("a/3") === 2n, 20);
  await b.stop();
  // Its first action is older than one that has run by now; its second is not.
  assert.deepEqual(ofA(), [...all, "a10"]);
  assert(b.events.some((e) => e.kind === "stuck" && e.why === "a later one has run"));
  assert.deepEqual(b.saved.current?.bundles, []);
});

test("an action too heavy for Stellar holds back neither the state nor other actions", async () => {
  const hub = new PretendHub();
  hub.give("a", 1n);
  hub.refuses = (b) => b.actions.some((a) => Buffer.from(a.data).toString() === "heavy") && "too much work";
  const bundles = ["first", "heavy", "second", "third"].map((name, i) => bundle("a", 1n, BigInt(i + 1), name));
  // Two that one transaction asked for.
  bundles[2]!.actions.unshift(...bundle("a", 1n, 1n, "heavy").actions);
  bundles.forEach((b) => b.actions.forEach((a) => (a.number = ++turn)));
  const b = open(hub, { bundles });
  await until("the others", () => hub.ran.length === 3, 30);
  await b.stop();
  assert.equal(hub.records.get("a/1")!.commits, 4n);
  assert.deepEqual(hub.ran, ["first", "second", "third"]);
  const dropped = b.events.filter((e) => e.kind === "stuck" && e.what.startsWith("action "));
  assert.equal(dropped.length, 2);
  assert.deepEqual(b.saved.current?.bundles, []);
});

test("an action goes with its own record when that was taken back", async () => {
  const hub = new PretendHub();
  hub.give("a", 2n);
  hub.rollBack("a", 1n);
  const both = together(bundle("a", 1n, 1n, "prize"), bundle("a", 2n, 1n, "other"));
  const b = open(hub, { bundles: [both, bundle("a", 2n, 2n, "last")] });
  await until("the others", () => hub.ran.length === 2);
  await b.stop();
  assert.deepEqual(hub.ran, ["other", "last"]);
  assert.equal(b.events.filter((e) => e.kind === "stuck").length, 1);
});

test("nothing is sent from a block that a kill could still undo", async () => {
  const hub = new PretendHub();
  hub.give(app, 1n);
  const engine = new PretendEngine();
  engine.commit([1n], 1n, ["first"]);
  engine.commit([1n], 2n, ["second"]);
  engine.newest = true;
  const b = open(hub, {}, engine);
  await until("the first", () => hub.ran.length === 1);
  await clock.sleep(500);
  assert.deepEqual(hub.ran, ["first"]);
  engine.newest = false;
  await until("the second", () => hub.ran.length === 2);
  await b.stop();
});

test("starting again from an old save repeats no action", async () => {
  const hub = new PretendHub();
  hub.give(app, 1n);
  hub.give(app, 2n);
  const engine = new PretendEngine();
  // Two transactions in one block, as the engine does.
  engine.commit([1n], 1n, ["a", "b"]);
  engine.commit([2n], 1n, ["c"], undefined, engine.tip);
  engine.commit([1n], 2n, ["d"]);
  const all = ["a", "b", "c", "d"];
  const first = open(hub, {}, engine);
  await until("all of them", () => hub.ran.length === all.length);
  await first.stop();
  engine.commit([1n], 3n, ["e"]);
  const again = open(hub, {}, engine);
  await until("the new one", () => hub.ran.length > all.length);
  await again.stop();
  assert.deepEqual(hub.ran, [...all, "e"]);
});

test("commits of a record taken back are dropped, and the rest go through", async () => {
  const hub = new PretendHub();
  hub.give("a", 2n);
  const gone = bundle("a", 1n, 4n);
  const b = open(hub, {
    bundles: [gone, together(bundle("a", 1n, 5n), bundle("a", 2n, 1n))],
  });
  await until("the other", () => hub.records.get("a/2")!.commits === 1n);
  await b.stop();
  assert.deepEqual(b.saved.current?.bundles, []);
  assert(!b.events.some((e) => e.kind === "stuck"));
});

test("a refused payment waits, is not forgotten, and stops no other", async () => {
  const hub = new PretendHub();
  hub.refusesPayment = (out) => out.to === "closed";
  const file = owing([cashOut("closed", 5n), cashOut("open", 7n)]);
  const first = open(hub, {}, undefined, {}, file);
  await until("the open one", () => hub.paid.get("open") === 7n);
  await first.stop();
  assert.deepEqual(waiting(file), ["closed"]);
  hub.refusesPayment = () => false;
  const second = open(hub, {}, undefined, {}, file);
  await until("the one that was closed", () => hub.paid.get("closed") === 5n);
  await second.stop();
  assert.deepEqual(waiting(file), []);
});

for (const atOnce of [1, 4]) test(`lost replies and restarts repeat nothing and lose nothing, with ${atOnce} at once`, async () => {
  const hub = new PretendHub();
  hub.calls.atOnce = () => atOnce;
  const bundles: Queued[] = [];
  const wanted: string[] = [];
  for (const app of ["a", "b", "c"]) {
    for (let d = 1n; d <= 5n; d++) hub.give(app, d);
    for (let n = 1n; n <= 200n; n++) {
      wanted.push(`${app}${n}`);
      bundles.push(bundle(app, (n % 5n) + 1n, n, `${app}${n}`));
    }
    // The first goes home, which must not come before its actions.
    const home = bundle(app, 1n, 201n);
    home.commits[0]!.release = true;
    bundles.push(home);
  }
  let i = 0;
  hub.trouble = () => (["before", undefined, "after", undefined, "late", undefined, "after"] as const)[i++ % 7];
  let progress: Partial<Progress> = { bundles };
  const file = owing([cashOut("x", 3n), cashOut("y", 4n)]);
  for (let left = 1, runs = 0; left > 0; runs++) {
    assert(runs < 60, "it does not get done");
    const b = open(hub, progress, undefined, {}, file);
    await clock.sleep(400);
    await b.stop();
    progress = b.saved.current ?? progress;
    left = progress.bundles!.length + waiting(file).length;
  }
  for (const app of ["a", "b", "c"]) assert.deepEqual(hub.ran.filter((name) => name.startsWith(app)), wanted.filter((name) => name.startsWith(app)));
  assert.equal(hub.records.size, 12);
  for (const { commits } of hub.records.values()) assert(commits >= 196n);
  assert.deepEqual([...hub.paid].sort(), [["x", 3n], ["y", 4n]]);
});

/** Tells which bundles are on their way at each moment one more is sent. */
function watch(hub: PretendHub) {
  const under: Bundle[] = [];
  const seen: Bundle[][] = [];
  const { commit } = hub.calls;
  hub.calls.commit = async (b) => {
    under.push(b);
    seen.push([...under]);
    try {
      return await commit(b);
    } finally {
      under.splice(under.indexOf(b), 1);
    }
  };
  return seen;
}

test("as many apps commit at once as there are accounts, and each one after the other", async () => {
  const hub = new PretendHub();
  hub.delay = 50;
  hub.calls.atOnce = () => 3;
  const seen = watch(hub);
  const apps = ["a", "b", "c", "d", "e"];
  const engine = new PretendEngine();
  const bundles = apps.flatMap((app) => {
    hub.give(app, 1n);
    // More than go into one.
    return Array.from({ length: 100 }, (_, n) => bundle(app, 1n, BigInt(n + 1), `${app}${n}`));
  });
  const b = open(hub, { bundles }, engine);
  await until("all of them", () => hub.ran.length === 500);
  await b.stop();
  assert.equal(Math.max(...seen.map((s) => s.length)), 3);
  for (const s of seen) assert.equal(new Set(s.map((b) => b.app)).size, s.length);
  for (const app of apps) assert.deepEqual(hub.ran.filter((name) => name.startsWith(app)), Array.from({ length: 100 }, (_, n) => `${app}${n}`));
});

for (const lost of ["after", "late"] as const) test(`eight apps commit side by side in their own order, though ${lost === "after" ? "one answer never comes" : "one lands only when it is tried again"}`, async () => {
  const hub = new PretendHub();
  hub.delay = 50;
  hub.calls.atOnce = () => 8;
  const seen = watch(hub);
  let sent = 0;
  hub.trouble = () => (++sent === 5 ? lost : undefined);
  const apps = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const bundles = apps.flatMap((app) => {
    hub.give(app, 1n);
    // More than go into one, and the last lets the record go home.
    const all = Array.from({ length: 100 }, (_, n) => bundle(app, 1n, BigInt(n + 1), `${app}${n}`));
    all.at(-1)!.commits[0]!.release = true;
    return all;
  });
  const b = open(hub, { bundles });
  await until("all of them", () => hub.records.size === 0);
  await b.stop();
  assert.deepEqual(seen[7]!.map((s) => s.app).sort(), apps);
  assert.equal(Math.max(...seen.map((s) => s.length)), 8);
  for (const s of seen) assert.equal(new Set(s.map((b) => b.app)).size, s.length);
  for (const app of apps) assert.deepEqual(hub.ran.filter((name) => name.startsWith(app)), Array.from({ length: 100 }, (_, n) => `${app}${n}`));
  assert.equal(b.saved.current!.bundles.length, 0);
});

test("two apps whose actions call one contract take turns, and others go beside them", async () => {
  const hub = new PretendHub();
  hub.delay = 50;
  hub.calls.atOnce = () => 3;
  const seen = watch(hub);
  const bundles = ["a", "b", "c"].map((app) => {
    hub.give(app, 1n);
    const b = bundle(app, 1n, 1n, app);
    if (app !== "c") b.actions[0]!.contract = "shared";
    return b;
  });
  const b = open(hub, { bundles });
  await until("all of them", () => hub.ran.length === 3);
  await b.stop();
  assert.equal(Math.max(...seen.map((s) => s.length)), 2);
  for (const s of seen) assert(s.filter((b) => b.app !== "c").length <= 1);
});

/** `count` bundles of an app, each with an action on every one of these contracts. */
const acts = (hub: PretendHub, app: string, contracts: string[], count: number) => {
  hub.give(app, 1n);
  return Array.from({ length: count }, (_, n): Queued => ({
    ...bundle(app, 1n, BigInt(n + 1)),
    actions: contracts.map((contract) => ({ delegation: 1n, number: ++turn, contract, data: Buffer.from(`${app}${n}`) })),
  }));
};

for (const [what, leaves, others] of [["two contracts", false, 0], ["a contract that a busy one with releases calls too", true, 0], ["the same beside two more", true, 2]] as const) {
  test(`an app that acts on ${what} gets its turn beside apps that never stop`, async () => {
    const hub = new PretendHub();
    hub.calls.atOnce = () => 8;
    const order: string[] = [];
    const { commit } = hub.calls;
    hub.calls.commit = async (b, ...rest) => {
      order.push(b.app);
      await clock.sleep(b.app === "y" && !leaves ? 130 : 100);
      return commit(b, ...rest);
    };
    const busy = [...acts(hub, "x", ["one"], leaves ? 250 : 900), ...acts(hub, "y", ["two"], 900), ...Array.from({ length: others }, (_, i) => acts(hub, `z${i}`, [`z${i}`], 900)).flat()];
    // Another record of it goes home each time.
    if (leaves) for (const [i, b] of busy.slice(0, 250).entries()) {
      const delegation = BigInt(i + 2);
      hub.give("x", delegation);
      b.commits.push({ ...b.commits[0]!, key: Buffer.from([i + 2]), delegation, number: 1n, release: true });
    }
    const b = open(hub, { bundles: [...busy, ...acts(hub, "v", leaves ? ["one"] : ["one", "two"], 200)] });
    await until("its third turn", () => order.filter((app) => app === "v").length === 3);
    await b.stop();
    const first = order.indexOf("v");
    // Every other turn goes to releases, so one app has two of three here.
    const turns = leaves ? 3 : 2;
    assert(first <= turns * (2 + others), `it was number ${first}`);
    assert(order.lastIndexOf("v") <= 3 * turns * (2 + others), `its third turn was number ${order.lastIndexOf("v")}`);
  });
}

test("an action that comes in while its app is looked at does not go beside another on its contract", async () => {
  const hub = new PretendHub();
  hub.delay = 300;
  hub.calls.atOnce = () => 2;
  const seen = watch(hub);
  // What the engine sends acts on `app`, whoever sends it.
  const from = address(5);
  const late = fromEngine(from);
  for (const one of [late, "other"]) hub.give(one, 1n);
  const engine = new PretendEngine();
  const { record } = hub.calls.hub;
  let isFirst = true;
  hub.calls.hub.record = (async (of: { app: string }) => {
    if (of.app === late && isFirst) {
      isFirst = false;
      engine.commit([1n], 2n, ["mine"], undefined, undefined, from);
      await clock.sleep(250);
    }
    return record(of as never);
  }) as never;
  const other = bundle("other", 1n, 1n, "theirs");
  other.actions[0]!.contract = app;
  const b = open(hub, { bundles: [bundle(late, 1n, 1n), other] }, engine);
  await until("both", () => hub.ran.length === 2);
  await b.stop();
  assert(seen.some((s) => s.length === 2));
  for (const s of seen) assert(s.filter((b) => b.actions.length).length <= 1);
});

for (const leaves of [true, false]) test(`a ${leaves ? "release" : "commit"} does not go beside an action on its app, whose code it runs`, async () => {
  const hub = new PretendHub();
  hub.delay = 50;
  hub.calls.atOnce = () => 2;
  const seen = watch(hub);
  const [action] = acts(hub, "a", ["b"], 1);
  hub.give("b", 1n);
  const release = bundle("b", 1n, 1n);
  release.commits[0]!.release = leaves;
  const b = open(hub, { bundles: [action!, release] });
  await until("both", () => hub.ran.length === 1 && hub.records.get("b/1")?.commits !== 0n);
  await b.stop();
  assert.deepEqual(seen.map((s) => s.length), [1, 1]);
});

/** Whatever is on its way lands together every five seconds. `fails` says which of it fails there and costs a fee, by the apps it is with. */
function inLedgers(hub: PretendHub, fails: (b: Bundle, apps: string[]) => boolean, why = "Transaction failed") {
  const { commit } = hub.calls;
  const ledgers = new Map<number, string[]>();
  const failed: number[] = [];
  hub.calls.commit = async (b, ...rest) => {
    const ledger = Math.floor(clock.now() / 5000) + 1;
    const apps = ledgers.get(ledger) ?? [];
    ledgers.set(ledger, apps);
    apps.push(b.app);
    await clock.sleep(ledger * 5000 - clock.now());
    if (fails(b, apps)) {
      failed.push(apps.length);
      throw Object.assign(new Refused(why), { fee: 100n });
    }
    return commit(b, ...rest);
  };
  return { ledgers, failed };
}

test("actions that write to one contract through others are all done, though Stellar fails those beside the first", async () => {
  const hub = new PretendHub();
  hub.calls.atOnce = () => 4;
  const { ledgers, failed } = inLedgers(hub, (b, apps) => b.actions.length > 0 && apps.some((other) => other < b.app));
  const bundles = [...acts(hub, "a", ["a"], 1000), ...["b", "c", "d"].flatMap((app) => acts(hub, app, [app], 3))];
  const b = open(hub, { bundles });
  await until("all of them", () => hub.ran.length === 1009, 600);
  await b.stop();
  assert.equal(Math.max(...[...ledgers.values()].map((apps) => apps.length)), 4);
  assert(failed.length > 0 && failed.every((apps) => apps > 1));
  assert.deepEqual(b.events.filter((e) => e.kind === "stuck"), []);
});

test("an action is given up only after it failed with nothing beside it, and the others go on", async () => {
  const hub = new PretendHub();
  hub.calls.atOnce = () => 4;
  const { failed } = inLedgers(hub, (b) => b.app === "bad" && b.actions.length > 0);
  const b = open(hub, { bundles: [...acts(hub, "a", ["a"], 3000), ...acts(hub, "bad", ["bad"], 1)] });
  await until("the end of it", () => b.events.some((e) => e.kind === "stuck"), 600);
  const before = hub.ran.length;
  await until("more of the other", () => hub.ran.length > before, 100);
  await b.stop();
  assert.deepEqual(b.events.flatMap((e) => (e.kind === "stuck" ? e.what.replace(/\d+/, "N") : [])), ["action N of bad"]);
  assert(failed.slice(-2).every((apps) => apps === 1), `it was one of ${failed}`);
  assert.equal(hub.records.get("bad/1")!.commits, 1n);
});

test("whoever acts on a contract waits for a server that has the last action on it", async () => {
  const hub = new PretendHub();
  hub.calls.atOnce = () => 2;
  const asked = new Map<string, number>();
  const { commit } = hub.calls;
  hub.calls.commit = async (b, signal, since = 0) => (asked.set(b.app, since), commit(b, signal, since));
  hub.ledger = 40;
  const b = open(hub, { bundles: [...acts(hub, "a", ["shared"], 1), ...acts(hub, "b", ["shared"], 1), ...acts(hub, "c", ["own"], 1)] });
  await until("all of them", () => hub.ran.length === 3);
  await b.stop();
  assert(asked.get("b")! > 40, `b asked for ${asked.get("b")}`);
  assert.deepEqual([asked.get("a"), asked.get("c")], [0, 0]);
});

test("nothing is sent before what was on its way at the last stop has landed, nor on a state from before it", async () => {
  const hub = new PretendHub();
  hub.give("a", 1n);
  hub.ledger = 30;
  let landed = (_ledger: number) => {};
  hub.settled = () => new Promise((done) => (landed = done));
  const since: number[] = [];
  const { commit } = hub.calls;
  hub.calls.commit = async (b, signal, from = 0) => (since.push(from), commit(b, signal, from));
  const engine = new PretendEngine();
  const b = open(hub, { bundles: [bundle("a", 1n, 1n, "once"), bundle("a", 1n, 2n, "then")] }, engine);
  await clock.sleep(5000);
  assert.deepEqual(since, []);
  // It lands now, and a server that has not seen that is not believed.
  hub.records.get("a/1")!.commits = 1n;
  hub.last.set("a", turn - 1n);
  landed(35);
  await until("a server that is behind", () => b.events.some((e) => e.kind === "retrying" && /is behind/.test(e.why)));
  assert.deepEqual(since, []);
  hub.ledger = 35;
  await until("the rest", () => hub.ran.length === 1);
  await b.stop();
  assert.deepEqual([hub.ran, since], [["then"], [35]]);
});

test("an app that had nothing to send has not waited, however many others are busy", async () => {
  const hub = new PretendHub();
  hub.calls.atOnce = () => 8;
  hub.delay = 10_000;
  const engine = new PretendEngine();
  hub.give(app, 1n);
  const busy = Array.from({ length: 9 }, (_, i) => acts(hub, `z${i}`, [`z${i}`], 600)).flat();
  engine.commit([1n], 1n);
  const b = open(hub, { bundles: busy }, engine);
  const has = (n: bigint) => () => hub.records.get(`${app}/1`)!.commits === n;
  await until("its first", has(1n), 60);
  await clock.sleep(40_000);
  engine.commit([1n], 2n);
  let most = 0;
  await until("its next", () => (most = Math.max(most, b.health().longest), has(2n)()), 60);
  await b.stop();
  assert(b.saved.current!.bundles.length > 8, "the others stopped");
  assert(most < 30, `it is said to have waited ${most} s`);
});

for (const isRefused of [false, true]) test(`thousands of ${isRefused ? "refused ones" : "bundles"} that wait are not gone through again and again`, async () => {
  const hub = new PretendHub();
  hub.calls.atOnce = () => 8;
  let read = 0;
  const bundles = ["a", "b", "c", "d"].flatMap((app) => acts(hub, app, [app], 1000));
  for (const b of bundles) {
    const { actions } = b;
    Object.defineProperty(b, "actions", { enumerable: true, get: () => (read++, actions) });
  }
  // Either no answer comes, or a record is set aside with all that waits for it.
  hub.trouble = () => (isRefused ? undefined : "before");
  hub.refuses = () => "app trapped";
  const b = open(hub, { bundles });
  await until("it to wait", () => (isRefused ? b.health().refused === 4 : b.events.length > 20), 600);
  read = 0;
  await clock.sleep(10_000);
  const seconds = 10;
  await b.stop();
  assert(read < 40 * seconds * bundles.length, `each was read ${read / bundles.length / seconds} times a second`);
});

test("the link's health tells how long one app has waited while others land", async () => {
  const hub = new PretendHub();
  hub.calls.atOnce = () => 8;
  hub.delay = 100;
  const { commit } = hub.calls;
  hub.calls.commit = async (b, ...rest) => {
    if (b.app === "b") throw new Error("lost on the way");
    return commit(b, ...rest);
  };
  const b = open(hub, { bundles: [...acts(hub, "a", ["a"], 1000), ...acts(hub, "b", ["b"], 1)] });
  await clock.sleep(1500);
  const { seconds, longest } = b.health();
  const late = [1, 2].map(b.late);
  await b.stop();
  assert.deepEqual([seconds, longest, late], [0, 2, [["b"], []]]);
});

test("an app that is forgotten doesn't make it look as if commits land again", async () => {
  const hub = new PretendHub();
  hub.ledger = 1000;
  hub.settled = async () => hub.ledger;
  hub.calls.commit = async () => { throw new Error("lost on the way"); };
  const b = open(hub, { bundles: [...acts(hub, "a", ["a"], 1), ...acts(hub, "b", ["b"], 1)] });
  await clock.sleep(60_000);
  assert(b.health().seconds >= 59);
  hub.rollBack("a", 1n);
  await until("it to be gone", () => b.health().waiting === 1, 700);
  await clock.sleep(3000);
  const { seconds } = b.health();
  await b.stop();
  assert(seconds >= 62, `${seconds}`);
});

test("a lost reply repeats no action while other records are held", async () => {
  const hub = new PretendHub();
  for (const d of [1n, 2n, 3n]) hub.give(app, d);
  hub.refuses = (b) => b.commits.some((c) => c.delegation < 3n) && "app trapped";
  const engine = new PretendEngine();
  const b = open(hub, { bundles: [bundle(app, 1n, 1n), bundle(app, 2n, 1n)] }, engine);
  await until("both to be held", () => b.events.filter((e) => e.kind === "stuck").length >= 2);
  let lost = 0;
  hub.trouble = () => (lost++ ? undefined : "after");
  engine.commit([3n], 1n, ["first"]);
  await until("the lost reply", () => lost > 0);
  engine.commit([3n], 2n, ["second"]);
  await until("the second", () => hub.records.get(`${app}/3`)!.commits === 2n);
  await b.stop();
  assert.equal(hub.ran.length, 2);
});

for (const [what, leaves, isSplit] of [["", false, false], [" with the last record of its app", true, false], [" by itself", false, true]] as const) {
  test(`an action that ran${what} is not sent and paid for again after a lost answer or a stop`, async () => {
    for (const isStopped of [false, true]) {
      const hub = new PretendHub();
      hub.give("a", 1n);
      const work = bundle("a", 1n, 1n, "once");
      if (leaves) work.commits[0]!.release = true;
      const parts = isSplit ? [{ ...work, actions: [] }, { ...work, commits: [] }] : [work];
      let sent = 0;
      const { commit } = hub.calls;
      hub.calls.commit = (...of) => (sent++, commit(...of));
      if (isSplit) hub.calls.commit = (b) => (sent++, assert.equal(b.commits.length, 0), commit(b));
      if (isSplit) hub.records.get("a/1")!.commits = 1n;
      let tries = 0;
      hub.trouble = () => (tries++ ? undefined : "after");
      const b = open(hub, { bundles: isSplit ? parts.slice(1) : parts });
      await until("the lost answer", () => sent === 1);
      if (isStopped) {
        await b.stop();
        const again = open(hub, { bundles: isSplit ? parts.slice(1) : parts });
        await clock.sleep(5000);
        await again.stop();
        assert.deepEqual(again.saved.current?.bundles, []);
        assert(!again.events.some((e) => e.kind === "stuck"));
      } else {
        await clock.sleep(5000);
        await b.stop();
        assert.deepEqual(b.saved.current?.bundles, []);
        assert(!b.events.some((e) => e.kind === "stuck"));
      }
      assert.deepEqual(hub.ran, ["once"]);
      assert.equal(sent, 1, isStopped ? "after a stop" : "after a lost answer");
    }
  });
}

test("an action whose state landed without it is dropped aloud, also if the answer to a later one was lost", async () => {
  const hub = new PretendHub();
  for (const d of [1n, 2n]) hub.give("a", d);
  hub.records.get("a/1")!.commits = 1n;
  const { actions } = bundle("a", 1n, 1n, "alone");
  const later = bundle("a", 2n, 1n, "later");
  hub.refuses = (b) => b.actions.length > 1 && "not both";
  const { commit } = hub.calls;
  let lost = 0;
  hub.calls.commit = async (b, ...rest) => {
    const done = await commit(b, ...rest);
    if (!lost++) throw new Error("reply lost");
    return done;
  };
  const b = open(hub, { bundles: [later, { app: "a", commits: [], actions }] });
  await until("the later one", () => hub.ran.length === 1);
  await clock.sleep(5000);
  await b.stop();
  assert.deepEqual(hub.ran, ["later"]);
  assert(b.events.some((e) => e.kind === "stuck" && e.what === `action ${actions[0]!.number} of a` && e.why === "a later one has run"));
});

test("an action that a later one passed over is dropped aloud, also if the later one's answer was lost", async () => {
  const hub = new PretendHub();
  for (const d of [1n, 2n]) hub.give("a", d);
  hub.refuses = (b) => b.commits.some((c) => c.delegation === 1n) && "app trapped";
  const passed = bundle("a", 1n, 1n, "passed over");
  const later = bundle("a", 2n, 1n, "later");
  const { commit } = hub.calls;
  let lost = 0;
  hub.calls.commit = async (b, ...rest) => {
    const done = await commit(b, ...rest);
    if (!lost++) throw new Error("reply lost");
    return done;
  };
  const b = open(hub, { bundles: [passed, later] });
  await until("the later one", () => hub.ran.length === 1);
  await clock.sleep(5000);
  hub.refuses = () => false;
  await until("the record once its app takes it", () => hub.records.get("a/1")!.commits === 1n, 30);
  await b.stop();
  assert.deepEqual(hub.ran, ["later"]);
  const told = b.events.filter((e) => e.kind === "stuck" && e.what.startsWith("action "));
  assert.deepEqual(told.map((e) => e.kind === "stuck" && [e.what, e.why]), [[`action ${passed.actions[0]!.number} of a`, "a later one has run"]]);
});

test("an app that goes by itself is tried on what the one before it left", async () => {
  const hub = new PretendHub();
  hub.calls.atOnce = () => 8;
  const since: [string, number][] = [];
  const { commit } = hub.calls;
  hub.calls.commit = async (b, signal, from = 0) => (since.push([b.app, from]), commit(b, signal, from));
  const engine = new PretendEngine();
  const from = address(5);
  for (const one of [app, fromEngine(from)]) hub.give(one, 1n);
  const b = open(hub, {}, engine);
  engine.commit([1n], 1n, ["first"]);
  await until("the first", () => hub.ran.length === 1);
  const ledger = hub.ledger;
  await clock.sleep(1000);
  engine.commit([1n], 1n, [], undefined, undefined, from);
  await until("the second", () => hub.records.get(`${fromEngine(from)}/1`)!.commits === 1n);
  await b.stop();
  assert.deepEqual(since.at(-1), [fromEngine(from), ledger]);
});

test("a commit that lands while it is being sent again runs its action once", async () => {
  const hub = new PretendHub();
  hub.give("a", 1n);
  let tries = 0;
  hub.trouble = () => (tries++ ? undefined : "late");
  const b = open(hub, { bundles: [bundle("a", 1n, 1n, "first"), bundle("a", 1n, 2n, "second")] });
  await until("both", () => hub.ran.length === 2);
  await b.stop();
  assert.deepEqual(hub.ran, ["first", "second"]);
  assert(!b.events.some((e) => e.kind === "stuck"));
});

test("a server that is behind does not make a commit vanish", async () => {
  const hub = new PretendHub();
  hub.give("a", 1n);
  hub.behind = true;
  const b = open(hub, { bundles: [bundle("a", 1n, 1n, "only")] });
  await until("the wait", () => b.events.some((e) => e.kind === "retrying"));
  hub.behind = false;
  await until("the commit", () => hub.ran.length === 1);
  await b.stop();
});

test("a server from before an app's last commit is not believed, and nothing is refused for it", async () => {
  const hub = new PretendHub();
  hub.give(app, 1n);
  const { commit, hub: { record } } = hub.calls;
  /** How many more answers come from a server that has not seen the first commit. */
  let old = 0;
  const refusals: string[] = [];
  hub.calls.commit = async (b, signal, since = 0) => {
    try {
      if (old) {
        old--;
        throw since > 1 ? new Error("Stellar's server is behind") : new Refused("WrongCommit");
      }
      return await commit(b, signal, since);
    } catch (e) {
      if (e instanceof Refused) refusals.push(e.message);
      throw e;
    }
  };
  hub.calls.hub.record = (async (of: never) => {
    if (!old) return record(of);
    old--;
    return { result: { delegation: 1n, commits: 0n, operator: 1 }, simulation: { latestLedger: 1 } };
  }) as never;
  const engine = new PretendEngine();
  const b = open(hub, {}, engine);
  engine.commit([1n], 1n, ["first"]);
  await until("the first", () => hub.ran.length === 1);
  old = 2;
  engine.commit([1n], 2n, ["second"]);
  await until("the second", () => hub.ran.length === 2);
  await b.stop();
  assert.deepEqual([old, refusals], [0, []]);
  assert.equal(hub.records.get(`${app}/1`)!.commits, 2n);
});

test("a server from before a record left Stellar does not make its last commit vanish", async () => {
  const hub = new PretendHub();
  hub.give("a", 7n);
  hub.behind = true;
  hub.behindAt = hub.ledger;
  const work = bundle("a", 7n, 1n);
  work.commits[0]!.release = true;
  const b = open(hub, { bundles: [work], delegated: 6n });
  await until("the wait", () => b.events.some((e) => e.kind === "retrying"));
  hub.behind = false;
  hub.delegated.push(7n);
  await until("the release", () => !hub.records.size);
  await b.stop();
});

test("an app that commits faster than Stellar takes it stays bounded and current", async () => {
  for (const [records, at] of [[9n, 9n], [210n, 1n]] as const) {
    const hub = new PretendHub();
    hub.delay = 200;
    const all = Array.from({ length: Number(records) }, (_, i) => BigInt(i + 1));
    // Sixteen fit in one transaction.
    hub.refuses = (b) => b.commits.length > 16 && "too large";
    for (const d of all) hub.give(app, d);
    const engine = new PretendEngine();
    const b = open(hub, {}, engine);
    let most = 0;
    for (let n = 1n; n <= (at === 1n ? 6n : 600n); n++) {
      for (let i = 0; i < all.length; i += Number(at)) {
        engine.commit(all.slice(i, i + Number(at)), n, i === 0 && n % 5n === 0n ? [`${n}`] : []);
      }
      if (n % 50n === 0n || at === 1n) await clock.sleep(120);
      most = Math.max(most, b.saved.current?.bundles.length ?? 0);
    }
    hub.delay = 1;
    const last = at === 1n ? 6n : 600n;
    await until("all of it", () => all.every((d) => hub.records.get(`${app}/${d}`)!.commits === last), 30);
    await b.stop();
    assert(most <= 200 + Number(records) + 300, `${most} bundles waited`);
    assert.equal(hub.ran.length, Number(last / 5n));
  }
});

test("with more than 200 bundles waiting only the newest state of each record is kept", async () => {
  const [hub, engine] = [new PretendHub(), new PretendEngine()];
  hub.trouble = () => "before";
  const [records, last] = [900n, 3n];
  for (let d = 1n; d <= records; d++) hub.give(app, d);
  const b = open(hub, {}, engine);
  for (let n = 1n; n <= last; n++) {
    for (let d = 1n; d <= records; d++) engine.commit([d], n);
    await until("the reading", () => (b.saved.current?.block ?? 0n) > n * records, 60);
  }
  await b.stop();
  const { bundles } = b.saved.current!;
  assert(bundles.length <= 200, `${bundles.length} bundles wait`);
  const newest = new Map(bundles.flatMap((one) => one.commits).map((c) => [c.delegation, c.number]));
  assert.deepEqual([newest.size, new Set(newest.values())], [Number(records), new Set([last])]);
});

test("a record on its way home does not wait for hundreds of other apps, however busy they are", async () => {
  const hub = new PretendHub();
  hub.calls.atOnce = () => 8;
  const order: string[] = [];
  hub.refuses = (b) => (order.push(b.app), false);
  const bundles = Array.from({ length: 300 }, (_, i) => acts(hub, `app${i}`, [`app${i}`], 60)).flat();
  hub.give("home", 1n);
  const last = bundle("home", 1n, 1n);
  last.commits[0]!.release = true;
  const b = open(hub, { bundles: [...bundles, last] });
  await until("the release", () => order.includes("home"), 30);
  await b.stop();
  assert(order.indexOf("home") < 8, `it was number ${order.indexOf("home")}`);
});

test("strangers whose commits need others to wait take a quarter of the time at most, however many they are", async (t) => {
  const honest = [app, ...[11, 12, 13].map((n) => fromEngine(address(n)))];
  /** How many commits of each honest app land in 100 ledgers. */
  const landed = async (strangers: number, how: "fail" | "name" | "nothing") => {
    const [hub, engine] = [new PretendHub(), new PretendEngine()];
    hub.calls.atOnce = () => 8;
    hub.delay = 5000;
    const theirs = Array.from({ length: strangers }, (_, i) => fromEngine(address(100 + i)));
    const all = [...honest, ...theirs];
    for (const one of all) hub.give(one, 1n);
    const counts = new Map(all.map((one) => [one, 0]));
    const { commit } = hub.calls;
    let out = 0;
    hub.calls.commit = async (b, ...rest) => {
      const isBeside = out++ > 0;
      try {
        if (how === "fail" && theirs.includes(b.app) && isBeside) {
          await clock.sleep(5000);
          throw Object.assign(new Refused("it failed"), { fee: 1n });
        }
        const done = await commit(b, ...rest);
        counts.set(b.app, counts.get(b.app)! + 1);
        return done;
      } finally {
        out--;
      }
    };
    const b = open(hub, {}, engine);
    let number = 0n;
    // The pretend engine's actions all call the first honest app.
    const more = every(1000, () => {
      number++;
      for (const one of all) engine.commit([1n], number, how === "name" && theirs.includes(one) ? ["x"] : [], undefined, undefined, toEngine(one));
    });
    await clock.sleep(500_000);
    more();
    await b.stop();
    return { honest: honest.map((one) => counts.get(one)!), theirs: theirs.map((one) => counts.get(one)!) };
  };
  const { honest: [alone] } = await landed(0, "nothing");
  for (const [how, strangers] of [["fail", 1], ["fail", 4], ["name", 1], ["name", 10]] as const) {
    const found = await landed(strangers, how);
    t.diagnostic(`${strangers} that ${how}: ${found.honest} of ${alone}, and theirs ${found.theirs}`);
    assert(Math.min(...found.honest) >= 0.74 * alone!, `${strangers} that ${how}: ${found.honest} of ${alone}`);
    assert(found.theirs.every((n) => n > 0));
  }
});

test("a release that Stellar failed beside others waits two ledgers at most for each other one of those", async (t) => {
  const [hub, engine] = [new PretendHub(), new PretendEngine()];
  hub.calls.atOnce = () => 8;
  hub.delay = 5000;
  const [busy, strangers] = [8, 40];
  const honest = Array.from({ length: busy }, (_, i) => address(100 + i));
  const theirs = Array.from({ length: strangers }, (_, i) => address(150 + i));
  const victim = address(200);
  for (const one of honest) hub.give(fromEngine(one), 1n);
  const { commit } = hub.calls;
  let [out, ordinary] = [0, 0];
  let isFailed = false;
  hub.calls.commit = async (b, ...rest) => {
    const isBeside = out++ > 0;
    try {
      const isHonest = honest.some((one) => fromEngine(one) === b.app);
      const isVictim = b.app === fromEngine(victim);
      if (isVictim ? !isFailed : !isHonest && isBeside) {
        isFailed ||= isVictim;
        await clock.sleep(5000);
        throw Object.assign(new Refused("it failed"), { fee: 1n });
      }
      const done = await commit(b, ...rest);
      if (isHonest) ordinary++;
      return done;
    } finally {
      out--;
    }
  };
  const b = open(hub, {}, engine);
  let number = 0n;
  const more = every(1000, () => {
    number++;
    for (const one of honest) engine.commit([1n], number, [], undefined, undefined, one);
    // They always have another record that goes home.
    if (number % 60n === 1n) for (const one of theirs) {
      hub.give(fromEngine(one), number);
      engine.release(number, 1n, one);
    }
  });
  await clock.sleep(600_000);
  hub.give(fromEngine(victim), 1n);
  engine.release(1n, 1n, victim);
  await until("its failure", () => isFailed, 600);
  const [from, before] = [clock.now(), ordinary];
  await until("the release", () => !hub.records.has(`${fromEngine(victim)}/1`), 3600);
  more();
  await b.stop();
  const ledgers = (clock.now() - from) / 5000;
  t.diagnostic(`${ledgers.toFixed(1)} ledgers behind ${strangers}, and ${ordinary - before} commits of ${busy} others`);
  assert(ledgers <= 2 * (strangers + 1) + 5, `${ledgers}`);
  assert(ordinary - before >= 0.4 * ledgers * busy);
});

test("too many records of one contract go straight back, and get nothing that releases get", async (t) => {
  const stranger = fromEngine(address(8));
  const [hub, engine] = [new PretendHub(), new PretendEngine()];
  hub.fee = 60n;
  /** It went back, but nobody answered, and what the engine sent of it is read late. */
  const LOST = 1500n;
  let isLost = false;
  t.mock.method(FlybyPort.v0_1.delegation, "view", async ({ args }: any) => ({ value: args.delegation === 2000n ? { engine_app: address(9), app: address(8) } : null }));
  const receive = Buffer.from(FlybyPort.v0_1.receive.entrypoint);
  const wallet = {
    executeAndWait: async ({ invocation }: any, { timeoutMs }: any) => {
      const { calldata: [size, low, high] } = invocation;
      const arrival = BigInt(size === 127 ? low + 256 * high : size === 63 ? low : size);
      const isStrangers = arrival < 5000n;
      if (receive.equals(Buffer.from(invocation.entrypoint))) {
        if (!isStrangers) return;
        await clock.sleep(timeoutMs);
        throw new Error("no answer");
      }
      await clock.sleep(10);
      // Its app has this one already, from before a restart.
      if (arrival === 2000n) throw no(3);
      if (arrival === LOST) {
        if (isLost) throw no(3);
        isLost = true;
        void clock.sleep(25_000).then(() => engine.release(LOST, 1n, address(8)));
        throw new Error("no answer");
      }
      engine.release(arrival, 1n, address(8));
    },
  };
  // Each for another app here, and none of those answers.
  const offers = Array.from({ length: 3000 }, (_, i) => {
    const engineApp = new Uint8Array(32).fill(9);
    new DataView(engineApp.buffer).setUint32(0, i);
    hub.give(stranger, BigInt(i + 1));
    return { arrival: BigInt(i + 1), engineApp, app: stranger, key: new Uint8Array(1), state: new Uint8Array(1), data: new Uint8Array(1) };
  });
  hub.give(stranger, 4000n);
  const others = { arrival: 5000n, engineApp: new Uint8Array(32), app, key: new Uint8Array(1), state: new Uint8Array(1), data: new Uint8Array(1) };
  const sent: Bundle[] = [];
  const { commit } = hub.calls;
  hub.calls.commit = async (b, ...rest) => (sent.push(b), commit(b, ...rest));
  const b = open(hub, { offers: [...offers, others] }, engine, wallet, undefined, undefined, undefined, undefined, undefined, 100n);
  t.after(() => b.stop());
  const back = () => b.events.filter((e) => e.kind === "arrived" && e.refused === "Too many records of its contract wait").length;
  await until("those above its share", () => back() === 1999, 60);
  assert(b.events.some((e) => e.kind === "arrived" && e.arrival === 5000n && !e.refused));
  await clock.sleep(40_000);
  // They have cost its share of the day's fees, and the rest of them wait. One that somebody wants back does not.
  const before = sent.length;
  assert(hub.records.size > 1000);
  assert(isLost && hub.records.has(`${stranger}/${LOST}`));
  const wanted = [4000n, 2000n];
  for (const one of wanted) engine.release(one, 1n, address(8));
  await until("the releases", () => !wanted.some((one) => hub.records.has(`${stranger}/${one}`)), 30);
  assert(sent.slice(before).every((s) => s.commits.every((c) => wanted.includes(c.delegation) || c.delegation <= 1000n)));
  assert(sent.every((s) => s.commits.every((c) => !("isExtra" in c))));
});

test("strangers whose records are stuck do not cost an app its actions", async () => {
  const hub = new PretendHub();
  // Each has one record that Stellar never takes.
  const stuck = Array.from({ length: 3000 }, (_, i) => bundle(`stranger${i}`, 1n, 1n));
  for (const { app } of stuck) hub.give(app, 1n);
  hub.give(app, 1n);
  hub.refuses = () => "trapped";
  const engine = new PretendEngine();
  const b = open(hub, { bundles: stuck }, engine);
  for (let n = 1n; n <= 40n; n++) engine.commit([1n], n, [`a${n}`]);
  await until("the commits", () => (b.saved.current?.block ?? 0n) > 40n, 30);
  await b.stop();
  const kept = b.saved.current!.bundles.filter((q) => q.app === app).flatMap((q) => q.actions);
  assert.equal(kept.length, 40);
});

test("an engine whose chain is older than what was read is not read on from", async () => {
  const engine = new PretendEngine();
  engine.commit([1n], 1n);
  const b = open(new PretendHub(), { block: 100n }, engine);
  await until("the report", () => b.events.some((e) => e.kind === "retrying" && /older copy/.test(e.why)));
  await b.stop();
  assert.equal(b.saved.current?.block ?? 100n, 100n);
});

/** As Stellar says it when the app's own contract does not allow a commit. */
const AGAINST = "HostError: Error(Contract, #40)";

test("a commit that breaks a rule of its app holds up no other, and what came with it never runs", async () => {
  const hub = new PretendHub();
  for (const d of [1n, 2n]) hub.give("a", d);
  hub.give("b", 1n);
  hub.refuses = (b) => b.app === "a" && b.commits.some((c) => c.delegation === 1n && c.number < 4n) && AGAINST;
  const bundles = [bundle("a", 1n, 1n, "bad"), together(bundle("a", 1n, 2n, "worse"), bundle("a", 2n, 1n, "good")), bundle("a", 1n, 3n), bundle("b", 1n, 1n, "b1")];
  const b = open(hub, { bundles });
  const at = (id: string) => hub.records.get(id)!.commits;
  await until("the others", () => at("a/2") === 1n && hub.ran.length === 2, 20);
  assert.deepEqual([hub.ran.toSorted(), at("a/1")], [["b1", "good"], 0n]);
  assert.deepEqual([b.health().refused, b.health().againstRules, b.health().waiting], [1, 1, 0]);
  assert(b.events.some((e) => e.kind === "stuck" && /^It breaks a rule of a:/.test(e.why)));
  await b.stop();
  // The newest state of the record is all that is left to try.
  const left = b.saved.current!.bundles;
  assert.deepEqual([left.length, left[0]!.commits[0]!.number, left[0]!.actions], [1, 3n, []]);

  const again = open(hub, { bundles: [...left, bundle("a", 1n, 4n, "fixed")] });
  await until("the newer state", () => at("a/1") === 4n && hub.ran.includes("fixed"), 20);
  assert.deepEqual([again.health().refused, again.health().againstRules], [0, 0]);
  await again.stop();
  assert.deepEqual(hub.ran.toSorted(), ["b1", "fixed", "good"]);
});

test("a commit that breaks a rule is not tried for ever, and a newer one is", async () => {
  const hub = new PretendHub();
  const engine = new PretendEngine();
  hub.give(app, 1n);
  let tries = 0;
  hub.refuses = (b) => {
    if (b.commits[0]!.number >= 5n) return false;
    tries++;
    return AGAINST;
  };
  const b = open(hub, { bundles: [bundle(app, 1n, 1n)], block: 2n }, engine);
  const pass = async (met: () => boolean) => {
    for (let i = 0; !met(); i++) {
      assert(i < 1000, "It took too long");
      clock.pass(60_000);
      await clock.sleep(20);
    }
  };
  await pass(() => tries === 10);
  clock.pass(86_400_000);
  await clock.sleep(1000);
  assert.equal(tries, 10);
  assert(b.events.some((e) => e.kind === "stuck" && /not tried again/.test(e.why)));
  assert.deepEqual([b.health().againstRules, b.health().seconds], [1, 0]);
  engine.commit([1n], 5n);
  await pass(() => hub.records.get(`${app}/1`)!.commits === 5n);
  assert.equal(b.health().refused, 0);
  await b.stop();
});

test("a rule that Stellar finds broken in a ledger with others counts only once it is broken alone", async () => {
  const hub = new PretendHub();
  hub.calls.atOnce = () => 2;
  let isAllowed = false;
  const { failed } = inLedgers(hub, (b, apps) => b.app === "b" && apps.length > 1, AGAINST);
  hub.refuses = (b) => b.app === "b" && !isAllowed && AGAINST;
  const b = open(hub, { bundles: [...acts(hub, "a", ["a"], 1000), ...acts(hub, "b", ["b"], 1)] });
  await until("the failure beside the other", () => failed.length === 1, 60);
  await clock.sleep(500);
  assert.equal(b.health().againstRules, 0);
  assert.deepEqual(b.events.filter((e) => e.kind === "stuck"), []);
  isAllowed = true;
  await until("the action that came with it", () => hub.ran.includes("b0"), 60);
  await b.stop();
  assert.deepEqual(b.events.filter((e) => e.kind === "stuck"), []);
});

test("a record whose commit broke a rule can be taken back, and is then forgotten", async () => {
  const hub = new PretendHub();
  hub.give("a", 1n);
  hub.refuses = () => AGAINST;
  const b = open(hub, { bundles: [bundle("a", 1n, 1n, "bad")] });
  await until("the refusal", () => b.health().againstRules === 1);
  hub.rollBack("a", 1n);
  await until("the end of it", () => b.health().refused === 0);
  await b.stop();
  assert.deepEqual([b.saved.current!.bundles, hub.ran], [[], []]);
});

/** What an app reads of it in `/status`, and says of a token. */
const saysOf = (b: ReturnType<typeof open>, token = "xlm") => whyLate({ cashOuts: { ...b.payments.health(b.shut), closed: b.closed() }, link: b.health() }, token)?.text;

test("the link's health tells a silent Stellar from one app's refused record", async (t) => {
  const hub = new PretendHub();
  hub.give("a", 1n);
  hub.give("b", 1n);
  hub.refuses = (b) => b.app === "b" && "app trapped";
  const b = open(hub, { bundles: [bundle("a", 1n, 1n), bundle("b", 1n, 1n)] });
  await until("the refusal", () => b.health().refused === 1, 20);
  assert.deepEqual([b.health().waiting, b.health().seconds], [0, 0]);
  await b.stop();

  const silent = new PretendHub();
  silent.give("a", 1n);
  silent.trouble = () => "before";
  const down = open(silent, { bundles: [bundle("a", 1n, 1n)] });
  await until("some seconds without a landing", () => down.health().seconds >= 2);
  assert.equal(down.health().waiting, 1);
  assert.equal(saysOf(down), undefined);
  // As if nothing were read from now on.
  const now = clock.now.bind(clock);
  t.mock.method(clock, "now", () => now() + 90_000);
  assert.match(saysOf(down)!, /^Our server can't reach Stellar right now\. Yours goes out by itself/);
  t.mock.restoreAll();
  await down.stop();
});

test("a network that begins again under a running session is told of once, and is no silent server", async () => {
  const hub = new PretendHub();
  hub.calls.hub.options.contractId = StrKey.encodeContract(Buffer.alloc(32));
  const read = hub.getEvents;
  hub.ledger = 950;
  hub.getEvents = async () => {
    if (hub.ledger < 1000) throw new Error("startLedger must be within the ledger range");
    return read();
  };
  const b = open(hub, { ledger: 1000 });
  const resets = () => b.events.filter((e) => e.kind === "stuck" && /was reset: it is at ledger 7,/.test(e.why)).length;
  const retried = () => b.events.filter((e) => e.kind === "retrying").length;
  await until("a server that is behind", () => retried() === 1);
  // One that is far behind still has the hub.
  hub.ledger = 7;
  await until("a server that is far behind", () => retried() === 3);
  hub.lacks = 1;
  await until("one wrong answer", () => retried() === 4);
  assert.equal(b.health().reset, undefined);
  hub.lacks = Number.POSITIVE_INFINITY;
  await until("the reset", () => b.health().reset === true);
  const before = b.events.length;
  await clock.sleep(1200);
  assert.deepEqual([resets(), b.events.length], [1, before]);
  // The hub is still gone once the new network has come as far.
  hub.ledger = 1001;
  await clock.sleep(1200);
  assert.equal(b.health().reset, true);
  assert.match(saysOf(b)!, /was reset/);
  await b.stop();
});

test("a reset while many of Stellar's events wait is told once, and then nothing is asked again", async () => {
  const hub = new PretendHub();
  hub.calls.hub.options.contractId = StrKey.encodeContract(Buffer.alloc(32));
  let asked = 0;
  hub.getEvents = (async () => {
    asked++;
    if (hub.ledger === 7) throw new Error("startLedger must be within the ledger range");
    return { events: Array.from({ length: 100 }, () => ({ topic: ["Other"], value: 1n, ledger: 1000 })), cursor: `${1000n << 32n}-1` };
  }) as never;
  hub.ledger = 1001;
  const b = open(hub, { ledger: 1000 });
  await clock.sleep(3000);
  hub.ledger = 7;
  hub.lacks = Number.POSITIVE_INFINITY;
  await until("the reset", () => b.health().reset === true);
  await clock.sleep(2000);
  const before = [asked, b.events.length];
  await clock.sleep(20_000);
  await b.stop();
  assert.deepEqual([asked, b.events.length], before);
});

test("an action comes in with a commit that has landed while Stellar is asked, and is looked at before it is sent", async () => {
  const hub = new PretendHub();
  const engine = new PretendEngine();
  // An older save: the hub has the third commit already, and ran what came with it.
  hub.records.set(`${app}/2`, { delegation: 2n, commits: 3n });
  hub.give(app, 3n);
  hub.last.set(app, 10n ** 30n);
  const { record } = hub.calls.hub;
  hub.calls.hub.record = (async (of: { key: Uint8Array }) => {
    if (of.key[0] === 3) await clock.sleep(2000);
    return record(of as never);
  }) as never;
  const b = open(hub, { bundles: [bundle(app, 2n, 2n), bundle(app, 3n, 1n)] }, engine);
  await clock.sleep(500);
  engine.commit([2n], 3n, ["ran"]);
  await until("the other", () => hub.records.get(`${app}/3`)!.commits === 1n);
  await clock.sleep(3000);
  await b.stop();
  assert.deepEqual(b.events.flatMap((e) => (e.kind === "committed" ? e.bundle.actions : [])), []);
  assert.deepEqual(b.events.filter((e) => e.kind === "stuck"), []);
  assert.deepEqual(b.saved.current!.bundles, []);
});

test("while cash-outs are held none is paid, and none is lost", async () => {
  const hub = new PretendHub();
  let held = true;
  const file = owing([cashOut("one", 5n), cashOut("two", 3n)]);
  const b = open(hub, {}, undefined, {}, file, () => held);
  await clock.sleep(500);
  assert.equal(hub.paid.size, 0);
  assert.deepEqual(waiting(file), ["one", "two"]);
  held = false;
  await until("both", () => hub.paid.size === 2);
  await b.stop();
});

test("a payout over the operator's limit comes in parts, and what is left stays owed", async (t) => {
  const hub = new PretendHub();
  hub.room = 5n;
  const file = owing([cashOut("one", 12n)]);
  let b = open(hub, {}, undefined, {}, file);
  await until("the first part", () => b.closed().xlm?.why === "limit");
  assert.equal(hub.paid.get("one"), 5n);
  assert.deepEqual(waiting(file), ["one"]);
  assert.equal(b.payments.health().failed, 0, "nobody refused it");
  // It asks no more until later, though someone else waits too.
  b.payments.owe([cashOut("two", 1n)]);
  const asked = hub.cashOutsAsked;
  await clock.sleep(500);
  assert.equal(hub.cashOutsAsked, asked);
  await b.stop();
  hub.room = 100n;
  b = open(hub, {}, undefined, {}, file);
  t.after(() => b.stop());
  await until("all of it", () => !waiting(file).length);
  assert.deepEqual([...hub.paid], [["one", 12n], ["two", 1n]]);
  assert.deepEqual(b.closed(), {});
});

test("one token's limit holds up no other, and a pause holds up all", async () => {
  const hub = new PretendHub();
  hub.isLimited = (token) => token === "xlm";
  const long = clock.time() - 400_000;
  hub.refusesPayment = ({ token }) => {
    if (token === "xlm") throw new Refused(`Error(Contract, #${OVER_LIMIT})`);
    return false;
  };
  const tokens = [XLM, { ...XLM, stellar: "test" }];
  const file = owing([cashOut("one", 5n), ...["two", "three", "four"].map((to) => ({ ...cashOut(to, 3n), token: "test" }))]);
  const db = new DatabaseSync(file);
  db.exec(`UPDATE payment SET since = ${long}`);
  db.close();
  const b = open(hub, {}, undefined, {}, file, undefined, undefined, tokens);
  await until("the others", () => hub.paid.size === 3);
  // Whoever is told of a payout that hangs isn't told of one that the owner's limit keeps.
  assert(b.payments.health(b.shut).seconds < 10);
  assert(b.payments.health().seconds >= 400);
  assert.deepEqual(Object.keys(b.closed()), ["xlm"]);
  assert.equal(b.closed().xlm!.why, "limit");
  assert(Math.abs(b.closed().xlm!.seconds - 1800) < 10);
  assert.match(saysOf(b)!, /^Today's limit for payouts is reached/);
  assert.equal(saysOf(b, "test"), undefined);
  hub.paused = true;
  b.payments.owe([{ ...cashOut("five", 3n), token: "test" }, { ...cashOut("six", 3n), token: "test" }]);
  await until("the pause", () => b.closed().test?.why === "paused");
  assert.equal(b.closed().xlm!.why, "paused");
  assert(Math.abs(b.closed().xlm!.seconds - 3600) < 10);
  assert.match(saysOf(b)!, /^Payouts are paused right now\. They go on by themselves in about 1 hour\./);
  await b.stop();
  assert.deepEqual(waiting(file).sort(), ["five", "one", "six"]);
});

test("a payout over a day's limit takes one day, and the next is for those who wait behind it", async (t) => {
  const file = owing([]);
  let at = 0;
  const payments = new Payments(file, undefined, { now: () => at, time: () => ++at });
  t.after(() => payments.close());
  payments.owe([cashOut("large", 100n), ...["a", "b", "c"].map((to) => cashOut(to, 2n))]);
  const limited = new Set(["xlm"]);
  /** What the hub pays in a day of five, however often it is asked. */
  const day = () => {
    const got: string[] = [];
    for (let room = 5n; room > 0n; ) {
      const out = payments.next(got.length % 2 === 1, [], limited)!;
      const paid = out.amount < room ? out.amount : room;
      room -= paid;
      got.push(`${out.to} ${paid}`);
      payments.paid({ ...out, total: out.total - out.amount + paid });
    }
    return got;
  };
  assert.deepEqual(day(), ["large 5"]);
  payments.owe([cashOut("large too", 100n)]);
  assert.deepEqual(day(), ["a 2", "b 2", "c 1"]);
  // What is left of it is behind those who came before.
  assert.deepEqual(day(), ["large 5"]);
});

test("a hub with a limit is known before it refuses anything", async () => {
  const hub = new PretendHub();
  hub.room = 5n;
  const file = owing([cashOut("small", 1n), cashOut("other", 1n), cashOut("large", 100n)]);
  const b = open(hub, {}, undefined, {}, file, undefined, undefined, [XLM]);
  await until("the day's end", () => hub.room === 0n);
  await b.stop();
  assert.deepEqual([...hub.paid], [["small", 1n], ["other", 1n], ["large", 3n]]);
});

test("a release that Stellar refuses doesn't open the way for the rest of an app over its share", async () => {
  const hub = new PretendHub();
  hub.fee = 40n;
  const engine = new PretendEngine();
  const greedy = address(8);
  for (const d of [1n, 2n]) hub.give(fromEngine(greedy), d);
  hub.refuses = (b) => b.commits.some((c) => c.release && c.delegation === 2n) && "it panics";
  const at = (d: bigint) => hub.records.get(`${fromEngine(greedy)}/${d}`)?.commits;
  const b = open(hub, {}, engine, {}, undefined, undefined, undefined, undefined, undefined, 100n);
  engine.release(2n, 1n, greedy);
  await until("it to be set aside", () => b.health().refused === 1);
  for (let number = 1n; number <= 12n; number++) {
    engine.commit([1n], number, [`a${number}`], undefined, undefined, greedy);
    await clock.sleep(100);
  }
  await clock.sleep(1500);
  assert(at(1n)! <= 3n, `commit ${at(1n)} landed`);
  assert.equal(b.health().over, 1);
  engine.release(1n, 13n, greedy);
  await until("the way home of the other", () => at(1n) === undefined);
  await b.stop();
  assert.equal(hub.ran.length, 12);
});

test("an app's share from an earlier version whose clock ran ahead holds up its commits for no more than a day", async () => {
  const hub = new PretendHub();
  hub.fee = 40n;
  const [engine, late] = [new PretendEngine(), address(8)];
  hub.give(fromEngine(late), 1n);
  const b = open(hub, { costs: [[fromEngine(late), clock.time() + 10.4 * 86_400_000]] }, engine, {}, undefined, undefined, undefined, undefined, undefined, 100n);
  engine.commit([1n], 1n, ["a1"], undefined, undefined, late);
  await clock.sleep(1000);
  clock.pass(86_400_000);
  await clock.sleep(10_000);
  assert.equal(hub.records.get(`${fromEngine(late)}/1`)?.commits, 1n);
  await b.stop();
});

test("an app over its share waits for no more than a day, however many of its records go home, and a higher share frees it at the next start", async () => {
  const [hub, engine, busy] = [new PretendHub(), new PretendEngine(), address(8)];
  hub.fee = 40n;
  const all = Array.from({ length: 13 }, (_, i) => BigInt(i + 1));
  for (const d of all) hub.give(fromEngine(busy), d);
  const last = () => hub.records.get(`${fromEngine(busy)}/13`)!.commits;
  const start = (saved: Partial<Progress>, appFees: bigint) => open(hub, saved, engine, {}, undefined, undefined, undefined, undefined, undefined, appFees);
  const b = start({}, 100n);
  // One after the other, so that each costs a fee of its own.
  for (const d of all.slice(0, 12)) {
    engine.release(d, 1n, busy);
    await until(`record ${d} at home`, () => !hub.records.has(`${fromEngine(busy)}/${d}`));
  }
  engine.commit([13n], 1n, ["a1"], undefined, undefined, busy);
  await clock.sleep(1500);
  assert.deepEqual([last(), b.health().over], [0n, 1]);
  await b.stop();
  const saved = structuredClone(b.saved.current!);
  const same = start(structuredClone(saved), 100n);
  await clock.sleep(1500);
  assert.equal(last(), 0n);
  clock.pass(86_400_000);
  await until("the commit after a day", () => last() === 1n);
  await same.stop();
  hub.records.get(`${fromEngine(busy)}/13`)!.commits = 0n;
  const more = start({ ...saved, costs: saved.costs!.map(([app]) => [app, clock.time() + 1.9 * 86_400_000]) }, 100_000n);
  await until("the commit with a higher share", () => last() === 1n);
  assert.equal(more.health().over, undefined);
  await more.stop();
});

test("one app's commits wait once it has cost its share, and its records still go home", async () => {
  const hub = new PretendHub();
  hub.fee = 40n;
  for (const [app, d] of [["greedy", 1n], ["other", 2n]] as const) hub.give(app, d);
  const engine = new PretendEngine();
  const [greedy, other] = [address(8), address(9)];
  for (const [who, d] of [[greedy, 1n], [other, 2n]] as const) hub.give(fromEngine(who), d);
  const b = open(hub, {}, engine, {}, undefined, undefined, undefined, undefined, undefined, 100n);
  const at = (who: typeof greedy, d: bigint) => hub.records.get(`${fromEngine(who)}/${d}`)?.commits;
  for (const number of [1n, 2n, 3n]) {
    engine.commit([1n], number, [`a${number}`], undefined, undefined, greedy);
    await until(`commit ${number}`, () => at(greedy, 1n) === number);
  }
  // 120 of its 100.
  engine.commit([1n], 4n, ["a4"], undefined, undefined, greedy);
  engine.commit([2n], 1n, ["b1"], undefined, undefined, other);
  await until("the other app", () => at(other, 2n) === 1n);
  await clock.sleep(500);
  assert.equal(at(greedy, 1n), 3n);
  assert.deepEqual([b.health().over, b.health().waiting], [1, 0]);
  assert(b.events.some((e) => e.kind === "stuck" && e.what === `commits of ${fromEngine(greedy)}`));
  await b.stop();
  // Also after a restart, and nothing is lost when the record goes home.
  const again = open(hub, b.saved.current!, engine, {}, undefined, undefined, undefined, undefined, undefined, 100n);
  await clock.sleep(500);
  assert.equal(at(greedy, 1n), 3n);
  assert.deepEqual(again.events.flatMap((e) => (e.kind === "stuck" ? e.what : [])), [`commits of ${fromEngine(greedy)}`]);
  engine.release(1n, 5n, greedy);
  await until("the way home", () => at(greedy, 1n) === undefined);
  await again.stop();
  assert.deepEqual(hub.ran, ["a1", "a2", "a3", "b1", "a4"]);
});

/** Someone who takes out one more each time, to one account. */
function taker(t: TestContext, most?: number) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const file = join(dir, `${files++}.db`);
  let payments = openPayments(file, most);
  t.after(() => payments.close());
  const drain = () => {
    const paid: string[] = [];
    for (let out; (out = payments.next(paid.length % 2 === 1)); payments.paid(out)) paid.push(out.to);
    return paid;
  };
  let total = 0n;
  return {
    drain,
    owe: (...outs: CashOut[]) => payments.owe(outs),
    next: () => payments.next(false),
    paid: (out: CashOut) => payments.paid(out),
    health: () => payments.health(),
    owes: () => payments.owes(),
    failed: (out: CashOut, refused: boolean, why?: number) => payments.failed(out, refused, why),
    unpaid: () => payments.unpaid().get("xlm"),
    /** How many of so many went at once. */
    take: (times: number, to = "greedy") => Array.from({ length: times }, () => (payments.owe([cashOut(to, ++total, 1n)]), drain().length)).reduce((a, b) => a + b, 0),
    again: (most?: number) => {
      payments.close();
      payments = openPayments(file, most);
    },
  };
}
const HOUR = 3_600_000;

test("who cashes out to one account again and again waits after its share of today, and nobody else does", (t) => {
  const { drain, owe, health, unpaid, take, again } = taker(t, 24);
  assert.equal(take(30), 24);
  assert.deepEqual(health(), { waiting: 0, seconds: 0, failed: 0, spaced: 1 });
  assert.equal(unpaid(), 5n, "it is owed all the same, rounded down");
  // An app's contract is one holder too, and pays many.
  for (let i = 0; i < 100; i++) owe(cashOut(`player${i}`, 1n));
  assert.equal(drain().length, 100);
  again(24);
  assert.deepEqual(drain(), []);
  t.mock.timers.tick(HOUR + 1);
  assert.deepEqual(drain(), ["greedy"]);
  assert.equal(health().spaced, undefined);
});

test("what waits is summed up to the last unit for each token, and what may be paid by now is told apart", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const payments = openPayments(join(dir, `${files++}.db`));
  t.after(() => payments.close());
  const sums = () => payments.sums(["xlm", "usd"]);
  const none = { amount: "0", surely: "0" };
  assert.deepEqual(sums(), { xlm: none, usd: none });
  // More than a REAL holds to the unit.
  const large = 2n ** 53n + 1n;
  payments.owe([cashOut("a", large), { ...cashOut("b", 7n), token: "usd" }]);
  assert.deepEqual(sums(), { xlm: { amount: `${large}`, surely: `${large}` }, usd: { amount: "7", surely: "7" } });
  const sent = payments.next(false)!;
  assert.equal(sent.to, "a");
  assert.deepEqual(sums().xlm, { amount: `${large}`, surely: "0" }, "it is on its way");
  payments.owe([cashOut("c", 5n)]);
  assert.deepEqual(sums().xlm, { amount: `${large + 5n}`, surely: "5" });
  payments.paid(sent);
  assert.deepEqual(sums().xlm, { amount: "5", surely: "5" });
  // Refused, and what is signed for anyone can send. What was added since isn't.
  let out = payments.next(false)!;
  while (out.to !== "c") out = (payments.failed(out, true), payments.next(false)!);
  payments.failed(out, true, 0, true);
  assert.deepEqual(sums().xlm, { amount: "5", surely: "0" });
  payments.owe([cashOut("c", 8n, 3n)]);
  assert.deepEqual(sums().xlm, { amount: "8", surely: "3" });
});

test("the sums of what waits are those of the rows after any change, also one that is rolled back, and after a restart", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const file = join(dir, `${files++}.db`);
  let payments = openPayments(file, 3);
  t.after(() => payments.close());
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  // More than 64 bits hold.
  const huge = 2n ** 63n;
  const isRight = (after: string) => {
    const sums = { xlm: { amount: 0n, surely: 0n }, usd: { amount: 0n, surely: 0n } };
    for (const row of db.prepare("SELECT token, amount, shown, tries, refusals FROM payment").all()) {
      const one = sums[row.token as "xlm"], amount = BigInt(row.amount as string), shown = Number(row.shown);
      one.amount += amount;
      if (row.tries === row.refusals && shown < Number.MAX_SAFE_INTEGER && amount > BigInt(shown)) one.surely += amount - BigInt(shown);
    }
    const text = ({ amount, surely }: typeof sums.xlm) => ({ amount: `${amount}`, surely: `${surely}` });
    assert.deepEqual(payments.sums(["xlm", "usd"]), { xlm: text(sums.xlm), usd: text(sums.usd) }, after);
  };
  let seed = 11;
  const dice = (sides: number) => (seed = (seed * 48271) % 2147483647) % sides;
  const total = new Map<string, bigint>();
  const out = () => {
    const [to, token] = [`account${dice(6)}`, dice(2) ? "xlm" : "usd"], amount = dice(4) ? BigInt(dice(1000) + 1) : huge;
    const sum = (total.get(token + to) ?? 0n) + amount;
    total.set(token + to, sum);
    return { ...cashOut(to, sum, amount), token };
  };
  const seen = new Set<string>();
  let sent: CashOut | undefined;
  for (let step = 0; step < 1500; step++) {
    const doing: Record<string, () => unknown> = {
      owe: () => payments.owe([out(), out()]),
      next: () => (sent = payments.next(dice(2) === 1) ?? sent),
      paid: () => sent && payments.paid(sent),
      "paid in part": () => sent && sent.total > 5n && payments.paid({ ...sent, total: sent.total - 5n }, sent.total),
      settle: () => sent && payments.settle(sent, sent.total - 3n),
      refused: () => sent && payments.failed(sent, true, 13, dice(2) === 1),
      "without an answer": () => sent && payments.failed(sent, false),
      unsent: () => (sent = payments.next(false)) && payments.unsent(sent),
      "rolled back": () => assert.throws(() => payments.owe([out(), { ...cashOut("x", 1n), to: null as never }])),
      "a day": () => t.mock.timers.tick(9 * HOUR),
      restart: () => (payments.close(), (payments = openPayments(file, 3))),
    };
    const names = Object.keys(doing), name = names[dice(names.length)]!;
    doing[name]!();
    seen.add(name);
    isRight(`${name} at ${step}`);
  }
  assert.equal(seen.size, 11);
});

test("what a million cash-outs come to is known at once", (t) => {
  const file = join(dir, `${files++}.db`);
  openPayments(file).close();
  const db = new DatabaseSync(file);
  // Without them it is filled in a second. They are made again.
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all()) db.exec(`DROP INDEX ${name}`);
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000000)
    INSERT INTO payment (token, player, recipient, total, amount, size, asked, due, refusals)
    SELECT CASE WHEN i > 500000 THEN 'xlm' ELSE 'usd' END, CAST(printf('%032d', i) AS BLOB), 'a', '7', '7', 7, '7', 0, 0 FROM n`);
  db.close();
  const payments = openPayments(file);
  t.after(() => payments.close());
  const began = performance.now();
  for (let i = 0; i < 100; i++) assert.equal(payments.sums(["xlm", "usd"]).xlm!.amount, "3500000");
  // Counting them takes a second or two each time.
  assert(performance.now() - began < 1000);
});

test("what strangers pay to someone uses up nothing of what their apps pay them", (t) => {
  const { drain, owe, next, paid, health } = taker(t, 10);
  let total = 0n;
  const [stranger, app] = [8, 9].map((n) => new Uint8Array(32).fill(n));
  const pay = (payer: Uint8Array) => owe({ ...cashOut("seller", ++total, 1n), payer });
  let went = 0;
  for (let i = 0; i < 12; i++) {
    pay(stranger!);
    went += drain().length;
  }
  assert.deepEqual([went, health().spaced], [10, 1]);
  // It goes at once, and what waits for the same account goes along.
  pay(app!);
  assert.deepEqual([drain(), health()], [["seller"], { waiting: 0, seconds: 0, failed: 0 }]);
  // Also when a stranger pays more while it is on its way.
  pay(app!);
  const sent = next()!;
  pay(stranger!);
  pay(app!);
  pay(stranger!);
  paid(sent);
  assert.equal(drain().length, 1);
  pay(app!);
  const last = next()!;
  pay(stranger!);
  paid(last);
  assert.deepEqual([drain(), health().spaced], [[], 1]);
  t.mock.timers.tick(24 * HOUR);
  assert.deepEqual(drain(), ["seller"]);
});

test("a payout that the hub pays in parts takes one turn", (t) => {
  const { drain, owe, next, paid, health } = taker(t, 2);
  owe(cashOut("a", 100n));
  for (const total of [30n, 60n, 90n]) {
    paid({ ...next()!, total });
    assert.deepEqual([health().waiting, health().spaced], [1, undefined]);
  }
  paid(next()!);
  // One more has the second turn, and another none.
  owe(cashOut("a", 101n, 1n));
  assert.deepEqual(drain(), ["a"]);
  owe(cashOut("a", 102n, 1n));
  assert.deepEqual([drain(), health().spaced], [[], 1]);
});

test("another number of payouts a day counts at once for those who wait already", (t) => {
  const { drain, take, health, again } = taker(t, 1);
  assert.equal(take(5), 1);
  again(1000);
  assert.deepEqual(drain(), ["greedy"]);
  assert.equal(take(500), 500);
  again(1);
  assert.equal(take(1), 0);
  // However low the number, nobody waits for more than a day.
  t.mock.timers.tick(24 * HOUR + 1);
  assert.deepEqual(drain(), ["greedy"]);
  assert.equal(take(1), 0);
  again();
  assert.deepEqual(drain(), ["greedy"]);
  assert.equal(health().spaced, undefined);
});

test("a lower number of payouts a day lets none of those who wait go before their turn", (t) => {
  const { drain, owe, health, again } = taker(t, 20);
  const ask = (n: number) => owe({ ...cashOut("shop", BigInt(n), 1n), player: new Uint8Array(32).fill(n), payer: new Uint8Array(32) });
  for (let n = 1; n <= 25; n++) ask(n);
  assert.equal(drain().length, 20);
  again(10);
  assert.deepEqual([drain(), health().spaced], [[], 5]);
  ask(26);
  assert.deepEqual([drain(), health().spaced], [[], 6]);
  t.mock.timers.tick(24 * HOUR + 1);
  assert.equal(drain().length, 6);
});

test("a lower number of payouts a day holds for what was asked while one was on its way, too", (t) => {
  const { drain, owe, next, paid, health, again } = taker(t, 2);
  owe(cashOut("shop", 1n, 1n));
  assert.equal(drain().length, 1);
  owe(cashOut("shop", 2n, 1n));
  const sent = next()!;
  owe(cashOut("shop", 3n, 1n));
  again(1);
  paid(sent);
  t.mock.timers.tick(12 * HOUR + 1);
  assert.deepEqual([drain(), health().spaced], [[], 1]);
  t.mock.timers.tick(12 * HOUR);
  assert.deepEqual([drain(), health().spaced], [["shop"], undefined]);
});

test("a payout whose turn has come waits like any other, however often a try gets no answer", (t) => {
  const { owe, next, health, owes, failed } = taker(t, 1);
  owe(cashOut("shop", 1n, 1n));
  owe({ ...cashOut("shop", 1n, 1n), player: new Uint8Array(32).fill(7), payer: cashOut("shop", 1n).player });
  failed(next()!, true, 13);
  assert.deepEqual([owes(), health().waiting, health().spaced], [false, 0, 1]);
  t.mock.timers.tick(24 * HOUR + 300_000);
  // Before anyone tries.
  assert.deepEqual([owes(), health().waiting, health().spaced], [true, 1, undefined]);
  assert(Math.abs(health().seconds - 300) <= 1, `${health().seconds}`);
  for (let i = 0; i < 20; i++) {
    const out = next();
    if (out) failed(out, false);
    t.mock.timers.tick(60_000);
  }
  assert.deepEqual([health().waiting, health().spaced], [1, undefined]);
  assert(Math.abs(health().seconds - 1500) <= 1, `${health().seconds}`);
});

for (const [before, after, daysOff, since] of [[2, undefined, 0, 0], [1, 100, 0, 0], [10, 20, 0, 0], [2, 3, 3, 70 * HOUR + 60_000]] as const) {
  test(`with ${after ?? "no number"} instead of ${before} payouts a day${daysOff ? ` after ${daysOff} days off` : ""}, one that may go now has waited since its turn, or since the start`, (t) => {
    const { take, owe, next, paid, failed, health, again } = taker(t, before);
    assert.equal(take(before + 1), before);
    t.mock.timers.tick(before === 10 ? HOUR : 10 * HOUR);
    owe(cashOut("waits", 1n));
    t.mock.timers.tick(60_000 + daysOff * 24 * HOUR);
    again(after);
    assert.deepEqual([health().waiting, health().spaced], [2, undefined]);
    assert(Math.abs(health().seconds - 60 - daysOff * 86_400) <= 1, `${health().seconds}`);
    const first = next()!;
    assert.equal(first.to, "waits");
    paid(first);
    assert(Math.abs(health().seconds - since / 1000) <= 1, `${health().seconds}`);
    const last = next()!;
    assert.equal(last.to, "greedy");
    // It stays so on disk.
    failed(last, false);
    t.mock.timers.tick(HOUR);
    again(after);
    assert(Math.abs(health().seconds - since / 1000 - 3600) <= 1, `${health().seconds}`);
  });
}

for (const after of [undefined, 100]) test(`payouts that a change to ${after ?? "no number"} a day sets free go behind whoever waited before that`, (t) => {
  const { owe, drain, health, again } = taker(t, 1);
  for (let n = 1; n <= 6; n++) owe({ ...cashOut("greedy", 1n, 1n), player: new Uint8Array(32).fill(n), payer: new Uint8Array(32) });
  assert.equal(drain().length, 1);
  t.mock.timers.tick(HOUR);
  owe({ ...cashOut("honest", 1n, 1n), player: new Uint8Array(32).fill(9) });
  t.mock.timers.tick(200_000);
  again(after);
  assert.deepEqual(health(), { waiting: 6, seconds: 200, failed: 0 });
  assert.deepEqual(drain(), ["honest", ...Array(5).fill("greedy")]);
});

for (const [after, first, last] of [[21, 0, 1303], [25, 0, 864], [39, 0, 37], [20, 72, 1440], [19, 152, 1440]] as const) {
  test(`with ${after} payouts a day instead of 20, each that waits keeps its place, and none waits longer for a higher number`, (t) => {
    const { owe, drain, health, again } = taker(t, 20);
    owe(...Array.from({ length: 40 }, (_, n) => ({ ...cashOut("shop", 1n, 1n), player: new Uint8Array(32).fill(n), payer: new Uint8Array(32) })));
    assert.deepEqual([drain().length, health().spaced], [20, 20]);
    again(after);
    const went: number[] = [];
    for (let minute = 0; minute <= 1441; minute++) {
      went.push(...drain().map(() => minute));
      t.mock.timers.tick(60_000);
    }
    assert.equal(went.length, 20);
    if (after >= 20) went.forEach((minute, n) => assert(minute <= 72 * (n + 1) + 1, `${n}: ${minute}`));
    assert(Math.abs(went[0]! - first) <= 1 && Math.abs(went.at(-1)! - last) <= 1, `${went}`);
  });
}

test("more turns than are taken at once come at the same time, and each is paid once", (t) => {
  const { owe, next, paid, owes, health, unpaid } = taker(t, 1);
  const [app, other] = [new Uint8Array(32), new Uint8Array(32).fill(1)];
  const ask = (n: number, payer: Uint8Array, to: string) => {
    const player = new Uint8Array(32).fill(2);
    new DataView(player.buffer).setUint32(0, n);
    return { ...cashOut(to, 1n, 1n), player, payer };
  };
  owe(...Array.from({ length: 2402 }, (_, n) => (n < 2301 ? ask(n, app, "shop") : ask(n, other, "friend"))));
  for (let i = 0; i < 2; i++) paid(next()!);
  assert.equal(health().spaced, 2400);
  t.mock.timers.tick(24 * HOUR + 60_000);
  const went: { to: string; id: string }[] = [];
  for (let left = 2400; left; left--) {
    // Some of them are in the row by now, and some still to be moved there.
    if (left > 2396) assert.deepEqual([owes(), health()], [true, { waiting: left, seconds: 60, failed: 0 }]);
    const out = next()!;
    went.push({ to: out.to, id: Buffer.from(out.player).toString("hex") });
    paid(out);
  }
  assert.deepEqual([next(), owes(), health().waiting, unpaid()], [undefined, false, 0, undefined]);
  assert.equal(new Set(went.map(({ id }) => id)).size, 2400);
  assert(went.slice(0, 20).some(({ to }) => to === "friend"), `${went.findIndex(({ to }) => to === "friend")}`);
});

test("payouts whose turn has come share the row with those who came since, and one payer's many hold up nobody", (t) => {
  const { owe, next, paid, health } = taker(t, 1);
  const [app, other] = [new Uint8Array(32), new Uint8Array(32).fill(1)];
  const player = (n: number) => new Uint8Array(32).fill(n % 200 + 2).fill(n >> 8, 0, 1).fill(n & 255, 1, 2);
  for (let n = 0; n < 1000; n++) owe({ ...cashOut("shop", 1n, 1n), player: player(n), payer: app });
  owe({ ...cashOut("friend", 1n, 1n), player: player(2000), payer: other });
  owe({ ...cashOut("friend", 1n, 1n), player: player(2001), payer: other });
  for (let i = 0; i < 2; i++) paid(next()!);
  assert.equal(health().spaced, 1000);
  t.mock.timers.tick(24 * HOUR + 1);
  // One more comes each time that one is paid.
  const went: string[] = [];
  for (let n = 0; n < 2000; n++) {
    owe({ ...cashOut(`new${n}`, 1n, 1n), player: player(3000 + n), payer: player(3000 + n) });
    const out = next()!;
    went.push(out.to);
    paid(out);
  }
  assert(went.slice(0, 20).includes("friend"), `${went.indexOf("friend")}`);
  assert(went.slice(0, 200).filter((to) => to.startsWith("new")).length >= 40);
  assert(went.filter((to) => to === "shop").length >= 900, `${went.filter((to) => to === "shop").length}`);
});

/** An account by its number, as the engine's events have real ones. */
const account = (n: number) => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n));
const coins = (n: number) => BigInt(n) * 10n ** 9n;

/** A session with 100 coins whose payouts are held by the rule of main.ts: too little on Stellar twice in a row holds them, enough once ends that. */
function counted(hub: PretendHub, engine: PretendEngine, file: string) {
  const state = { held: undefined as boolean | undefined, stolen: 0n };
  const b = open(hub, {}, engine, {}, file, () => state.held !== false, undefined, [XLM]);
  const sum = (all: Iterable<bigint>) => [...all].reduce((x, y) => x + y, 0n);
  let lacking = 0;
  const count = () => {
    const held = coins(100) - sum(hub.paid.values()) - state.stolen;
    const owed = coins(100) - sum(engine.exits.values()) + (b.payments.unpaid().get("xlm") ?? 0n);
    lacking = held < owed ? lacking + 1 : 0;
    if (lacking !== 1) state.held = lacking > 1;
  };
  return { ...b, state, count };
}

test("somebody who sends their own failed payout again has nobody else's held", async () => {
  const [hub, engine] = [new PretendHub(), new PretendEngine()];
  const [stranger, other] = [account(1), account(2)];
  const { cashOut: pay } = hub.calls;
  hub.calls.cashOut = async (out, signal) => {
    // It fails on the ledger, with its signatures in plain sight.
    if (out.to === stranger) throw Object.assign(new Refused("no trustline"), { fee: 100n });
    return pay(out, signal);
  };
  // As it was asked before each time.
  hub.calls.hub.paid = (async () => ({ result: 0n })) as never;
  const s = counted(hub, engine, owing([]));
  s.count();
  engine.exit(stranger, coins(50));
  await until("the refusal", () => s.events.some((e) => e.kind === "stuck" && e.what.includes(stranger)));
  hub.paid.set(stranger, coins(50));
  for (let i = 0; i < 3; i++) s.count();
  assert.equal(s.state.held, false);
  engine.exit(other, coins(1));
  await until("the other one", () => hub.paid.get(other) === coins(1));
  // What isn't there is still missed.
  s.state.stolen = coins(60);
  for (let i = 0; i < 2; i++) s.count();
  assert.equal(s.state.held, true);
  await s.stop();
});

test("the rest of a payout in parts can be sent by anyone, so it counts for nothing owed", (t) => {
  const payments = openPayments(owing([cashOut("a", coins(80))]));
  t.after(() => payments.close());
  const out = payments.next(false)!;
  payments.paid({ ...out, total: coins(50) }, out.total);
  assert.equal(payments.unpaid().size, 0);
  payments.owe([cashOut("a", coins(90), coins(10))]);
  assert.equal(Math.round(Number(payments.unpaid().get("xlm")) / 1e9), 10);
});

test("whoever pays thousands holds up nobody else, also after a restart", (t) => {
  const file = owing([]);
  let payments = openPayments(file);
  t.after(() => payments.close());
  const [crowd, one] = [8, 9].map((n) => new Uint8Array(32).fill(n));
  payments.owe(Array.from({ length: 2000 }, (_, i) => ({ ...cashOut(`many${i}`, 9n), payer: crowd })));
  const drain = (times: number) => Array.from({ length: times }, (_, i) => {
    const out = payments.next(i % 2 === 1)!;
    payments.paid(out);
    return out.to;
  });
  drain(20);
  payments.owe([{ ...cashOut("a", 1n), payer: one }]);
  assert(drain(8).includes("a"));
  payments.close();
  payments = openPayments(file);
  payments.owe([{ ...cashOut("b", 1n), payer: one }]);
  assert(drain(8).includes("b"));
  // And whoever has waited longest goes on being paid.
  drain(20);
  assert(!waiting(file).includes("many10"));
});

test("payouts held for a cash-out that an older version kept though it was paid go on once the hub was asked", async () => {
  const [hub, engine, file] = [new PretendHub(), new PretendEngine(), owing([])];
  const [a, b] = [account(1), account(2)];
  const db = new DatabaseSync(file);
  // As that version wrote one that was paid and then read again after a stop: like a new one.
  const put = db.prepare("INSERT INTO payment (token, player, recipient, total, amount, size, since, due, refusals) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)");
  for (const { token, player, to, total, amount } of [cashOut(a, coins(50)), cashOut(b, coins(30))]) put.run(token, player, to, `${total}`, `${amount}`, Number(amount), Date.now());
  db.close();
  engine.exits.set(a, coins(50)).set(b, coins(30));
  hub.paid.set(a, coins(50));
  let isAsked = false;
  const { paid } = hub.calls.hub;
  hub.calls.hub.paid = (async (of: never) => { await until("two counts", () => isAsked); return paid(of); }) as never;
  const s = counted(hub, engine, file);
  for (let i = 0; i < 2; i++) s.count();
  assert(s.state.held);
  isAsked = true;
  await until("the paid one to be cleared", () => waiting(file).length === 1);
  assert(s.state.held);
  assert.deepEqual(waiting(file), [b]);
  s.count();
  assert.equal(s.state.held, false);
  await until("the other to be paid", () => !waiting(file).length);
  assert.deepEqual([...hub.paid.values()], [coins(50), coins(30)]);
  await s.stop();
});

test("a refused cash-out that someone else then sends to Stellar is cleared, and what is missing is still seen", async () => {
  const [hub, engine, file] = [new PretendHub(), new PretendEngine(), owing([])];
  const s = counted(hub, engine, file);
  const [a, b] = [account(1), account(2)];
  hub.refusesPayment = () => true;
  s.count();
  engine.exit(a, coins(50));
  engine.exit(b, coins(30));
  await until("the refusals", () => s.payments.health().failed === 2);
  hub.paid.set(a, hub.signed.get(a)!);
  s.count();
  await s.clearPaid();
  assert.deepEqual(waiting(file), [b]);
  s.count();
  assert.equal(s.state.held, false);
  s.state.stolen = coins(1);
  for (let i = 0; i < 2; i++) s.count();
  assert(s.state.held);
  await s.clearPaid();
  s.count();
  assert(s.state.held);
  await s.stop();
});

test("while the hub does not say who was paid nobody is cleared", async () => {
  const hub = new PretendHub();
  hub.paid.set("a", 5n);
  hub.calls.hub.paid = (async () => { throw new Error("no answer"); }) as never;
  const file = owing([cashOut("a", 5n), cashOut("b", 3n)]);
  const b = open(hub, {}, undefined, {}, file, () => true);
  await b.clearPaid();
  assert.deepEqual(waiting(file), ["a", "b"]);
  assert(b.events.some((e) => e.kind === "retrying" && e.what === "asking who was paid"));
  await b.stop();
});

test("the hub is left alone twice as long after each failure in a row, up to a minute, and as before after an answer", () => {
  let rest = 0;
  const after = [true, true, true, true, true, true, false, true].map((hasFailed) => (rest = restAfter(rest, hasFailed)));
  assert.deepEqual(after, [5000, 10_000, 20_000, 40_000, 60_000, 60_000, 100, 5000]);
});

test("those who come while all are asked about wait for the next time, so that it ends", (t) => {
  const payments = openPayments(owing(Array.from({ length: 5 }, (_, i) => cashOut(`${i}`, 5n))));
  t.after(() => payments.close());
  const all = () => {
    const seen: string[] = [];
    for (const outs of payments.all(2)) {
      assert(seen.length < 20, "it never ends");
      seen.push(...outs.map(({ to }) => to));
      payments.owe([cashOut(`new ${seen.length}`, 5n), cashOut(`newer ${seen.length}`, 5n)]);
    }
    return seen;
  };
  assert.deepEqual(all(), ["0", "1", "2", "3", "4"]);
  assert.deepEqual(all().slice(0, 7), ["0", "1", "2", "3", "4", "new 2", "newer 2"]);
});

test("a hub that does not say who was paid is left alone for a while, and then asked about all the others", async () => {
  const hub = new PretendHub();
  const all = Array.from({ length: 25 }, (_, i) => `${i}`);
  for (const to of all) hub.paid.set(to, 5n);
  const { paid } = hub.calls.hub;
  let asked = 0;
  hub.calls.hub.paid = (async (of: never) => {
    if (++asked === 1) throw new Error("too many questions");
    return paid(of);
  }) as never;
  const file = owing(all.map((to) => cashOut(to, 5n)));
  const b = open(hub, {}, undefined, {}, file, () => true);
  await until("the first questions", () => waiting(file).length === 16);
  await clock.sleep(1000);
  assert.equal(asked, 10);
  assert.deepEqual(b.events.map((e) => e.kind), ["retrying"]);
  await until("the others", () => waiting(file).length === 1);
  assert.equal(asked, 25);
  await b.stop();
});

test("a cash-out that is cleared while its payout is on its way is paid once, and so is what comes meanwhile", async () => {
  const [hub, file] = [new PretendHub(), owing([cashOut("a", 50n)])];
  const { cashOut: send } = hub.calls;
  const sent: bigint[] = [];
  hub.calls.cashOut = async (out, signal) => {
    sent.push(out.total);
    const hash = await send(out, signal);
    if (sent.length === 1) {
      b.payments.owe([cashOut("a", 80n, 30n)]);
      await b.clearPaid();
      assert.deepEqual(waiting(file), ["a"]);
    }
    return hash;
  };
  const b = open(hub, {}, undefined, {}, file);
  await until("all to be paid", () => sent.length > 0 && !waiting(file).length);
  assert.deepEqual([sent, hub.paid.get("a")], [[50n, 80n], 80n]);
  assert(!b.events.some((e) => e.kind === "stuck"));
  await b.stop();
});

/** One player lost this to the one who asks for the cash-outs here. */
function won(amount: bigint) {
  const books = new Books(join(dir, `results ${files++}.db`), [XLM]);
  const { MintEvent, TransferEvent } = thruput_erc20_if.v0_1.events as any;
  MintEvent.decode = (e: any) => (e.topics.from ? null : e);
  TransferEvent.decode = (e: any) => (e.topics.from ? e : null);
  const [from, to] = [new Uint8Array(32).fill(1), new Uint8Array(32)];
  books.add([{ to: from }, { from, to }].map((topics) => ({ event: { address: XLM.engine, topics, fields: { amount } } }) as unknown as EngineEvent), 1n);
  return books;
}

test("what a player won is on the hub before it is paid, and results that fail hold up nobody else", async () => {
  const hub = new PretendHub();
  const results = (hub.calls.results = new PretendResults());
  const winner = toBase58(new Uint8Array(32) as ContractAddress);
  const { cashOut: send } = hub.calls;
  // The hub knows that "a" deposited theirs.
  hub.calls.cashOut = async (out, signal) => {
    if (out.to !== "a" && !results.said.has(`xlm ${winner}`)) throw new Refused("Error(Contract, #33)");
    return send(out, signal);
  };
  let fails = true;
  const { post } = results;
  results.post = async (all) => {
    if (fails) throw new Refused("Unbalanced");
    return post(all);
  };
  const books = won(coins(60));
  const b = open(hub, {}, undefined, {}, owing([cashOut("b", coins(50)), cashOut("a", coins(5))]), () => false, () => false, [], books);
  await until("the first", () => hub.paid.get("a") === coins(5));
  assert.equal(hub.paid.get("b"), undefined);
  // It is not refused, only late.
  assert.equal(b.payments.health().failed, 0);
  fails = false;
  await until("the second", () => hub.paid.get("b") === coins(50));
  assert.equal(results.said.get(`xlm ${winner}`), coins(60));
  assert.equal(b.health().results?.closed, undefined);
  await b.stop();
  books.close();
});

test("the first results after a start have in them all that was done before it", async () => {
  const hub = new PretendHub();
  const results = (hub.calls.results = new PretendResults());
  const engine = new PretendEngine();
  const books = won(coins(60));
  books.add([], 5n);
  const b = open(hub, {}, engine, {}, undefined, undefined, undefined, [], books, undefined, undefined, 5n);
  engine.tip = 4n;
  await clock.sleep(500);
  assert.equal(results.posts.length, 0);
  engine.tip = 5n;
  await until("the results", () => results.said.size === 2);
  await b.stop();
  books.close();
});

test("somebody else can send only what is signed for, not what was added since", (t) => {
  const payments = openPayments(owing([cashOut("a", coins(50))]));
  t.after(() => payments.close());
  const out = payments.next(false)!;
  payments.owe([cashOut("a", coins(80), coins(30))]);
  payments.failed(out, true, 13, true);
  assert.equal(Math.round(Number(payments.unpaid().get("xlm")) / 1e9), 30);
});

test("results go to the hub although cash-outs are held", async () => {
  const hub = new PretendHub();
  const results = (hub.calls.results = new PretendResults());
  const books = won(coins(60));
  const b = open(hub, {}, undefined, {}, owing([cashOut("a", coins(5))]), () => true, () => false, [], books);
  await until("the results", () => results.said.size === 2);
  assert.equal(hub.paid.size, 0);
  await b.stop();
  books.close();
});

test("once its operator is closed, nothing goes to Stellar any more, as whoever left has the same money here still", async () => {
  const hub = new PretendHub();
  const results = (hub.calls.results = new PretendResults());
  results.closed = true;
  const books = won(coins(60));
  const at = clock.now();
  const b = open(hub, {}, undefined, {}, owing([]), () => false, () => false, [], books);
  await until("the closing", () => b.events.some((e) => "why" in e && e.why === "closed"));
  // What was settled with that money, and what an app sends out of it.
  b.payments.owe([cashOut("a", coins(5))]);
  await clock.sleep(500);
  assert.deepEqual([hub.paid.size, results.posts.length, b.payments.health().waiting], [0, 0, 1]);
  assert.equal(b.events.filter((e) => "why" in e && e.why === "closed").length, 1);
  assert(clock.now() - at < 5000);
  await b.stop();
  books.close();
});

test("a paused operator still answers whoever asks for a sign of life", async () => {
  const hub = new PretendHub();
  const results = (hub.calls.results = new PretendResults());
  hub.paused = true;
  results.close_from = 20_100;
  const books = won(coins(60));
  const b = open(hub, {}, undefined, {}, owing([cashOut("a", coins(5))]), undefined, undefined, [XLM], books);
  await until("the pause", () => b.closed().xlm?.why === "paused");
  await until("the answer", () => results.close_from === null);
  assert.equal(hub.paid.size, 0);
  await b.stop();
  books.close();
});

test("what the hub has paid in part leaves the rest owed", async () => {
  const [hub, file] = [new PretendHub(), owing([cashOut("a", coins(80))])];
  hub.paid.set("a", coins(50));
  const b = open(hub, {}, undefined, {}, file, () => true);
  await b.clearPaid();
  assert.equal(Math.round(Number(b.payments.unpaid().get("xlm")) / 1e9), 30);
  // An older answer puts nothing back.
  b.payments.settle(cashOut("a", coins(80)), coins(20));
  assert.equal(Math.round(Number(b.payments.unpaid().get("xlm")) / 1e9), 30);
  await b.stop();
});

test("what is cleared while a payout is on its way is not taken off twice", (t) => {
  const payments = openPayments(owing([cashOut("a", coins(50))]));
  t.after(() => payments.close());
  const out = payments.next(false)!;
  payments.owe([cashOut("a", coins(80), coins(30))]);
  payments.settle(out, coins(50));
  payments.paid(out);
  assert.equal(Math.round(Number(payments.unpaid().get("xlm")) / 1e9), 30);
});

test("all who wait are asked about, a few at a time, and only those who were paid are cleared", async () => {
  const [hub, all] = [new PretendHub(), Array.from({ length: 35 }, (_, i) => `${i}`)];
  for (const to of all) if (Number(to) % 3 === 0) hub.paid.set(to, 5n);
  let [now, most] = [0, 0];
  const { paid } = hub.calls.hub;
  hub.calls.hub.paid = (async (of: never) => {
    most = Math.max(most, ++now);
    await clock.sleep(5);
    now--;
    return paid(of);
  }) as never;
  const file = owing(all.map((to) => cashOut(to, 5n)));
  const b = open(hub, {}, undefined, {}, file, () => true);
  await until("the first round", () => waiting(file).length === 23);
  await b.clearPaid();
  assert.deepEqual(waiting(file).toSorted(), all.filter((to) => Number(to) % 3).toSorted());
  assert.equal(most <= 20, true, `${most} at once in two rounds`);
  await b.stop();
});

/** Every order of what can happen to payouts, against sums of our own. */
test("whatever happens, a payout is made once, and payouts are held only while Stellar holds too little", async () => {
  let seed = 7;
  const dice = (sides: number) => (seed = (seed * 48271) % 2147483647) % sides;
  for (let round = 0; round < 5; round++) {
    const [hub, engine, file] = [new PretendHub(), new PretendEngine(), owing([])];
    const accounts = [1, 2, 3, 4].map(account);
    const barred = new Set<string>();
    hub.delay = 0;
    hub.refusesPayment = ({ to }) => barred.has(to);
    hub.trouble = () => (["before", "after"] as const)[dice(5)];
    let s = counted(hub, engine, file);
    s.count();
    for (let step = 0; step < 25; step++) {
      const to = accounts[dice(4)]!;
      const what = dice(6);
      if (what < 2) engine.exit(to, coins(1));
      else if (what === 2) barred.has(to) ? barred.delete(to) : barred.add(to);
      else if (what === 3) {
        barred.add(to);
        engine.exit(to, coins(1));
        // One whose last try got lost can wait long for its next.
        for (let i = 0; i < 50 && hub.signed.get(to) !== engine.exits.get(to); i++) await clock.sleep(10);
        // Someone else sends what was signed, once the account can take it.
        const signed = hub.signed.get(to) ?? 0n;
        if (signed > (hub.paid.get(to) ?? 0n)) hub.paid.set(to, signed);
      } else if (what === 4) {
        await s.stop();
        // All it saved was lost, so all is read again.
        s = counted(hub, engine, file);
      }
      await clock.sleep(dice(3) * 60);
      await s.clearPaid();
      for (let i = 0; i < 2; i++) s.count();
      assert(s.state.held === false, `${round}/${step}`);
      for (const [to, paid] of hub.paid) assert(paid <= engine.exits.get(to)!, "more was paid than was cashed out");
    }
    s.state.stolen = coins(100);
    for (let i = 0; i < 2; i++) s.count();
    assert(s.state.held, "a theft goes unseen");
    s.state.stolen = 0n;
    barred.clear();
    hub.trouble = () => undefined;
    // Those that were refused wait for up to ten minutes, but not after a start.
    await s.stop();
    s = counted(hub, engine, file);
    s.state.held = false;
    await until("all to be paid", () => !waiting(file).length && [...engine.exits].every(([to, total]) => hub.paid.get(to) === total));
    await s.stop();
  }
});

test("payments nobody can take do not keep a small one from its turn", async (t) => {
  stopTime(t);
  const hub = new PretendHub();
  const tried: string[] = [];
  // So slow that the first refused one is due again before the next is tried.
  hub.refusesPayment = ({ to }) => {
    tried.push(to);
    clock.pass(700_000);
    return to !== "real";
  };
  const cashOuts = Array.from({ length: 5 }, (_, i) => cashOut(`closed${i}`, 9n));
  const b = open(hub, {}, undefined, {}, owing([...cashOuts, cashOut("real", 1n)]));
  while (tried.length < 20 && !tried.includes("real")) await clock.sleep(10);
  await b.stop();
  assert.equal(hub.paid.get("real"), 1n);
});

test("payments that were refused before get one turn in ten, also after a restart", (t) => {
  const file = owing(Array.from({ length: 50 }, (_, i) => cashOut(`closed${i}`, 100n + BigInt(i))));
  const before = openPayments(file);
  for (let i = 0; i < 50; i++) before.failed(cashOut(`closed${i}`, 1n), true);
  assert.deepEqual(before.health(), { waiting: 0, seconds: 0, failed: 50 });
  assert.equal(before.owes(), false, "those would keep the session up for good");
  before.close();
  const payments = openPayments(file);
  t.after(() => payments.close());
  payments.owe(Array.from({ length: 27 }, (_, i) => cashOut(`new${i}`, 1n)));
  assert.equal(payments.health().waiting, 27);
  assert.equal(payments.owes(), true);
  const tried: string[] = [];
  for (let turn = 0; turn < 30; turn++) {
    const out = payments.next(turn % 2 === 1)!;
    tried.push(out.to);
    if (out.to.startsWith("new")) payments.paid(out);
    else payments.failed(out, true);
  }
  assert.equal(tried.filter((to) => to.startsWith("new")).length, 27, `${tried}`);
  // Nobody else waits, so they have every turn.
  assert(payments.next(false));
});

test("the largest of one token does not go before all of another", () => {
  const payments = openPayments(owing([]));
  payments.owe([...Array.from({ length: 20 }, (_, i) => ({ ...cashOut(`test${i}`, 10n ** 12n), token: "test" })), cashOut("tiny", 1n), cashOut("real", 900n)]);
  const tried: string[] = [];
  for (let turn = 0; turn < 6; turn++) {
    const out = payments.next(turn % 2 === 1)!;
    tried.push(out.to);
    payments.paid(out);
  }
  payments.close();
  assert(tried.includes("real"), `${tried}`);
});

test("a flood of tiny payments does not hold up a real one", async () => {
  const hub = new PretendHub();
  const paid: string[] = [];
  hub.refusesPayment = (out) => (paid.push(out.to), false);
  const cashOuts = Array.from({ length: 100 }, (_, i) => cashOut(`tiny${i}`, 1n));
  cashOuts.push(cashOut("real", 900n, 500n));
  const b = open(hub, {}, undefined, {}, owing(cashOuts));
  await until("all of them", () => paid.length === 101);
  await b.stop();
  assert(paid.indexOf("real") < 3);
  assert.equal(paid[0], "tiny0");
});

test("ten thousands of tiny payments are all kept, and hold up neither a real one nor the gateway", async () => {
  const hub = new PretendHub();
  const paid: string[] = [];
  hub.refusesPayment = (out) => (paid.push(out.to), paid.length > 50);
  const tiny = Array.from({ length: 50_000 }, (_, i) => cashOut(`tiny${i}`, 2n));
  const file = owing([cashOut("small", 1n), ...tiny, cashOut("real", 900n)]);
  const first = open(hub, {}, undefined, {}, file);
  const begun = [performance.now(), clock.now()] as const;
  await until("fifty of them", () => paid.length > 50);
  assert(performance.now() - begun[0] < 5000 && clock.now() - begun[1] < 5000);
  await first.stop();
  assert(paid.indexOf("real") < 3);
  assert.equal(waiting(file).length, 50_002 - 50);
  assert(first.saved.times < 10);
});

test("an exit during a payment, read twice, and read again after it was paid, is paid once", async () => {
  const file = owing([cashOut("a", 5n)]);
  const payments = openPayments(file);
  const first = payments.next(false)!;
  payments.failed(first, true);
  for (let i = 0; i < 2; i++) payments.owe([cashOut("a", 5n), cashOut("a", 8n, 3n)]);
  // Its earlier refusals are over, so the rest is due at once.
  payments.paid(first);
  assert.deepEqual(payments.next(true), cashOut("a", 8n, 3n));
  payments.paid(payments.next(true)!);
  assert.equal(payments.next(true), undefined);
  const huge = 2n ** 100n;
  payments.owe([cashOut("a", 5n), cashOut("b", huge)]);
  assert.equal(payments.next(true)!.total, huge);
  payments.close();
  const hub = new PretendHub();
  hub.paid.set("a", 8n);
  const b = open(hub, {}, undefined, {}, file);
  await until("both", () => !waiting(file).length);
  await b.stop();
  assert.deepEqual([...hub.paid], [["a", 8n], ["b", huge]]);
});

test("payments that Stellar refuses hold up nobody, however large and however often a little more is owed", (t) => {
  stopTime(t);
  const payments = openPayments(owing([cashOut("bad", 1_000_000n), cashOut("bad2", 1n)]));
  t.after(() => payments.close());
  for (let i = 0; i < 2; i++) payments.failed(payments.next(false)!, true);
  t.mock.timers.tick(3_600_000);
  payments.owe(Array.from({ length: 12 }, (_, i) => cashOut(`good${i}`, 1000n)));
  const went: string[] = [];
  for (let turn = 1; turn <= 13; turn++) {
    t.mock.timers.tick(1000);
    payments.owe([cashOut("bad", 1_000_000n + BigInt(turn), 1n), cashOut("bad2", BigInt(turn + 1), 1n)]);
    const out = payments.next(turn % 2 === 1)!;
    went.push(out.to);
    if (out.to.startsWith("bad")) payments.failed(out, true);
    else payments.paid(out);
  }
  assert.equal(went.filter((to) => to.startsWith("good")).length, 12);
  assert.deepEqual(payments.health(), { waiting: 0, seconds: 0, failed: 2 }, "a refusal long ago does not look like a payout that is stuck");
});

test("a payment that was too small for a new account goes at once when more is owed", (t) => {
  stopTime(t);
  const payments = openPayments(owing([cashOut("new", 5n)]));
  t.after(() => payments.close());
  for (let i = 0; i < 12; i++) {
    payments.failed(payments.next(false)!, true);
    t.mock.timers.tick(600_000);
  }
  payments.failed(payments.next(false)!, true);
  payments.owe([cashOut("new", 5n)]);
  assert.equal(payments.next(false), undefined, "nothing more is owed");
  payments.owe([cashOut("new", 12n, 7n)]);
  assert.deepEqual(payments.health(), { waiting: 0, seconds: 0, failed: 1 });
  assert.equal(payments.unpaid().get("xlm"), 11n);
  const out = payments.next(false)!;
  assert.deepEqual(out, cashOut("new", 12n));
  assert.equal(payments.unpaid().size, 0, "it may be paid by now");
  // Another one while it is on its way.
  payments.owe([cashOut("new", 13n, 1n)]);
  assert.equal(payments.unpaid().size, 0);
  payments.failed(out, true);
  const more = payments.next(false)!;
  assert.deepEqual(more, cashOut("new", 13n), "that one may be enough");
  payments.failed(more, true);
  assert.equal(payments.next(false), undefined);
  t.mock.timers.tick(600_000);
  assert.deepEqual(payments.next(false), cashOut("new", 13n));
});

test("the last reason Stellar gave for a refused cash-out is kept until it is paid", () => {
  const file = owing(["line", "small", "full", "odd"].map((to) => cashOut(to, 5n)));
  let payments = openPayments(file);
  const why: Record<string, number> = { line: NO_TRUSTLINE, small: TOO_LITTLE, full: FULL_OR_FROZEN, odd: 10 };
  for (let i = 0; i < 4; i++) {
    const out = payments.next(false)!;
    payments.failed(out, true, why[out.to]);
    // That Stellar could not be reached says nothing of the account.
    payments.failed(out, false);
  }
  payments.close();
  payments = openPayments(file);
  assert.deepEqual(payments.health(), { waiting: 0, seconds: 0, failed: 4, noTrustline: 1, tooLittle: 1, fullOrFrozen: 1 });
  payments.failed(cashOut("small", 5n), true, 0);
  payments.paid(cashOut("line", 5n));
  assert.deepEqual(payments.health(), { waiting: 0, seconds: 0, failed: 3, fullOrFrozen: 1 });
  for (const to of ["full", "odd"]) payments.failed(cashOut(to, 5n), true, UNSURE);
  assert.equal(payments.health().fullOrFrozen, 1, "nobody could be asked, so what was known stays");
  payments.close();
});

test("a reason that no longer holds is forgotten", () => {
  const payments = openPayments(owing(["line", "more"].map((to) => cashOut(to, 5n))));
  for (const to of ["line", "more"]) payments.failed(cashOut(to, 5n), true, NO_TRUSTLINE);
  // It has a trustline by now, as the token refuses it for something else.
  payments.failed(cashOut("line", 5n), true, UNSURE);
  assert.equal(payments.health().noTrustline, 1);
  payments.owe([cashOut("more", 9n)]);
  payments.paid(cashOut("more", 5n));
  payments.failed(cashOut("more", 9n), true, UNSURE);
  assert.deepEqual([payments.health().failed, payments.health().noTrustline], [2, undefined]);
  payments.close();
});

test("refusals kept from before the account's side was told from the hub's count as the account's until the next try", () => {
  const file = owing(["old", "older"].map((to) => cashOut(to, 5n)));
  const db = new DatabaseSync(file);
  db.exec("UPDATE payment SET refusals = 3, tries = 3, why = CASE recipient WHEN 'old' THEN 10 ELSE 11 END; PRAGMA application_id = 0");
  db.close();
  let payments = openPayments(file);
  assert.equal(payments.health().fullOrFrozen, 2);
  payments.failed(cashOut("old", 5n), true, 10);
  payments.close();
  payments = openPayments(file);
  assert.equal(payments.health().fullOrFrozen, 1, "one from now on is not taken for an old one");
  payments.close();
});

test("of two that Stellar refused, one that is owed more before each turn does not keep the other from being paid", (t) => {
  stopTime(t);
  for (const isBusy of [false, true]) {
    const payments = openPayments(owing([cashOut("never", 5n), cashOut("later", 5n)]));
    t.after(() => payments.close());
    for (let i = 0; i < 2; i++) payments.failed(payments.next(false)!, true);
    let [never, later] = [0, 0];
    let paid = 0;
    for (let turn = 1; turn <= 2000 && !paid; turn++) {
      t.mock.timers.tick(1000);
      if (isBusy) payments.owe([cashOut("other", BigInt(turn), 1n)]);
      payments.owe([cashOut("never", 5n + BigInt(turn), 1n)]);
      const out = payments.next(turn % 2 === 1)!;
      if (out.to === "never") never++;
      if (out.to === "later") later++;
      // Its account can take the money from here on.
      if (out.to === "other" || (out.to === "later" && turn > 1000)) payments.paid(out);
      else payments.failed(out, true);
      if (out.to === "later" && turn > 1000) paid = turn;
    }
    assert.ok(paid && paid <= 1650, `paid at turn ${paid}, after ${later} tries`);
    assert.ok(never > later);
    assert.equal(payments.health().failed, 1);
  }
});

test("those who wait for a cash-out are owed it, but for one that may have been paid", (t) => {
  const file = owing([cashOut("a", 3n * 10n ** 9n), { ...cashOut("b", 5n * 10n ** 9n), token: "test" }]);
  let payments = openPayments(file);
  t.after(() => payments.close());
  const owed = (token: string) => Math.ceil(Number(payments.unpaid().get(token) ?? 0n) / 1e9);
  assert.deepEqual([owed("xlm"), owed("test")], [3, 5]);
  const first = payments.next(false)!;
  assert.deepEqual([owed("xlm"), owed("test")], [0, 5]);
  // Nobody knows whether it was paid: not after the answer was lost, nor after a restart.
  payments.failed(first, false);
  payments.close();
  payments = openPayments(file);
  assert.deepEqual([owed("xlm"), owed("test")], [0, 5]);
  assert.deepEqual(payments.next(false), first);
  // Nor whether somebody else can send the first try.
  payments.failed(first, true);
  assert.equal(owed("xlm"), 0);
  payments.paid(first);
  assert.deepEqual([...payments.unpaid().keys()], ["test"]);
});

test("after an hour without Stellar a payment is tried within half a minute", (t) => {
  stopTime(t);
  const payments = openPayments(owing([cashOut("a", 1n)]));
  t.after(() => payments.close());
  for (let i = 0; i < 120; i++) {
    payments.failed(cashOut("a", 1n), false);
    assert.equal(payments.next(false), undefined);
    t.mock.timers.tick(30_000);
    assert(payments.next(false));
  }
});

test("those who waited while Stellar could not be reached stay first, and are said to wait", (t) => {
  stopTime(t);
  const file = owing([]);
  let payments = openPayments(file);
  t.after(() => payments.close());
  const day = 86_400_000;
  for (const to of ["first", "second"]) {
    payments.owe([cashOut(to, 1n)]);
    t.mock.timers.tick(1000);
  }
  for (let passed = 0; passed < day; passed += 1_800_000) {
    for (let out; (out = payments.next(false)); ) payments.failed(out, false);
    t.mock.timers.tick(1_800_000);
  }
  payments.close();
  payments = openPayments(file);
  payments.owe([cashOut("late", 1n)]);
  assert.deepEqual(payments.health(), { waiting: 3, seconds: day / 1000 + 2, failed: 0 });
  const paid = [1, 2, 3].map(() => {
    const out = payments.next(false)!;
    payments.paid(out);
    return out.to;
  });
  assert.deepEqual(paid, ["first", "second", "late"]);
});

test("a payments file of every older kind is read, and yesterday's payout goes before today's", () => {
  const [HOUR, now] = [3_600_000, Date.now()];
  const base = "token TEXT NOT NULL, player BLOB NOT NULL, recipient TEXT NOT NULL, total TEXT NOT NULL, amount TEXT NOT NULL, size REAL NOT NULL, due INTEGER NOT NULL, refusals INTEGER NOT NULL";
  const since = ", tries INTEGER NOT NULL DEFAULT 0, since INTEGER NOT NULL DEFAULT 0";
  const why = `${since}, why INTEGER NOT NULL DEFAULT 0`;
  const lanes = `${why}, asked TEXT NOT NULL DEFAULT '', next INTEGER NOT NULL DEFAULT 0, payer BLOB NOT NULL DEFAULT x'', lane INTEGER NOT NULL DEFAULT 0, shown REAL NOT NULL DEFAULT 0`;
  for (const [columns, mark] of [["", 0], [since, 0], [why, 0], [why, 1], [lanes, 0], [lanes, 1]] as const) for (const most of [undefined, 1]) {
    const [hasSince, hasWhy, hasLanes] = [columns !== "", columns === why || columns === lanes, columns === lanes];
    const file = join(mkdtempSync(join(tmpdir(), "payments-")), "payments.db");
    const old = new DatabaseSync(file);
    // The other version's number is how many payouts a day it allowed.
    old.exec(`CREATE TABLE payment (${base}${columns}, PRIMARY KEY (token, player, recipient)); PRAGMA application_id = ${mark}; PRAGMA user_version = ${hasLanes ? most ?? 0 : 0}`);
    const put = (to: string, total: bigint, at: number, more: Record<string, number> = {}) => {
      const { token, player, amount } = cashOut(to, total);
      const row = {
        token, player, recipient: to, total: `${total}`, amount: `${amount}`, size: Number(amount), due: hasSince ? 0 : at, refusals: 0,
        ...(hasSince && { tries: more.refusals ?? 0, since: at }), ...(hasLanes && { asked: `${total}`, payer: player }), ...more,
      };
      old.prepare(`INSERT INTO payment (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));
    };
    put("today", 7n, now - HOUR);
    put("yesterday", 5n, now - 24 * HOUR);
    put("full", 3n, now - 30 * HOUR, { refusals: 3, ...(hasWhy && { why: 10 }) });
    // Those whose holder has had its share of a day: the turn of one has come, and the other's comes tomorrow.
    if (hasLanes) for (const [to, due] of [["turn", now - HOUR], ["later", now + 12 * HOUR]] as const) put(to, 2n, now - 20 * HOUR, { refusals: 1, why: -1, due });
    old.close();

    let payments = openPayments(file, most);
    const kind = `${columns}, ${mark}, ${most}`;
    const { waiting, seconds, failed, fullOrFrozen } = payments.health();
    assert.deepEqual([waiting, failed, fullOrFrozen], [hasLanes ? 3 : 2, 1, hasWhy && !mark ? 1 : undefined], kind);
    assert(seconds >= 86_400 && seconds < 86_500, `${seconds} s, ${kind}`);
    const take = () => {
      const out = payments.next(false);
      return out && ([out.to, out.total, out.amount] as const);
    };
    assert.deepEqual(take(), ["yesterday", 5n, 5n], kind);
    payments.paid(cashOut("yesterday", 5n));
    assert.deepEqual(take(), ["today", 7n, 7n], kind);
    payments.paid(cashOut("today", 7n));
    if (hasLanes) {
      assert.deepEqual(take(), ["turn", 2n, 2n], kind);
      // It couldn't be sent, so it waits a moment as any other does.
      payments.failed(cashOut("turn", 2n), false);
    }
    assert.deepEqual(take(), ["full", 3n, 3n], kind);
    payments.failed(cashOut("full", 3n), true, 10);
    assert.equal(take(), undefined, kind);
    payments.close();
    payments = openPayments(file, most);
    assert.deepEqual([payments.health().waiting, payments.health().failed, payments.health().fullOrFrozen], [Number(hasLanes), 1, undefined], kind);
    payments.close();
  }
});

test("the day of who cashes out often goes by Stellar's time, whatever the computer's clock is set to", (t) => {
  const [set, HOUR] = [stopTime(t), 3_600_000];
  const file = owing([]);
  const open = (clock: Pick<Clock, "time" | "now"> = realClock) => new Payments(file, 1, clock);
  let payments = open(ledgerClock(Date.now()));
  t.after(() => payments.close());
  let total = 0n;
  const take = () => {
    const out = payments.next(false);
    if (out) payments.paid(out);
    return out?.to;
  };
  const ask = (to: string) => (payments.owe([cashOut(to, ++total, 1n)]), take());
  const all = Array.from({ length: 50 }, (_, i) => `${i}`);
  for (const to of all) assert.deepEqual([ask(to), ask(to)], [to, undefined]);
  for (const hours of [-1, -12, -48, 1, 72, 365 * 24]) {
    set(hours * HOUR);
    assert.deepEqual([take(), ask("0"), ask(`new ${hours}`), ask(`new ${hours}`)], [undefined, undefined, `new ${hours}`, undefined], `${hours}`);
    // Also over a start, which has the time from Stellar.
    payments.close();
    payments = open(ledgerClock(Date.now() - hours * HOUR));
    assert.equal(take(), undefined, `${hours}`);
    set(-hours * HOUR);
    assert.equal(take(), undefined, `${hours}`);
  }
  t.mock.timers.tick(24 * HOUR - 1000);
  assert.equal(take(), undefined);
  t.mock.timers.tick(2000);
  const paid = [];
  for (let to; (to = take()); ) paid.push(to);
  assert.equal(paid.length, 56);
  // An earlier version went by the computer's clock.
  payments.close();
  set(365 * 24 * HOUR);
  payments = open();
  assert.deepEqual([ask("ahead"), ask("ahead")], ["ahead", undefined]);
  payments.close();
  set(-365 * 24 * HOUR);
  payments = open(ledgerClock(Date.now()));
  assert.equal(take(), undefined);
  t.mock.timers.tick(24 * HOUR + 1000);
  assert.deepEqual([take(), take()], ["ahead", undefined]);
});

test("a clock that is behind for a moment gives nobody more than their share of the day", (t) => {
  const [set, HOUR] = [stopTime(t), 3_600_000];
  for (const [most, hours] of [[1, 5 / 60], [5, 20], [5, 72]] as const) {
    const payments = new Payments(owing([]), most, ledgerClock(Date.now()));
    t.after(() => payments.close());
    const holders = Array.from({ length: 10 }, (_, i) => `${i}`);
    let total = 0n;
    const round = () => {
      let went = 0;
      for (const to of holders) {
        payments.owe([cashOut(to, ++total, 1n)]);
        for (let out; (out = payments.next(false)); payments.paid(out)) went++;
      }
      return went;
    };
    const all = Array.from({ length: most + 1 }, round);
    set(-hours * HOUR);
    all.push(round());
    set(hours * HOUR);
    all.push(round());
    assert.deepEqual(all, [...Array(most).fill(10), 0, 0, 0]);
  }
});

test("who asks again during each payment goes last each time, also after an earlier version's clock ran ahead", (t) => {
  const set = stopTime(t);
  const file = owing([]);
  let payments = openPayments(file);
  set(3_600_000);
  payments.owe([1, 2, 3, 4, 5].map((n) => cashOut(`${n}`, 1n)));
  payments.close();
  set(-3_600_000);
  payments = new Payments(file, undefined, ledgerClock(Date.now()));
  t.after(() => payments.close());
  const order = [];
  for (let total = 2n; order.length < 6; total++) {
    const out = payments.next(false)!;
    order.push(out.to);
    if (out.to === "1") payments.owe([cashOut("1", total, 1n)]);
    payments.paid(out);
  }
  assert.deepEqual(order, ["1", "2", "3", "4", "5", "1"]);
});

test("what was asked for beside a payout on its way waits no longer than a day after an earlier version's clock ran ahead", (t) => {
  const [set, MONTH] = [stopTime(t), 30 * 86_400_000];
  const file = owing([]);
  set(MONTH);
  let payments = openPayments(file, 1);
  payments.owe([cashOut("a", 1n)]);
  const out = payments.next(false)!;
  payments.owe([cashOut("a", 2n, 1n)]);
  payments.close();
  set(-MONTH);
  payments = new Payments(file, 1, ledgerClock(Date.now()));
  t.after(() => payments.close());
  payments.paid(out);
  assert.equal(payments.next(false), undefined);
  t.mock.timers.tick(86_400_000 + 1000);
  assert.equal(payments.next(false)?.total, 2n);
});

test("Stellar's time goes on evenly, and catches up with its ledgers after the computer slept", (t) => {
  const set = stopTime(t);
  const start = Date.now();
  const clock = ledgerClock(start);
  set(-7_200_000);
  t.mock.timers.tick(5000);
  // That ledger closed a while ago.
  clock.heard(Math.floor(start / 1000) - 20);
  clock.heard(NaN);
  assert.equal(clock.time(), start + 5000);
  clock.heard(Math.floor(start / 1000) + 3600);
  assert.equal(clock.time(), Math.floor(start / 1000) * 1000 + 3_600_000);
});

test("cash-outs kept by an older version are paid", () => {
  const file = owing([]);
  const old = new DatabaseSync(file);
  old.exec(`
    DROP TABLE payment;
    CREATE TABLE payment (
      token TEXT NOT NULL, player BLOB NOT NULL, recipient TEXT NOT NULL,
      total TEXT NOT NULL, amount TEXT NOT NULL, size REAL NOT NULL,
      due INTEGER NOT NULL, refusals INTEGER NOT NULL,
      PRIMARY KEY (token, player, recipient)
    );
    CREATE INDEX new_by_due ON payment (due) WHERE refusals = 0;`);
  const { token, player } = cashOut("a", 5n);
  old.prepare("INSERT INTO payment VALUES (?, ?, 'a', '5', '5', 5, 1000, 0)").run(token, player);
  old.close();
  const payments = openPayments(file);
  assert.deepEqual(payments.next(false), cashOut("a", 5n));
  payments.close();
});

test("cash-outs that Stellar refused before the reason was kept stay as they are, and have one from the next try", () => {
  const file = owing([cashOut("a", 5n), cashOut("b", 7n), cashOut("c", 9n)]);
  let payments = openPayments(file);
  for (const n of [1, 2]) payments.failed(payments.next(false)!, true, n);
  const owed = payments.unpaid();
  payments.close();
  const db = new DatabaseSync(file);
  db.exec("DROP INDEX spaced_by_due; ALTER TABLE payment DROP COLUMN why");
  const rows = () => db.prepare("SELECT token, recipient, total, amount, refusals, tries, since FROM payment ORDER BY recipient").all();
  const before = rows();
  payments = openPayments(file);
  assert.deepEqual(rows(), before);
  assert.deepEqual([payments.health().failed, payments.health().noTrustline, payments.unpaid()], [2, undefined, owed]);
  payments.failed(cashOut("a", 5n), true, 13);
  assert.deepEqual([payments.health().failed, payments.health().noTrustline], [2, 1]);
  payments.close();
  db.close();
});

test("a clock that is behind for a moment changes nothing about how long somebody has waited", (t) => {
  const set = stopTime(t);
  const payments = openPayments(owing([]));
  t.after(() => payments.close());
  payments.owe([cashOut("first", 1n)]);
  t.mock.timers.tick(10_000);
  set(-7_200_000);
  assert.equal(payments.health().seconds, 10);
  payments.next(false);
  payments.owe([cashOut("second", 1n)]);
  set(7_200_000);
  assert.equal(payments.health().seconds, 10);
  payments.paid(cashOut("first", 1n));
  assert.equal(payments.health().seconds, 10);
  assert.equal(payments.next(false)!.to, "second");
});

test("a clock that ran an hour ahead and is set right holds up no cash-out, and nobody who waited is forgotten", (t) => {
  const set = stopTime(t);
  const file = owing([]);
  let payments = openPayments(file);
  t.after(() => payments.close());
  set(3_600_000);
  payments.owe([cashOut("refused", 1n), cashOut("unanswered", 1n)]);
  payments.failed(payments.next(false)!, true);
  payments.failed(payments.next(false)!, false);
  set(-3_600_000);
  assert.equal(payments.next(false), undefined);
  t.mock.timers.tick(2000);
  assert.deepEqual([payments.next(false)!.to, payments.next(false)!.to], ["unanswered", "unanswered"]);
  payments.owe([cashOut("new", 1n)]);
  t.mock.timers.tick(400_000);
  assert.equal(payments.health().seconds, 402);
  assert.equal(payments.next(false)!.to, "unanswered", "who waited longer goes first");
  // Also if it's set right while the session is off.
  set(3_600_000);
  payments.owe([cashOut("later", 1n)]);
  payments.close();
  set(-3_600_000);
  payments = openPayments(file);
  for (const out of [cashOut("unanswered", 1n), cashOut("new", 1n)]) payments.paid(out);
  payments.owe([cashOut("last", 1n)]);
  assert.equal(payments.next(false)!.to, "later");
});

test("one who exits again during each of their payments does not keep the others waiting", (t) => {
  stopTime(t);
  const payments = openPayments(owing([cashOut("again", 1n)]));
  t.after(() => payments.close());
  const paid: string[] = [];
  let total = 1n;
  for (let turn = 0; turn < 8; turn++) {
    const out = payments.next(turn % 2 === 1)!;
    t.mock.timers.tick(5000);
    if (turn === 0) payments.owe([cashOut("small", 1n), cashOut("large", 5n)]);
    if (out.to === "again") payments.owe([cashOut("again", (total += 9n), 9n)]);
    payments.paid(out);
    paid.push(out.to);
  }
  assert(paid.includes("small") && paid.includes("large"), `${paid}`);
});

test("past a thousand waiting actions the rest are reported, and every state lands", async () => {
  const hub = new PretendHub();
  hub.give(app, 1n);
  hub.behind = true;
  const engine = new PretendEngine();
  for (let n = 1n; n <= 1010n; n++) engine.commit([1n], n, [`${n}`]);
  const b = open(hub, {}, engine);
  await until("the reports", () => b.events.filter((e) => e.kind === "stuck").length === 10);
  hub.behind = false;
  await until("the last", () => hub.records.get(`${app}/1`)!.commits === 1010n, 20);
  await b.stop();
  assert.equal(hub.ran.length, 1000);
});

test("large states with actions are bounded by size, and written once a second", async () => {
  const hub = new PretendHub();
  hub.give(app, 1n);
  hub.behind = true;
  const engine = new PretendEngine();
  const b = open(hub, {}, engine);
  const start = clock.now();
  for (let n = 1n; n <= 400n; n++) {
    engine.commit([1n], n, [`${n}`], Buffer.alloc(4096));
    if (n % 40n === 0n) await clock.sleep(200);
  }
  await until("the reports", () => b.events.some((e) => e.kind === "stuck"));
  await until("a save", () => Boolean(b.saved.current?.bundles.length));
  assert.ok(b.saved.times <= (clock.now() - start) / 1000 + 1, `${b.saved.times} saves`);
  const bytes = b.saved.current!.bundles.flatMap((x) => x.commits).reduce((n, c) => n + c.state.length, 0);
  assert.ok(bytes < 1_100_000, `${bytes} bytes wait`);
  hub.behind = false;
  await until("the last", () => hub.records.get(`${app}/1`)!.commits === 400n, 20);
  await b.stop();
  assert.ok(hub.ran.length > 200 && hub.ran.length < 300);
});

test("what waits for many busy apps together is bounded too", async () => {
  const hub = new PretendHub();
  hub.behind = true;
  const engine = new PretendEngine();
  const apps = Array.from({ length: 100 }, (_, i) => toEngine(StrKey.encodeContract(Buffer.alloc(32, i + 1))));
  for (let n = 1n; n <= 8n; n++) {
    apps.forEach((from, i) => {
      const actions = Array.from({ length: 10 }, () => "x".repeat(16_000));
      engine.commit([BigInt(i + 1)], n, actions, undefined, undefined, from);
    });
  }
  const b = open(hub, {}, engine);
  await until("a save", () => Boolean(b.saved.current?.bundles.length), 60);
  await b.stop();
  const { bundles } = b.saved.current!;
  const bytes = bundles.flatMap((x) => x.actions).reduce((n, a) => n + a.data.length, 0);
  assert.ok(bytes < 20_000_000, `${bytes} bytes wait`);
  for (const from of apps) assert.ok(bundles.some((x) => x.app === fromEngine(from) && x.actions.length));
});

test("a refusal that passes does not cost an action", async () => {
  const hub = new PretendHub();
  hub.give("a", 1n);
  const start = clock.now();
  hub.refuses = () => clock.now() - start < 1500 && "not now";
  const b = open(hub, { bundles: [bundle("a", 1n, 1n, "win")] });
  await until("the commit", () => hub.records.get("a/1")!.commits === 1n);
  await b.stop();
  assert.deepEqual(hub.ran, ["win"]);
});

test("an app that never answers holds up only itself", async () => {
  const back: number[] = [];
  const receive = FlybyPort.v0_1.receive.entrypoint;
  const wallet = {
    executeAndWait: async ({ invocation }: any, { timeoutMs }: any) => {
      const arrival = invocation.calldata[0];
      const offered = Buffer.from(receive).equals(Buffer.from(invocation.entrypoint));
      if (!offered) back.push(arrival);
      else if (arrival < 10) {
        await clock.sleep(timeoutMs);
        throw new Error("no answer");
      }
    },
  };
  const offer = (arrival: number) => ({
    arrival: BigInt(arrival),
    engineApp: new Uint8Array(32).fill(arrival < 10 ? 1 : 2),
    app,
    key: new Uint8Array(1),
    state: new Uint8Array(1),
    data: new Uint8Array(0),
  });
  const silent = [1, 2, 3, 4, 5];
  const b = open(new PretendHub(), { offers: [...silent, 10, 11, 12].map(offer) }, undefined, wallet);
  const arrived = () => b.events.filter((e) => e.kind === "arrived");
  await until("the good app's", () => arrived().length === 3, 1);
  assert(arrived().every((e) => e.arrival >= 10n && !e.refused));
  // Given up on once, it does not get the full time for each record behind the first.
  await until("the silent app's", () => arrived().length === 8, 12);
  await b.stop();
  assert.deepEqual(back, silent);
  assert.deepEqual(b.saved.current!.offers, []);
});

test("a record goes back to Stellar while the session has no room for it", async () => {
  const offered: boolean[] = [];
  const receive = FlybyPort.v0_1.receive.entrypoint;
  const wallet = { executeAndWait: async ({ invocation }: any) => void offered.push(Buffer.from(receive).equals(Buffer.from(invocation.entrypoint))) };
  const offer = { arrival: 1n, engineApp: new Uint8Array(32).fill(1), app, key: new Uint8Array(1), state: new Uint8Array(1), data: new Uint8Array(0) };
  const b = open(new PretendHub(), { offers: [offer] }, undefined, wallet, undefined, undefined, () => true);
  const arrived = () => b.events.find((e) => e.kind === "arrived");
  await until("it", () => !!arrived(), 5);
  await b.stop();
  assert.match(arrived()!.refused!, /full/);
  assert.deepEqual(offered, [false]);
});

test("a record Stellar will not take holds up nobody while they keep committing", async () => {
  const hub = new PretendHub();
  hub.give(app, 1n);
  hub.give(app, 2n);
  hub.delay = 100;
  hub.refuses = (b) => b.commits.some((c) => c.delegation === 1n) && "app trapped";
  const engine = new PretendEngine();
  const b = open(hub, {}, engine);
  engine.commit([1n, 2n], 1n);
  let n = 1n;
  const stopPlay = every(20, () => engine.commit([2n], ++n));
  await until("commits during play", () => hub.records.get(`${app}/2`)!.commits > 5n, 15).finally(stopPlay);
  await b.stop();
  assert(b.events.some((e) => e.kind === "stuck" && e.what.endsWith(" of 1")));
});

test("a refused bundle with an action is split while others keep committing", async () => {
  const hub = new PretendHub();
  for (const d of [1n, 2n, 3n, 4n, 5n]) hub.give(app, d);
  hub.delay = 100;
  hub.refuses = (b) => b.commits.some((c) => c.delegation <= 2n) && "app trapped";
  const engine = new PretendEngine();
  const b = open(hub, {}, engine);
  engine.commit([1n], 1n);
  await until("the hold", () => b.events.some((e) => e.kind === "stuck"));
  engine.commit([2n, 3n], 1n, ["act"]);
  engine.commit([4n], 1n);
  let n = 0n;
  const stopPlay = every(60, () => engine.commit([5n], ++n, ["tap"]));
  try {
    const landed = (d: bigint) => hub.records.get(`${app}/${d}`)!.commits;
    await until("the rest", () => landed(3n) === 1n && landed(4n) === 1n && landed(5n) > 0n, 25);
  } finally {
    stopPlay();
    await b.stop();
  }
});

test("an action outlives a refusal it did not cause", async () => {
  for (const bad of [1n, 2n]) {
    const hub = new PretendHub();
    hub.give("a", 1n);
    hub.give("a", 2n);
    let trapped = true;
    hub.refuses = (b) => trapped && b.commits.some((c) => c.delegation === bad) && "app trapped";
    const b = open(hub, { bundles: [together(bundle("a", 1n, 1n, "win"), bundle("a", 2n, 1n))] });
    await until("the good one", () => hub.records.get(`a/${3n - bad}`)!.commits === 1n, 20);
    await until("the hold", () => b.events.some((e) => e.kind === "stuck"), 20);
    trapped = false;
    await until("the bad one", () => hub.records.get(`a/${bad}`)!.commits === 1n, 20);
    await b.stop();
    assert.deepEqual(hub.ran, ["win"]);
  }
});

test("an action never runs for a record Stellar did not take", async () => {
  const hub = new PretendHub();
  hub.give("a", 1n);
  hub.give("a", 2n);
  hub.refuses = (b) => b.commits.some((c) => c.delegation === 1n) && "app trapped";
  const b = open(hub, { bundles: [together(bundle("a", 1n, 1n, "prize"), bundle("a", 2n, 1n))] });
  await until("the good one", () => hub.records.get("a/2")!.commits === 1n, 20);
  await until("a second try", () => b.events.filter((e) => e.kind === "stuck").length > 1, 20);
  assert.deepEqual(hub.ran, []);
  // The app takes its record back to the state before the prize.
  hub.rollBack("a", 1n);
  await until("the drop", () => b.events.some((e) => e.kind === "stuck" && e.what.startsWith("action")), 20);
  await b.stop();
  assert.deepEqual(hub.ran, []);
  assert.deepEqual(b.saved.current?.bundles, []);
});

test("an action for a record with no commit beside it is dropped aloud", async () => {
  const hub = new PretendHub();
  hub.give(app, 1n);
  hub.give(app, 2n);
  const engine = new PretendEngine();
  engine.commit([1n], 1n, ["prize"], undefined, undefined, undefined, 2n);
  const b = open(hub, {}, engine);
  await until("the commit", () => hub.records.get(`${app}/1`)!.commits === 1n, 20);
  await b.stop();
  assert.deepEqual(hub.ran, []);
  assert(b.events.some((e) => e.kind === "stuck" && /without a commit/.test(e.why)));
});

test("with hundreds waiting, a split-off action still waits for its state", async () => {
  const hub = new PretendHub();
  hub.give(app, 1n);
  hub.delay = 10;
  const early: string[] = [];
  hub.refuses = (b) => {
    if (b.commits.length && b.actions.length) return "too heavy together";
    const landed = hub.records.get(`${app}/1`)!.commits;
    const due = b.actions.map((a) => Buffer.from(a.data).toString());
    early.push(...due.filter((n) => BigInt(n) > landed));
    return false;
  };
  const engine = new PretendEngine();
  let n = 0n;
  const commit = () => engine.commit([1n], ++n, [`${n}`]);
  while (n < 250n) commit();
  const b = open(hub, {}, engine);
  const stopPlay = every(20, commit);
  try {
    await until("an action", () => hub.ran.length > 0, 30);
  } finally {
    stopPlay();
    await b.stop();
  }
  assert.deepEqual(early, []);
});

const release = (b: Queued): Queued => ({
  ...b,
  commits: b.commits.map((c) => ({ ...c, release: true })),
});

test("an action still runs when the reply to its record's release is lost", async () => {
  const hub = new PretendHub();
  hub.give("a", 1n);
  hub.give("a", 2n);
  hub.refuses = (b) => b.commits.length > 0 && b.actions.length > 0 && "too heavy together";
  hub.trouble = () => (hub.records.has("a/1") ? "after" : undefined);
  const b = open(hub, { bundles: [release(bundle("a", 1n, 1n, "prize"))] });
  await until("the prize", () => hub.ran.length > 0, 20);
  await b.stop();
  assert.deepEqual(hub.ran, ["prize"]);
  assert(!hub.records.has("a/1"));
});

test("a rollback read late, or before a restart, still stops its record's actions", async () => {
  const work = { bundles: [release(bundle("a", 1n, 1n, "prize"))] };
  const hub = new PretendHub();
  hub.give("a", 1n);
  hub.give("a", 2n);
  hub.silent = true;
  hub.rollBack("a", 1n);
  const dropped = (e: BridgeEvent) => e.kind === "stuck" && e.why === "its record was taken back";
  // An older hub doesn't say so, and then its events have to.
  const { taken_back } = hub.calls.hub;
  hub.calls.hub.taken_back = (async () => { throw new Error("MissingValue"); }) as never;
  const old = open(hub, work);
  await until("the wait", () => old.events.some((e) => e.kind === "retrying"));
  await clock.sleep(5000);
  assert(!old.events.some(dropped));
  hub.silent = false;
  await until("the drop", () => old.events.some(dropped), 20);
  await old.stop();
  hub.silent = true;
  hub.calls.hub.taken_back = taken_back;
  const b = open(hub, work);
  await until("the drop", () => b.events.some(dropped), 20);
  await b.stop();
  assert.deepEqual(hub.ran, []);
  const again = open(hub, { ...work, takenBack: [1n] });
  await until("the drop", () => again.events.some(dropped), 20);
  await again.stop();
  assert.deepEqual(hub.ran, []);
  assert.deepEqual(again.saved.current?.takenBack, []);
});

test("an action does not run for a record that was taken back while nobody listened", async () => {
  const hub = new PretendHub();
  const engine = new PretendEngine();
  for (const d of [1n, 2n, 3n]) hub.give(app, d);
  // In the last blocks before the stop, and only the hub still knows of the rollback.
  engine.commit([1n], 1n, ["pay the winner"]);
  engine.release(1n, 2n);
  engine.commit([3n], 1n, ["pay another"]);
  hub.rollBack(app, 1n);
  hub.rollbacks = [];
  const b = open(hub, {}, engine);
  await until("the other action", () => hub.ran.length > 0);
  await clock.sleep(300);
  await b.stop();
  assert.deepEqual(hub.ran, ["pay another"]);
  assert.equal(b.events.filter((e) => e.kind === "stuck" && e.why === "its record was taken back").length, 1);
});

test("records that Stellar always refuses don't make every save larger, and none is lost", async () => {
  const hub = new PretendHub();
  const [stranger, count] = ["stranger", 5000];
  const state = Buffer.alloc(4096, 1);
  const bundles = Array.from({ length: count }, (_, i) => {
    hub.records.set(`${stranger}/${i}`, { delegation: BigInt(i + 1), commits: 0n });
    const b = bundle(stranger, BigInt(i + 1), 1n, i % 2 ? `${i}` : undefined);
    Object.assign(b.commits[0]!, { key: Buffer.from([i & 255, i >> 8]), state, release: true });
    return b;
  });
  // Only its two bytes tell these apart.
  const at = (key: Uint8Array) => `${stranger}/${idIn(key)}`;
  hub.calls.hub.record = (async ({ key }: { key: Uint8Array }) => ({ result: { ...hub.records.get(at(key)), operator: 1 }, simulation: { latestLedger: hub.ledger } })) as never;
  let isOpen = false;
  hub.calls.commit = async (b) => {
    if (!isOpen) throw new Refused("it can't take it back");
    for (const c of b.commits) hub.records.delete(at(c.key));
    return { hash: "hash", fee: 0n, ledger: ++hub.ledger };
  };
  const file = join(dir, `${files++}.db`);
  const b = open(hub, { bundles });
  await until("some to be refused", () => b.events.filter((e) => e.kind === "stuck").length > 20, 600);
  await b.stop();
  const { bundles: waits, offers, ...progress } = b.saved.current!;
  let waiting = new Waiting(file);
  const [text, beside] = waiting.write({ progress }, { bundles: waits, offers });
  beside()();
  waiting.close();
  assert(text.length < 100_000, `${text.length} bytes each time`);
  waiting = new Waiting(file);
  const back = fromText(text).progress;
  isOpen = true;
  const again = open(hub, { ...back, ...waiting.read(back) });
  waiting.close();
  await until("all of them", () => hub.records.size === 0, 6000);
  await again.stop();
  assert.deepEqual(again.saved.current!.bundles, []);
});

test("an app whose release Stellar refuses gets no more turns than others", async () => {
  const position: number[] = [];
  for (const isRelease of [true, false]) {
    const hub = new PretendHub();
    const landed: string[] = [];
    hub.refuses = (b) => {
      if (b.app !== "home" && b.commits.some((c) => c.delegation === 1n)) return "it can't take it back";
      landed.push(b.app);
      return false;
    };
    const engine = new PretendEngine();
    const apps = Array.from({ length: 30 }, (_, i) => address(i + 20));
    const bundles = apps.map((one) => {
      for (const d of [1n, 2n]) hub.give(fromEngine(one), d);
      const b = bundle(fromEngine(one), 1n, 1n);
      b.commits[0]!.release = isRelease;
      return b;
    });
    const home = address(9);
    hub.give(fromEngine(home), 3n);
    const b = open(hub, { bundles }, engine);
    await until("all to be refused", () => b.health().refused === 30, 60);
    engine.release(3n, 1n, home);
    for (let n = 1n; n <= 3n; n++) for (const one of apps) engine.commit([2n], n, [], undefined, undefined, one);
    await until("the way home", () => landed.includes(fromEngine(home)), 60);
    await b.stop();
    position.push(landed.indexOf(fromEngine(home)));
  }
  assert.equal(position[0], position[1]);
  assert(position[0]! <= 30, `it was number ${position[0]}`);
});

test("a look at commits that broke a rule reads each a few times, however many there are", async () => {
  const hub = new PretendHub();
  const count = 100;
  let [reads, tries] = [0, 0];
  const bundles = Array.from({ length: count }, (_, i) => {
    hub.give("a", BigInt(i + 1));
    const b = bundle("a", BigInt(i + 1), 1n);
    const { commits } = b;
    return Object.defineProperty(b, "commits", { enumerable: true, get: () => (reads++, commits) });
  });
  hub.calls.commit = async () => { tries++; throw new Refused(AGAINST); };
  const b = open(hub, { bundles });
  for (let last = -1; tries < 10 * count || last < tries; ) {
    last = tries;
    clock.pass(600_000);
    await clock.sleep(1000);
  }
  const before = tries;
  reads = 0;
  await clock.sleep(10_000);
  await b.stop();
  assert.equal(tries, before);
  // It looks ten times a second.
  const each = reads / 100 / count;
  assert(each < 40, `${each} times`);
});

test("an app that has sent nothing for an hour is forgotten", async () => {
  const hub = new PretendHub();
  const engine = new PretendEngine();
  for (const d of [1n, 2n]) for (const one of [app, fromEngine(address(5))]) hub.give(one, d);
  let asked = 0;
  const { record } = hub.calls.hub;
  hub.calls.hub.record = ((of: { app: string }) => (asked += Number(of.app === app), record(of as never))) as never;
  const b = open(hub, {}, engine);
  const lands = async (from: typeof APP, n: bigint) => {
    engine.commit([1n], n, [], undefined, undefined, from);
    await until(`commit ${n}`, () => hub.records.get(`${fromEngine(from)}/1`)!.commits === n);
    await clock.sleep(300);
  };
  await lands(APP, 1n);
  await lands(address(5), 1n);
  await lands(APP, 2n);
  assert.equal(asked, 1);
  hub.ledger += 700;
  await lands(address(5), 2n);
  hub.ledger += 100;
  await lands(address(5), 3n);
  await lands(APP, 3n);
  await b.stop();
  // Forgotten, so it is looked at again.
  assert.equal(asked, 2);
});

test("after a restart nothing goes out that is older than what Stellar has", async () => {
  for (const isDuringLook of [false, true]) {
    const [hub, engine] = [new PretendHub(), new PretendEngine()];
    hub.records.set(`${app}/1`, { delegation: 1n, commits: 7n });
    const sent: bigint[] = [];
    const { commit } = hub.calls;
    hub.calls.commit = async (b, ...rest) => {
      sent.push(...b.commits.map((c) => c.number));
      return commit(b, ...rest);
    };
    const again = () => { for (const number of [3n, 4n]) engine.commit([1n], number); };
    const { record } = hub.calls.hub as any;
    (hub.calls.hub as any).record = async (of: object) => {
      if (isDuringLook) again();
      await clock.sleep(500);
      return record(of);
    };
    const b = open(hub, { bundles: [bundle(app, 1n, 2n)] }, engine);
    await clock.sleep(2000);
    if (!isDuringLook) again();
    await clock.sleep(5000);
    engine.commit([1n], 8n);
    await until("the next one", () => hub.records.get(`${app}/1`)!.commits === 8n, 60);
    assert.deepEqual(sent, [8n], `${isDuringLook}`);
    await b.stop();
  }
});
test("the link's health tells how long ago the session's events were read", async () => {
  const engine = new PretendEngine();
  const b = open(new PretendHub(), {}, engine);
  await clock.sleep(5000);
  assert(b.health().read <= 1);
  engine.getEvents = async () => { throw new Error("no answer"); };
  await clock.sleep(400_000);
  assert(b.health().read >= 399);
  assert(b.health().heard <= 1);
  await b.stop();
});

test("events that are read but can't be taken in count as not read", async () => {
  const hub = new PretendHub();
  const engine = new PretendEngine();
  const b = open(hub, {}, engine, undefined, undefined, undefined, undefined, [XLM]);
  await clock.sleep(1000);
  const { owe } = b.payments;
  b.payments.owe = () => { throw new Error("disk full"); };
  engine.exit(account(1), coins(5));
  await clock.sleep(400_000);
  assert(b.health().read >= 398, `${b.health().read}`);
  b.payments.owe = owe;
  await clock.sleep(3000);
  assert(b.health().read <= 1);
  await b.stop();
});

test("an action that waited with its record is dropped aloud once a later one has run", async () => {
  const hub = new PretendHub();
  hub.give(app, 1n);
  hub.give(app, 2n);
  let trapped = true;
  hub.refuses = (b) => trapped && b.commits.some((c) => c.delegation === 1n) && "app trapped";
  const engine = new PretendEngine();
  const b = open(hub, {}, engine);
  engine.commit([1n], 1n, ["early"]);
  await until("the hold", () => b.events.some((e) => e.kind === "stuck"), 20);
  engine.commit([2n], 1n, ["late"]);
  await until("the late one", () => hub.ran.length === 1, 20);
  trapped = false;
  await until("the held record", () => hub.records.get(`${app}/1`)!.commits === 1n, 20);
  await b.stop();
  assert.deepEqual(hub.ran, ["late"]);
  assert(b.events.some((e) => e.kind === "stuck" && e.why === "a later one has run"));
});

test("a bundle too large for Stellar keeps its action for the last part", async () => {
  const hub = new PretendHub();
  const all = [1n, 2n, 3n, 4n];
  for (const d of all) hub.give("a", d);
  hub.refuses = (b) => {
    if (b.actions.length && b.commits.length <= 2) {
      assert.deepEqual(all.slice(0, 2).map((d) => hub.records.get(`a/${d}`)!.commits), [1n, 1n]);
    }
    return b.commits.length > 2 && "too large";
  };
  const [first, ...rest] = all.map((d) => bundle("a", d, 1n, d === 1n ? "win" : undefined));
  const b = open(hub, { bundles: [together(first!, ...rest)] });
  await until("every record", () => all.every((d) => hub.records.get(`a/${d}`)!.commits === 1n), 20);
  await b.stop();
  assert.deepEqual(hub.ran, ["win"]);
});

test("a hand-back asked for before a restart is still asked for after it", async () => {
  const b = open(new PretendHub(), { releases: [5n] });
  await until("the asking", () => b.events.some((e) => e.kind === "stuck" && e.what === "release of 5"));
  await b.stop();
  assert.deepEqual(b.saved.current!.releases, [5n]);
});

test("more Stellar events than one read holds are all taken in, across a restart", async () => {
  const wanted = Array.from({ length: 250 }, (_, i) => BigInt(i + 1));
  const hub = new PretendHub();
  const asked: unknown[] = [];
  let restarted = false;
  // All in one ledger; a full page's cursor is its last event.
  hub.getEvents = (async ({ cursor, startLedger, limit }: { cursor?: string; startLedger?: number; limit: number }) => {
    if (cursor && !restarted) throw new Error("down");
    asked.push(cursor ?? startLedger);
    const from = Number(cursor?.split("-")[1] ?? 0);
    const events = wanted.slice(from, from + limit).map((value) => ({ topic: ["RolledBack"], value, ledger: 1 }));
    return { events, cursor: `${1n << 32n}-${from + events.length}` };
  }) as never;
  const first = open(hub, {});
  await until("the first page", () => first.saved.current?.takenBack.length === 100);
  await first.stop();
  restarted = true;
  const second = open(hub, first.saved.current!);
  await until("the last page", () => asked.at(-1) === `${1n << 32n}-250`);
  await second.stop();
  assert.deepEqual(second.saved.current!.takenBack, wanted);
  assert.deepEqual(asked.slice(0, 2), [1, `${1n << 32n}-100`]);
});

test("a place in Stellar's events is lost once the ledger it is in was forgotten", () => {
  const at = (position: bigint, n: string) => ({ ledger: 5, cursor: `${position}-${n}` });
  const inside = at(1000n << 32n, "7");
  const after = at((1000n << 32n) - 1n, "4294967295");
  for (const place of [inside, after, { ledger: 1000, cursor: undefined }]) {
    assert.equal(remembered(place, 1000), true);
    assert.equal(remembered(place, 1001), false);
  }
  // A server a few ledgers behind is no other network.
  assert.equal(beganAgain(after, 899), false);
  assert.equal(beganAgain(after, 898), true);
  assert.equal(beganAgain({ ledger: 1000, cursor: undefined }, 850), true);
});

/** An app with room for one record, which takes a while to let go of it. */
function oneRoom(holds: bigint, lets = true) {
  let next = holds + 1n;
  let held: bigint | undefined = holds;
  const { receive, defer, refuse } = FlybyPort.v0_1;
  mock.method(FlybyPort.v0_1.nextArrival, "view", async () => ({ value: next }));
  mock.method(FlybyPort.v0_1.delegation, "view", async ({ args }: any) => ({
    value: args.delegation === held ? { engine_app: new Uint8Array(32), app: APP } : null,
  }));
  const is = (call: { entrypoint: Uint8Array }, { entrypoint }: any) => Buffer.from(entrypoint).equals(Buffer.from(call.entrypoint));
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      await clock.sleep(30);
      if (is(invocation, defer)) next++;
      else if (is(invocation, receive)) {
        if (held) throw no(2);
        held = BigInt(invocation.calldata[0]);
      } else if (!is(invocation, refuse) && lets) held = undefined;
    },
  };
  return { wallet, held: () => held };
}

test("a restart between a record's taking back and its next hand-over does not get it refused", async (t) => {
  t.after(() => mock.restoreAll());
  const room = oneRoom(1n);
  const hub = new PretendHub();
  hub.records.set(`${app}/2`, { delegation: 2n, commits: 0n });
  let told: readonly [string, bigint] | undefined = ["RolledBack", 1n];
  hub.getEvents = (async () => {
    const events = told ? [{ topic: [told[0]], value: told[1], ledger: 1 }] : [];
    told = undefined;
    return { events, cursor: "1-1" };
  }) as never;
  const parse = hub.calls.hub.parseEvent;
  hub.calls.hub.parseEvent = ((topic: never, value: never) => {
    const event: any = parse.call(hub.calls.hub, topic, value);
    Object.assign(event.data, { app, key: Buffer.from([9]) });
    return event;
  }) as never;
  // Stopped before the app was asked to let go.
  const silent = { executeAndWait: async () => Promise.reject(new Error("no answer")) };
  const first = open(hub, {}, undefined, silent);
  await until("the taking back", () => first.saved.current?.takenBack.length === 1);
  await first.stop();
  told = ["Delegated", 2n];
  // Lets go when asked a second time.
  let asked = 0;
  const release = Buffer.from(FlybyApp.v0_1.flybyRelease.entrypoint);
  const slow = {
    executeAndWait: async (request: any) => {
      if (release.equals(Buffer.from(request.invocation.entrypoint)) && !asked++) throw new Error("no answer");
      return room.wallet.executeAndWait(request);
    },
  };
  const second = open(hub, first.saved.current!, undefined, slow);
  const arrived = () => second.events.find((e) => e.kind === "arrived");
  await until("the record", () => !!arrived(), 20);
  await second.stop();
  assert.equal(arrived()!.refused, undefined);
  assert.equal(room.held(), 2n);
});

test("a record taken back and handed over again in our absence is taken by an app with one room", async (t) => {
  t.after(() => mock.restoreAll());
  for (const lets of [true, false]) {
    const room = oneRoom(1n, lets);
    const hub = new PretendHub();
    hub.records.set(`${app}/2`, { delegation: 2n, commits: 0n });
    const told = [["RolledBack", 1n], ["Delegated", 2n]] as const;
    let page: readonly (readonly [string, bigint])[] = told;
    hub.getEvents = (async () => {
      const events = page.map(([name, value]) => ({ topic: [name], value, ledger: 1 }));
      page = [];
      return { events, cursor: "1-1" };
    }) as never;
    const parse = hub.calls.hub.parseEvent;
    // The same record both times.
    hub.calls.hub.parseEvent = ((topic: never, value: never) => {
      const event: any = parse.call(hub.calls.hub, topic, value);
      Object.assign(event.data, { app, key: Buffer.from([9]) });
      return event;
    }) as never;
    const b = open(hub, {}, undefined, room.wallet);
    const arrived = () => b.events.find((e) => e.kind === "arrived");
    await until("the record", () => !!arrived(), 20);
    await b.stop();
    // One that never lets go does not keep it waiting for ever.
    assert.equal(!arrived()!.refused, lets);
    assert.equal(room.held(), lets ? 2n : 1n);
  }
});

/** The port's refusal with one of its errors, as the engine reports it. */
function no(error: number) {
  const abortData = Uint8Array.from([...Buffer.from("ff1576a657c528bf4c", "hex"), error]);
  const receipt = { execution: { result: "abort", abortData } };
  const transaction = { outcome: "failed", hash: new Uint8Array(32), receipt };
  return new ThruputError("transactionFailed", "refused", { transaction } as any);
}

test("a hand-back the port refuses for any reason but having it is tried again", async () => {
  const receive = Buffer.from(FlybyPort.v0_1.receive.entrypoint);
  let asked = 0;
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      if (receive.equals(Buffer.from(invocation.entrypoint)) || asked++ < 1) throw no(2);
    },
  };
  const some = new Uint8Array(1);
  const offer = { arrival: 1n, engineApp: new Uint8Array(32).fill(1), app, key: some, state: some, data: some };
  const b = open(new PretendHub(), { offers: [offer] }, undefined, wallet);
  await until("the hand-back", () => b.events.some((e) => e.kind === "arrived"), 5);
  await b.stop();
  assert.equal(asked, 2);
  assert(b.events.some((e) => e.kind === "arrived" && e.refused));
});

test("a stranger's records for an app do not hold up those of its own contract", async () => {
  const stranger = StrKey.encodeContract(Buffer.alloc(32, 8));
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      const arrival = invocation.calldata[0];
      if (arrival < 50) await clock.sleep(100);
      if (arrival < 50 && Buffer.from(FlybyPort.v0_1.receive.entrypoint).equals(Buffer.from(invocation.entrypoint))) throw no(1);
    },
  };
  const offers = Array.from({ length: 50 }, (_, i) => ({
    arrival: BigInt(i + 1),
    engineApp: new Uint8Array(32).fill(1),
    app: i < 49 ? stranger : app,
    key: new Uint8Array(1),
    state: new Uint8Array(1),
    data: new Uint8Array(0),
  }));
  const b = open(new PretendHub(), { offers }, undefined, wallet);
  await until("its own", () => b.events.some((e) => e.kind === "arrived" && e.arrival === 50n && !e.refused), 2);
  await b.stop();
});

test("a deposit of a token the session lacks does not hold up what comes after it", async (t) => {
  t.after(() => mock.restoreAll());
  let next = 1n;
  mock.method(FlybyPort.v0_1.nextArrival, "view", async () => ({ value: next }));
  const defer = Buffer.from(FlybyPort.v0_1.defer.entrypoint);
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      if (defer.equals(Buffer.from(invocation.entrypoint))) next++;
    },
  };
  const hub = new PretendHub();
  let events: object[] = [
    { name: "Deposited", data: { arrival: 1n, token: app, player: new Uint8Array(32), amount: 5n } },
    { name: "UndelegationRequested", data: { delegation: 7n } },
  ];
  hub.getEvents = (async () => {
    const page = events.map((value) => ({ topic: [], value, ledger: 1 }));
    events = [];
    return { events: page, cursor: "1-1" };
  }) as never;
  hub.calls.hub.parseEvent = ((_: never, value: never) => value) as never;
  const b = open(hub, {}, undefined, wallet);
  await until("the next event", () => !!b.saved.current?.releases.length, 5);
  await b.stop();
  assert.equal(next, 2n);
  assert(b.events.some((e) => e.kind === "stuck" && e.what === "deposit 1"));
});

test("a deposit that can't be taken in doesn't hide a request behind it", async (t) => {
  t.after(() => mock.restoreAll());
  mock.method(FlybyPort.v0_1.nextArrival, "view", async () => ({ value: 10n }));
  mock.method(FlybyPort.v0_1.delegation, "view", async () => ({ value: { engine_app: new Uint8Array(32), app: APP } }));
  const release = Buffer.from(FlybyApp.v0_1.flybyRelease.entrypoint);
  const asked: number[] = [];
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      if (!release.equals(Buffer.from(invocation.entrypoint))) throw new Error("no money for storage");
      asked.push(invocation.calldata.at(-1));
    },
  };
  const hub = new PretendHub();
  const log = [
    { name: "Deposited", data: { arrival: 10n, token: app, player: new Uint8Array(32), amount: 5n } },
    { name: "UndelegationRequested", data: { delegation: 7n } },
  ];
  hub.calls.hub.spec.eventTopicFilter = ((name: string) => name) as never;
  hub.getEvents = (async ({ filters: [{ topics }] }: any) =>
    ({ events: log.filter(({ name }) => topics.includes(name)).map((value) => ({ topic: [], value, ledger: 1 })), cursor: "2" })) as never;
  hub.calls.hub.parseEvent = ((_: never, value: never) => value) as never;
  const b = open(hub, { delegated: 9n }, undefined, wallet);
  await until("the asking", () => asked.length > 0, 20);
  await b.stop();
  assert.equal(asked[0], 7);
});

test("a request to hand a record back does not wait behind thousands of arrivals", async (t) => {
  t.after(() => mock.restoreAll());
  let next = 10n;
  mock.method(FlybyPort.v0_1.nextArrival, "view", async () => ({ value: next }));
  mock.method(FlybyPort.v0_1.delegation, "view", async () => ({ value: { engine_app: new Uint8Array(32), app: APP } }));
  const [defer, release] = [FlybyPort.v0_1.defer, FlybyApp.v0_1.flybyRelease].map((call) => Buffer.from(call.entrypoint)) as [Buffer, Buffer];
  const asked: number[] = [];
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      const entrypoint = Buffer.from(invocation.entrypoint);
      if (release.equals(entrypoint)) asked.push(invocation.calldata.at(-1));
      if (!defer.equals(entrypoint)) return;
      await clock.sleep(100);
      next++;
    },
  };
  const hub = new PretendHub();
  // Deposits of a token that the session lacks, and behind them somebody who wants record 7 back, and record 90 that is yet to come.
  const log = [
    ...Array.from({ length: 2000 }, (_, i) => ({ name: "Deposited", data: { arrival: BigInt(i + 10), token: app, player: new Uint8Array(32), amount: 5n } })),
    ...[7n, 90n].map((delegation) => ({ name: "UndelegationRequested", data: { delegation } })),
  ];
  hub.calls.hub.spec.eventTopicFilter = ((name: string) => name) as never;
  hub.getEvents = (async ({ filters: [{ topics }], cursor, limit }: any) => {
    const from = Number(cursor ?? 0);
    const found = log.map((value, i) => ({ value, i })).filter(({ value, i }) => i >= from && topics.includes(value.name)).slice(0, limit);
    const end = found.length === limit ? found.at(-1)!.i + 1 : log.length;
    return { events: found.map(({ value }) => ({ topic: [], value, ledger: 1 })), cursor: String(end) };
  }) as never;
  hub.calls.hub.parseEvent = ((_: never, value: never) => value) as never;
  const b = open(hub, { delegated: 9n }, undefined, wallet);
  await until("the asking", () => asked.length > 0, 20);
  assert.deepEqual([asked, next < 90n], [[7], true]);
  await until("the other once it has come", () => asked.includes(90), 60);
  assert(next > 90n && next < 500n, `${next}`);
  await b.stop();
});

test("after a record was taken back its app's others don't wait for thousands of arrivals", async (t) => {
  t.after(() => mock.restoreAll());
  let next = 10n;
  mock.method(FlybyPort.v0_1.nextArrival, "view", async () => ({ value: next }));
  const wallet = { executeAndWait: async () => (await clock.sleep(100), void next++) };
  const hub = new PretendHub();
  hub.give("a", 2n);
  // Taken back, and the event of that is behind these.
  hub.takenBack.add(1n);
  const log = [
    ...Array.from({ length: 2000 }, (_, i) => ({ name: "Deposited", data: { arrival: BigInt(i + 10), token: app, player: new Uint8Array(32), amount: 5n } })),
    { name: "RolledBack", data: { delegation: 1n, app: "a", key: Buffer.from([1]) } },
  ];
  hub.calls.hub.spec.eventTopicFilter = ((name: string) => name) as never;
  hub.getEvents = (async ({ cursor, limit }: any) => {
    const from = Number(cursor ?? 0);
    const events = log.slice(from, from + limit);
    return { events: events.map((value) => ({ topic: [], value, ledger: 1 })), cursor: String(from + events.length) };
  }) as never;
  hub.calls.hub.parseEvent = ((_: never, value: never) => value) as never;
  const b = open(hub, { delegated: 9n, bundles: [bundle("a", 1n, 1n, "never"), bundle("a", 2n, 1n, "other")] }, undefined, wallet);
  await until("the other record", () => hub.records.get("a/2")!.commits === 1n, 20);
  assert(next < 500n, `${next}`);
  await b.stop();
  assert.deepEqual(hub.ran, ["other"]);
});
test("a request for a record that the engine had yet to take in at a stop does not wait behind thousands of arrivals", async (t) => {
  t.after(() => mock.restoreAll());
  let next = 10n;
  mock.method(FlybyPort.v0_1.nextArrival, "view", async () => ({ value: next }));
  mock.method(FlybyPort.v0_1.delegation, "view", async () => ({ value: next > 10n ? { engine_app: new Uint8Array(32), app: APP } : undefined }));
  const [defer, release] = [FlybyPort.v0_1.defer, FlybyApp.v0_1.flybyRelease].map((call) => Buffer.from(call.entrypoint)) as [Buffer, Buffer];
  const asked: number[] = [];
  let isOpen = false;
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      const entrypoint = Buffer.from(invocation.entrypoint);
      if (release.equals(entrypoint)) asked.push(invocation.calldata.at(-1));
      if (!defer.equals(entrypoint)) return;
      if (!isOpen) throw new Error("no storage");
      await clock.sleep(100);
      next++;
    },
  };
  const hub = new PretendHub();
  // Deposits of a token that the session lacks, and behind them somebody who wants the first arrival back.
  const log = [
    ...Array.from({ length: 2000 }, (_, i) => ({ name: "Deposited", data: { arrival: BigInt(i + 10), token: app, player: new Uint8Array(32), amount: 5n } })),
    ...[10n].map((delegation) => ({ name: "UndelegationRequested", data: { delegation } })),
  ];
  hub.calls.hub.spec.eventTopicFilter = ((name: string) => name) as never;
  hub.getEvents = (async ({ filters: [{ topics }], cursor, limit }: any) => {
    const from = Number(cursor ?? 0);
    const found = log.map((value, i) => ({ value, i })).filter(({ value, i }) => i >= from && topics.includes(value.name)).slice(0, limit);
    const end = found.length === limit ? found.at(-1)!.i + 1 : log.length;
    return { events: found.map(({ value }) => ({ topic: [], value, ledger: 1 })), cursor: String(end) };
  }) as never;
  hub.calls.hub.parseEvent = ((_: never, value: never) => value) as never;
  const b = open(hub, { delegated: 10n }, undefined, wallet);
  await clock.sleep(20_000);
  assert.deepEqual([asked, next], [[], 10n]);
  isOpen = true;
  await until("the asking", () => asked.length > 0, 60);
  assert(next < 500n, `${next}`);
  await b.stop();
});

test("after a long absence a request doesn't wait for what came after its record either", async (t) => {
  t.after(() => mock.restoreAll());
  let next = 10n;
  mock.method(FlybyPort.v0_1.nextArrival, "view", async () => ({ value: next }));
  mock.method(FlybyPort.v0_1.delegation, "view", async () => ({ value: { engine_app: new Uint8Array(32), app: APP } }));
  const [defer, release] = [FlybyPort.v0_1.defer, FlybyApp.v0_1.flybyRelease].map((call) => Buffer.from(call.entrypoint)) as [Buffer, Buffer];
  let at: bigint | undefined;
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      const entrypoint = Buffer.from(invocation.entrypoint);
      if (release.equals(entrypoint)) at ??= next;
      if (!defer.equals(entrypoint)) return;
      await clock.sleep(100);
      next++;
    },
  };
  const events = [
    ...Array.from({ length: 1000 }, (_, i) => ({ name: "Deposited", data: { arrival: BigInt(i + 10), token: app, player: new Uint8Array(32), amount: 5n } })),
    { name: "UndelegationRequested", data: { delegation: 90n } },
  ];
  const b = open(new PretendHub(), { delegated: 9n }, undefined, wallet, undefined, undefined, undefined, undefined, undefined, undefined, { events, ledger: 5 } as never);
  await until("the asking", () => at !== undefined, 200);
  await b.stop();
  assert(at! > 90n && at! < 500n, `${at}`);
});

test("the log tells once of a record that its app agrees to let go and keeps", async (t) => {
  t.after(() => mock.restoreAll());
  mock.method(FlybyPort.v0_1.delegation, "view", async () => ({ value: { engine_app: new Uint8Array(32).fill(9), app: APP } }));
  const b = open(new PretendHub(), { releases: [7n] }, undefined, { executeAndWait: async () => {} });
  const told = () => b.events.filter((e) => e.kind === "stuck" && e.what === "release of 7");
  await clock.sleep(60_000);
  assert.equal(told().length, 0);
  await clock.sleep(300_000);
  assert.equal(told().length, 1);
  for (let i = 0; i < 3; i++) {
    clock.pass(600_000);
    await clock.sleep(2000);
  }
  await b.stop();
  assert.equal(told().length, 1);
  assert.match((told()[0] as { why: string }).why, /says yes each time that it's asked, and keeps the record/);
});

test("apps that were asked in vain do not take the places of those asked for the first time", async (t) => {
  t.after(() => mock.restoreAll());
  mock.method(FlybyPort.v0_1.delegation, "view", async ({ args }: any) => ({
    value: { engine_app: new Uint8Array(32), app: args.delegation === 99n ? APP : address(Number(args.delegation % 200n) + 10) },
  }));
  let last: number | undefined;
  let isIn = false;
  const wallet = {
    executeAndWait: async ({ invocation }: any, { timeoutMs }: any) => {
      if (invocation.calldata.at(-1) === 99) last ??= clock.now();
      else await clock.sleep(timeoutMs);
    },
  };
  const hub = new PretendHub();
  // Four records each of two hundred apps that never answer.
  const releases = Array.from({ length: 800 }, (_, i) => BigInt(1000 + i));
  const { getEvents } = hub;
  hub.getEvents = async () => {
    const page = await getEvents();
    if (!isIn) return page;
    isIn = false;
    return { ...page, events: [{ topic: ["UndelegationRequested"], value: 99n, ledger: 1 }] };
  };
  const b = open(hub, { releases }, undefined, wallet);
  await clock.sleep(120_000);
  const from = clock.now();
  isIn = true;
  await until("the asking", () => last !== undefined, 60);
  await b.stop();
  assert(last! - from < 2000, `it took ${last! - from} ms`);
});

for (const [silent, most] of [[800, 60], [3500, 900]] as const) {
  test(`a record that is busy when it's asked for is asked again soon beside ${silent} that never answer`, async (t) => {
    t.after(() => mock.restoreAll());
    mock.method(FlybyPort.v0_1.delegation, "view", async ({ args }: any) => ({
      value: { engine_app: new Uint8Array(32), app: args.delegation === 99n ? APP : address(Number(args.delegation % 200n) + 10) },
    }));
    const asked: number[] = [];
    let isIn = false;
    const wallet = {
      executeAndWait: async ({ invocation }: any, { timeoutMs }: any) => {
        if (invocation.calldata.at(-1) === 99) asked.push(clock.now());
        await clock.sleep(timeoutMs);
        throw new Error("no answer");
      },
    };
    const hub = new PretendHub();
    const { getEvents } = hub;
    hub.getEvents = async () => {
      const page = await getEvents();
      if (!isIn) return page;
      isIn = false;
      return { ...page, events: [{ topic: ["UndelegationRequested"], value: 99n, ledger: 1 }] };
    };
    const b = open(hub, { releases: Array.from({ length: silent }, (_, i) => BigInt(1000 + i)) }, undefined, wallet);
    await clock.sleep(1_200_000);
    const from = clock.now();
    isIn = true;
    await until("the second time", () => asked.length === 2, 7200);
    await b.stop();
    const seconds = (asked[1]! - from) / 1000;
    t.diagnostic(`${silent} silent: asked again after ${seconds.toFixed(0)} s`);
    assert(seconds < most, `${seconds} s`);
  });
}

test("records that wait for their app do not keep others from being asked home", async (t) => {
  t.after(() => mock.restoreAll());
  const stranger = StrKey.encodeContract(Buffer.alloc(32, 8));
  const theirs = Array.from({ length: 40 }, (_, i) => BigInt(i + 1));
  mock.method(FlybyPort.v0_1.delegation, "view", async () => ({ value: { engine_app: new Uint8Array(32), app: APP } }));
  let asked = false;
  const release = Buffer.from(FlybyApp.v0_1.flybyRelease.entrypoint);
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      asked ||= release.equals(Buffer.from(invocation.entrypoint)) && invocation.calldata.at(-1) === 99;
    },
  };
  const some = new Uint8Array(1);
  // Their app holds on to what these records were before, so each waits for seconds.
  const offers = theirs.map((arrival) => ({
    arrival, engineApp: new Uint8Array(32).fill(1), app: stranger, key: some, state: some, data: some, before: 98n,
  }));
  const b = open(new PretendHub(), { offers, releases: [...theirs, 99n] }, undefined, wallet);
  await until("the asking", () => asked, 5);
  await b.stop();
});

test("an app that never gives its records back does not keep others from being asked", async (t) => {
  t.after(() => mock.restoreAll());
  mock.method(FlybyPort.v0_1.delegation, "view", async ({ args }: any) => ({
    value: { engine_app: new Uint8Array(32).fill(args.delegation === 99n ? 1 : 2), app: args.delegation === 99n ? APP : address(8) },
  }));
  let [out, most, asked] = [0, 0, false];
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      if (invocation.calldata.at(-1) === 99) asked = true;
      else {
        most = Math.max(most, ++out);
        await clock.sleep(20_000);
      }
    },
  };
  const releases = [...Array.from({ length: 200 }, (_, i) => BigInt(1000 + i)), 99n];
  const b = open(new PretendHub(), { releases }, undefined, wallet);
  await until("the other app's", () => asked, 5);
  await b.stop();
  assert.equal(most, 4);
});

test("a contract that lends to any number of silent apps holds only its own places, and one in use still gets the time it needs", async (t) => {
  t.after(() => mock.restoreAll());
  // Each of the stranger's records is with another app here.
  mock.method(FlybyPort.v0_1.delegation, "view", async ({ args }: any) => ({
    value: { engine_app: new Uint8Array(32).fill(Number(args.delegation % 250n) + 1), app: args.delegation < 90n ? APP : address(8) },
  }));
  let [out, most] = [0, 0];
  const released = new Set<number>();
  const waited: number[] = [];
  const wallet = {
    executeAndWait: async ({ invocation }: any, { timeoutMs }: any) => {
      const record = invocation.calldata.at(-1);
      const needs = record === 80 ? 4000 : record < 90 ? 20 : Infinity;
      if (record === 80) waited.push(timeoutMs);
      if (needs === Infinity) most = Math.max(most, ++out);
      await clock.sleep(Math.min(needs, timeoutMs));
      if (needs === Infinity) out--;
      if (needs > timeoutMs) throw new Error("no answer");
      released.add(record);
    },
  };
  const strangers = Array.from({ length: 150 }, (_, i) => BigInt(100 + i));
  const crowd = Array.from({ length: 40 }, (_, i) => BigInt(i + 1));
  const b = open(new PretendHub(), { releases: [...strangers, ...crowd, 80n] }, undefined, wallet);
  await until("the crowd's", () => crowd.every((record) => released.has(Number(record))), 5);
  await until("the slow one's", () => released.has(80), 15);
  await b.stop();
  assert.equal(most, 4);
  assert.deepEqual(waited.slice(0, 2), [3000, 6000]);
});

test("a stream of new apps does not keep one that was here before from Stellar", async () => {
  const hub = new PretendHub();
  hub.delay = 10;
  const engine = new PretendEngine();
  const order: string[] = [];
  let strangers = 0;
  const comes = () => {
    const name = StrKey.encodeContract(Buffer.concat([Buffer.alloc(28, 9), Buffer.from(Uint32Array.of(strangers++).buffer)]));
    hub.give(name, 1n);
    engine.commit([1n], 1n, [], undefined, undefined, toEngine(name));
  };
  hub.give(app, 1n);
  hub.refuses = (b) => {
    order.push(b.app);
    // More come than Stellar takes.
    comes();
    comes();
    if (order.filter((a) => a === app).length === 1 && b.app === app) engine.commit([1n], 2n);
    return false;
  };
  engine.commit([1n], 1n);
  for (let i = 0; i < 20; i++) comes();
  const b = open(hub, {}, engine);
  await until("its second", () => order.filter((a) => a === app).length === 2, 15);
  await b.stop();
  const [first, second] = order.flatMap((a, i) => (a === app ? [i] : []));
  assert(second! - first! < 60, `${second! - first!} others went before it`);
});

test("a stranger with hundreds of silent apps does not flood the engine or hold up an app", async () => {
  const some = new Uint8Array(1);
  let [out, most] = [0, 0];
  const wallet = {
    executeAndWait: async ({ invocation }: any, { timeoutMs }: any) => {
      if (invocation.calldata[0] === 7) return;
      most = Math.max(most, ++out);
      await clock.sleep(timeoutMs);
      out--;
      throw new Error("no answer");
    },
  };
  const offer = (n: number, app: string, arrival = n) => {
    const engineApp = new Uint8Array(32).fill(9);
    new DataView(engineApp.buffer).setUint32(0, n);
    return { arrival: BigInt(arrival), engineApp, app, key: some, state: some, data: some };
  };
  const stranger = StrKey.encodeContract(Buffer.alloc(32, 8));
  const offers = [...Array.from({ length: 300 }, (_, i) => offer(100 + i, stranger)), offer(1, app, 7)];
  const b = open(new PretendHub(), { offers }, undefined, wallet);
  await until("the good app's", () => b.events.some((e) => e.kind === "arrived" && e.arrival === 7n), 2);
  await b.stop();
  assert.equal(most, 4);
});

/** Another contract on Stellar for each number. */
const strangerOf = (i: number) => StrKey.encodeContract(Buffer.concat([Buffer.alloc(28, 9), Buffer.from(Uint32Array.of(i).buffer)]));

test("a record doesn't wait behind all of 100 contracts whose apps never answer", async () => {
  const some = new Uint8Array(1);
  const wallet = {
    executeAndWait: async ({ invocation }: any, { timeoutMs }: any) => {
      if (invocation.calldata[0] === 7) return;
      await clock.sleep(timeoutMs);
      throw new Error("no answer");
    },
  };
  const offer = (n: number, app: string, arrival = n) => {
    const engineApp = new Uint8Array(32).fill(9);
    new DataView(engineApp.buffer).setUint32(0, n);
    return { arrival: BigInt(arrival), engineApp, app, key: some, state: some, data: some };
  };
  const offers = [...Array.from({ length: 2000 }, (_, i) => offer(100 + i, strangerOf(i % 100))), offer(1, app, 7)];
  const from = clock.now();
  const b = open(new PretendHub(), { offers }, undefined, wallet);
  await until("the good app's", () => b.events.some((e) => e.kind === "arrived" && e.arrival === 7n), 600);
  await b.stop();
  assert((clock.now() - from) / 1000 < 40, `${(clock.now() - from) / 1000}`);
});

test("a record is asked for soon beside those of 100 contracts whose apps never answer", async (t) => {
  t.after(() => mock.restoreAll());
  mock.method(FlybyPort.v0_1.delegation, "view", async ({ args: { delegation } }: any) =>
    ({ value: { engine_app: new Uint8Array(32), app: delegation === 99n ? APP : toEngine(strangerOf(Number(delegation) % 100)) } }));
  let asked: number | undefined;
  const wallet = {
    executeAndWait: async ({ invocation }: any, { timeoutMs }: any) => {
      if (invocation.calldata.at(-1) === 99) return void (asked ??= clock.now());
      await clock.sleep(timeoutMs);
      throw new Error("no answer");
    },
  };
  const from = clock.now();
  const releases = [...Array.from({ length: 2000 }, (_, i) => BigInt(1000 + i)), 99n];
  const b = open(new PretendHub(), { releases }, undefined, wallet);
  await until("the asking", () => asked !== undefined, 600);
  await b.stop();
  assert((asked! - from) / 1000 < 25, `${(asked! - from) / 1000}`);
});

test("an app that took a record late is still offered the next one", async () => {
  const taken: number[] = [];
  const receive = Buffer.from(FlybyPort.v0_1.receive.entrypoint);
  const wallet = {
    executeAndWait: async ({ invocation }: any, { timeoutMs }: any) => {
      const arrival = invocation.calldata[0];
      if (!receive.equals(Buffer.from(invocation.entrypoint))) {
        throw no(3);
      }
      if (arrival === 1) {
        await clock.sleep(timeoutMs);
        throw new Error("no answer");
      }
      taken.push(arrival);
    },
  };
  const offers = [1n, 2n].map((arrival) => ({
    arrival,
    engineApp: new Uint8Array(32).fill(1),
    app,
    key: new Uint8Array(1),
    state: new Uint8Array(1),
    data: new Uint8Array(0),
  }));
  const b = open(new PretendHub(), { offers }, undefined, wallet);
  await until("both", () => b.events.filter((e) => e.kind === "arrived").length === 2, 15);
  await b.stop();
  assert.deepEqual(taken, [2]);
  assert(b.events.every((e) => e.kind !== "arrived" || !e.refused));
});

test("a passing fault does not cost a record its place in the app", async () => {
  const sent: string[] = [];
  const receive = Buffer.from(FlybyPort.v0_1.receive.entrypoint);
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      const offered = receive.equals(Buffer.from(invocation.entrypoint));
      sent.push(offered ? "offered" : "handed back");
      if (sent.length < 3) throw new Error("lost on the way");
    },
  };
  const offer = {
    arrival: 1n,
    engineApp: new Uint8Array(32).fill(1),
    app,
    key: new Uint8Array(1),
    state: new Uint8Array(1),
    data: new Uint8Array(0),
  };
  const b = open(new PretendHub(), { offers: [offer] }, undefined, wallet);
  await until("it", () => b.events.some((e) => e.kind === "arrived"));
  await b.stop();
  assert.deepEqual(sent, ["offered", "offered", "offered"]);
  assert(b.events.every((e) => e.kind !== "arrived" || !e.refused));
});

/** Numbers from 0 to 1 that look random and are the same for each seed. */
function dice(seed: number) {
  let at = seed;
  return () => (at = (at * 48_271) % 2_147_483_647) / 2_147_483_647;
}

test("no action is lost, repeated or swapped, whatever answers are lost and whenever the session is killed", { timeout: 120_000 }, async () => {
  for (const seed of [11, 222, 3333, 44_444]) {
    const roll = dice(seed);
    const hub = new PretendHub(), engine = new PretendEngine();
    const { commit } = hub.calls;
    let isCalm = false, atOnce = 1;
    hub.delay = 200;
    hub.calls.atOnce = () => atOnce;
    hub.calls.commit = async (...given) => {
      const done = await commit(...given);
      atOnce = 4;
      return done;
    };
    hub.trouble = () => (isCalm ? undefined : ([[0.08, "before"], [0.17, "after"], [0.24, "late"]] as const).find(([share]) => roll() < share)?.[1]);
    // What was on its way at a kill lands before the next start sends anything.
    hub.settled = async () => {
      for (const change of hub.late.splice(0)) {
        try {
          change();
        } catch (e) {
          if (!(e instanceof Refused)) throw e;
        }
      }
      return hub.ledger;
    };
    const apps = [1, 2, 3, 4, 5].map((n) => ({ from: address(n), name: fromEngine(address(n)), number: 0n, asked: [] as string[], states: new Map<bigint, bigint>() }));
    for (const { name } of apps) for (const d of [1n, 2n, 3n]) hub.give(name, d);
    let b = open(hub, {}, engine), kills = 0;
    for (let i = 0; i < 120; i++) {
      const app = apps[Math.floor(roll() * apps.length)]!;
      const some = [1n, 2n, 3n].filter(() => roll() < 0.5);
      if (!some.length) some.push(1n);
      app.number++;
      const actions = roll() < 0.4 ? [`${app.name} ${i}`] : [];
      app.asked.push(...actions);
      for (const d of some) app.states.set(d, app.number);
      engine.commit(some, app.number, actions, undefined, undefined, app.from);
      await clock.sleep(roll() * 400);
      if (roll() < 0.05) {
        // As it was last saved before the kill.
        const saved = b.saved.current;
        await b.stop();
        atOnce = 1;
        b = open(hub, saved ?? {}, engine);
        kills++;
      }
    }
    isCalm = true;
    await until(`all of seed ${seed}`, () => apps.every(({ name, states }) => [...states].every(([d, number]) => hub.records.get(`${name}/${d}`)!.commits === number)) && !b.health().waiting, 3000);
    await b.stop();
    assert(kills > 1);
    for (const { name, asked } of apps) assert.deepEqual(hub.ran.filter((one) => one.startsWith(name)), asked, `seed ${seed}`);
  }
});
