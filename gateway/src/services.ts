// Runs apps' timed tasks and answers their requests for random values.

import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress } from "@thruputchain/client";
import { toBase58 } from "@thruputchain/client";
import type { rpc } from "@stellar/stellar-sdk";
import { blocksIn, type Client, engineAddress, gas, ledgerAfter, type randomProver, refusal, run, type SignedLedger, type Wallet } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_port.ts";
import { FlybyRandom, flyby_engine as random_engine, decodeEvent as randomEvent } from "@flyby/sdk/bindings/flyby_random.ts";
import { FlybyTasks, flyby_engine as tasks_engine, decodeEvent as taskEvent } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { allowance, ENTRY, logged } from "./allowance.ts";
import type { Memos } from "./memos.ts";
import { allOf, type EngineEvent, groups, tail } from "./tail.ts";

const { ReceiveEvent } = flyby_engine.v0_1;
const { TaskEvent } = tasks_engine.v0_1;
const { RandomRequestEvent, RandomEvent, RandomSealEvent, RandomOpenEvent, RandomLedgerEvent, RandomTakenEvent } = random_engine.v0_1;
const MS = 1_000_000n;
/** A timer whose app refuses this many calls in a row is dropped. */
const MAX_REFUSALS = 10;
/** A random request keeps its tag until it is answered, so it is tried for a week. */
const MAX_ANSWERS = 1000;
/** Timers and random requests of one app: how many may wait, and how many calls for
 * them are out at once, so that its thousands do not hold up other apps'. */
const MOST_EACH = 1000;
/** And of all apps. Past this, the app with the most gives up its newest. Callers that no
 * record ever came to from Stellar go first: they cost nothing, so there can be any number. */
const MOST_ALL = 20_000;
/** All apps' events are read in one line, and anyone can put any number in it for nothing.
 * Behind for this long, the apps that a record came to get a line of their own each, and
 * keep it until the shared one has kept up for a while. */
const LATE_MS = 500;
const CALM_MS = 5000;
const MOST_LINES = 100;
/** How many timers are read back at once after a restart. */
const READ_AT_ONCE = 100;
const MOST_SENDING = 32;
/** And for all apps: each call holds a connection to the engine, and a machine has a limited number. */
const MOST_SENDING_ALL = 2000;
/** One app may have another out only while it has less than this part of the places that are free, so that a hundred do not take them all. */
const PART = 16;
/** And for all that no record ever came to from Stellar, of which there can be any number. */
const MOST_SENDING_OTHERS = 500;
/** The last of those are for apps with no call out, so that a few greedy ones keep no other from its turn. */
const FOR_FIRST = 100;
/** A call that has not run by then has expired. It is tried again, ever later. */
const RUN_MS = 3000;
/** As `AFTER_MS` in engine/random/src/lib.rs: how long after the operator's part a ledger has to close. */
const AFTER_MS = 1000;
/** As `WITHIN_MS` there: no later than this after that. */
const WITHIN_MS = 5000;
/** Whoever is there opens a secret within a second. After this long it is looked for on Stellar, this often. */
const PUT_MS = 10_000;
const MEMOS_MS = 5000;
const MOST_READ_MS = 20_000;
/** Requests that wait for a secret, of all apps. Players who left never open theirs. Past this, an app with more than its share gets
 * no answer to another. None is forgotten, as the council's members stop once an answered one ends without a secret from Stellar. */
const MOST_SEALS = 100_000;
/** How many values the thread that proves them is given for each 10 ms until it is asked again.
 * The rest wait here for their app's turn. */
const MOST_PROVING = 4;
/** How often such a call is looked after, as it may lose its turn for all of that time. An app without a record from Stellar hears up to
 * so much later that it ran. */
const POLL_OTHERS_MS = 25;
/** The operator's account makes these calls, for apps of anyone. So each app may use so much of the disk with them, in bytes a second and at
 * once, all apps together ten times that, and a twentieth when little is left. */
const BYTES_EACH = 300_000;
const BURST_EACH = 10_000_000;
const APPS = 10;
const SCARCE = 20;
/** What a call takes, beside what it logs. */
const CALL_BYTES = 2000;
const RETRY_MS = 100;
const MAX_RETRY_MS = 60_000;
const REFUSED_RETRY_MS = 600_000;
/** After this many blocks without news, how far was read is saved too. */
const SAVE_AFTER = 1000n;

/** What the services still owe, so a restart does not have to read all history. */
export interface Owed {
  block: string;
  tasks: { app: string; tag: string }[];
  requests: { app: string; tag: string; count: string; seed: string }[];
  /** Random requests that a ledger opens. Older versions had none. */
  ledgers?: { app: string; tag: string }[];
  /** And those that wait for secrets of players. */
  seals?: { app: string; tag: string }[];
  /** Those that a record came to from Stellar. Older versions did not save them. */
  apps?: string[];
}

export interface ServiceOptions {
  client: Client;
  wallet: Wallet;
  tasks: ContractAddress;
  random: ContractAddress;
  port: ContractAddress;
  /** The key that our proofs are made with. */
  key: Uint8Array;
  /** Shows the one value that a request can have. */
  prove: ReturnType<typeof randomProver>["prove"];
  stellar: Pick<rpc.Server, "getLatestLedger" | "getLedgers">;
  /** Where players put a secret that the session didn't take. */
  memos: Pick<Memos, "read" | "find">;
  blockMs: number;
  /** While this says so, nothing is sent. */
  isFull?: () => boolean;
  /** And while this does, less. */
  isLow?: () => boolean;
  /** The session's other contracts that keep entries for anyone. */
  shared?: ContractAddress[];
  owed: Owed;
  save: (owed: Owed) => void;
  onError: (error: unknown) => void;
}

interface Job {
  app: ContractAddress;
  tag: bigint;
  sending: boolean;
  /** In a row, and how many of those were the app saying no. */
  failures: number;
  refusals: number;
  /** How much news of it there has been. */
  news: number;
  /** The block of the last of it. */
  seen: bigint;
  /** Not before this time, in milliseconds: a timer's by the blocks, and a request's is when it came. */
  due: number;
  /** Nor before this after a failure, by a clock that nobody sets. */
  rests: number;
}
type Ticking = Job & { every: number };
type Request = Job & { count: bigint; seed: Uint8Array; proving?: boolean; proof?: Awaited<ReturnType<ServiceOptions["prove"]>> };

/** `at` is when the operator's part was out. */
type Closing = Job & { at?: number; ledger?: SignedLedger };

/** `at` is when the operator's part was out, once it was looked up. */
interface Seal {
  app: ContractAddress;
  tag: bigint;
  /** When it is worth a look. */
  due: number;
  at?: number;
  missing: { place: bigint; hash: Uint8Array }[];
  /** An event said that all its secrets are in. */
  isFull?: boolean;
  /** Without an answer or a request that waits for one, it is kept to this block: until then a call that was sent for it can land. */
  until?: bigint;
  /** Its number is on the way to its app, and how often that was lost. */
  handing?: boolean;
  losses: number;
}

const idle = () => ({ sending: false, failures: 0, refusals: 0, news: 0, seen: 0n, due: Date.now(), rests: 0 });
const keyOf = (app: ContractAddress, tag: bigint) => `${toBase58(app)}/${tag}`;
const appOf = (key: string) => key.slice(0, key.indexOf("/"));

/** Apps by how many places they have. */
class Ranks {
  readonly #levels = new Map<number, Set<string>>();
  #top = 0;

  move(app: string, from: number, to: number) {
    const old = this.#levels.get(from);
    old?.delete(app);
    if (old && !old.size) this.#levels.delete(from);
    if (to) this.#levels.set(to, (this.#levels.get(to) ?? new Set()).add(app));
    this.#top = Math.max(this.#top, to);
    while (this.#top && !this.#levels.has(this.#top)) this.#top--;
  }

  /** One with the most. */
  first(): { app?: string; places: number } {
    return { app: this.#levels.get(this.#top)?.values().next().value, places: this.#top };
  }
}

/** The timers and random requests that wait, and how many of them each app has. */
class Waiting {
  readonly tasks = new Map<string, Ticking>();
  readonly requests = new Map<string, Request>();
  readonly ledgers = new Map<string, Closing>();
  /** Apps with a record from Stellar. */
  readonly known = new Set<string>();
  readonly #ranks = { known: new Ranks(), others: new Ranks() };
  readonly #apps = new Map<string, Set<{ from: Map<string, Job>; key: string }>>();
  readonly #places = new Map<Job, { from: Map<string, Job>; key: string }>();
  readonly #dropped: (key: string, why: string, from: Map<string, any>, isOut?: boolean) => void;

  /** `dropped` hears whether a call for it is out, which may still land. */
  constructor(known: string[], dropped: (key: string, why: string, from: Map<string, any>, isOut?: boolean) => void) {
    for (const app of known) this.known.add(app);
    this.#dropped = dropped;
  }

  #rank = (app: string) => this.#ranks[this.known.has(app) ? "known" : "others"];

  meet(app: string) {
    if (this.known.has(app)) return;
    const places = this.#apps.get(app)?.size ?? 0;
    this.#ranks.others.move(app, places, 0);
    this.known.add(app);
    this.#ranks.known.move(app, 0, places);
  }

  add<J extends Job>(to: Map<string, J>, key: string, job: J) {
    this.delete(to, key);
    const app = appOf(key);
    const mine = this.#apps.get(app)?.size ?? 0;
    if (mine >= MOST_EACH) return this.#dropped(key, `its app has ${MOST_EACH} timers and random requests waiting`, to);
    if (this.#places.size >= MOST_ALL) {
      const crowded = "too many timers and random requests are waiting";
      const comes = this.known.has(app);
      const other = this.#ranks.others.first();
      const { app: from, places } = comes && !other.app ? this.#ranks.known.first() : other;
      const yields = from && ((comes && from === other.app) || places > mine + 1);
      if (!yields) return this.#dropped(key, crowded, to);
      const newest = [...this.#apps.get(from)!].at(-1)!;
      const job = newest.from.get(newest.key)!;
      // Nobody heard what came of a call that failed without a refusal, so it may still land. A gateway that starts again doesn't know.
      const isOut = job.sending || job.failures > job.refusals;
      this.delete(newest.from, newest.key);
      this.#dropped(newest.key, crowded, newest.from, isOut);
    }
    const place = { from: to as Map<string, Job>, key };
    to.set(key, job);
    this.#places.set(job, place);
    this.#apps.set(app, (this.#apps.get(app) ?? new Set()).add(place));
    this.#rank(app).move(app, mine, mine + 1);
  }

  delete(from: Map<string, Job>, key: string) {
    const job = from.get(key);
    if (!job) return;
    from.delete(key);
    const app = appOf(key);
    const places = this.#apps.get(app)!;
    places.delete(this.#places.get(job)!);
    this.#rank(app).move(app, places.size + 1, places.size);
    if (!places.size) this.#apps.delete(app);
    this.#places.delete(job);
  }
}

export async function startServices(o: ServiceOptions) {
  const at = { client: o.client, address: o.random, args: undefined };
  const { key, validators, cause } = await patiently(async () => ({
    key: (await FlybyRandom.v0_1.key.view(at)).value, validators: (await FlybyRandom.v0_1.validators.view(at)).value.keys, cause: undefined,
  })).catch((cause) => ({ key: undefined, validators: undefined, cause }));
  // An older version kept no list of the requests that wait for secrets.
  const isOlder = !o.owed.seals && o.owed.block !== "0";
  if (!key || !validators || !Buffer.from(key).equals(o.key) || isOlder) {
    throw new Error("This session's random contract is not made for our key, so another version of this code opened it. Go back to that one, or move its folder away to start a new session", { cause });
  }
  /** Whose loss was logged lately. */
  const said = new Set<string>();
  const waiting = new Waiting(o.owed.apps ?? [], (key, why, from, isOut) => {
    const app = appOf(key);
    // It gets no answer, so nobody opens it. If one is on the way, a look at it says so.
    if (from === requests && !isOut) unseal(engineAddress(app), BigInt(key.slice(app.length + 1)));
    if (said.has(app) || said.size >= 100) return;
    said.add(app);
    o.onError(new Error(`Dropped ${key}: ${why}. More of the same app may follow, which is not said for a minute`));
  });
  const { tasks, requests, ledgers } = waiting;
  const working = new Set<Promise<void>>();
  const proving = new Set<Promise<void>>();
  const mostProving = MOST_PROVING * Math.ceil(o.blockMs / 10);
  /** When each app last had a value proved, counted in values. */
  const turns = new Map<string, number>();
  let turn = 0;
  /** Up to here the shared line was read, and each of these apps' own. */
  let block = BigInt(o.owed.block);
  const read = new Map<string, bigint>();
  const lines = new Map<string, () => Promise<void>>();
  const closing = new Set<Promise<void>>();
  /** Since when the shared line is behind, and when it last was. */
  let late: number | undefined;
  let behindAt = 0;
  const sending = new Map<string, number>();
  /** When each app last had a call sent. */
  const served = new Map<string, number>();
  let serving = 0;
  let sendingOthers = 0;
  const bytes = allowance(BYTES_EACH, BURST_EACH);
  const bytesOfAll = allowance(BYTES_EACH * APPS, BURST_EACH * APPS);
  const shared = [o.tasks, o.random, ...(o.shared ?? [])];
  /** What a call of each app logged of late, so that the next one is sent only if there is room for that in the total. */
  const logs = new Map<string, number>();
  const costOf = (size: number) => (o.isLow?.() ? size * SCARCE : size);
  // Those with a record have a total of their own, so that no number of others uses it up.
  const groupOf = (app: string) => (waiting.known.has(app) ? "known" : "others");
  /** Takes what a call of the app is likely to need, if there is enough for it. */
  function affords(app: string) {
    const cost = costOf(CALL_BYTES);
    if (bytes.secondsTo(app, cost) > 0) return false;
    // One that logs much waits until there is enough for it, and those that log little go on meanwhile.
    if (!bytesOfAll(groupOf(app), Math.min(cost + costOf(logs.get(app) ?? 0), BURST_EACH * APPS))) return false;
    bytes(app, cost, true);
    return true;
  }
  /** Charges the app for what its call left behind. */
  function charge(app: string, { events }: Awaited<ReturnType<typeof run>>["receipt"]) {
    // The app's alone to pay, or a few that log much would stop the calls of all.
    const all = logged(events, ({ address }) => shared.some((one) => one.every((byte, i) => byte === address[i])));
    // Without the event of the timer or request itself, whose entry was there before.
    const size = all.bytes + Math.max(0, all.entries - ENTRY);
    bytes(app, costOf(size), true);
    logs.set(app, Math.max(size, (logs.get(app) ?? 0) / 2));
  }

  async function reload(app: ContractAddress, tag: bigint) {
    const call = { client: o.client, address: o.tasks, args: { app, tag } };
    const news = () => tasks.get(keyOf(app, tag))?.news;
    const before = news();
    const { value, stateBlockHeight: at } = await FlybyTasks.v0_1.task.view(call);
    // A view from before the last news knows less than we do.
    if (at < (tasks.get(keyOf(app, tag))?.seen ?? 0n)) return;
    if (news() === before) setTask(app, tag, value);
  }

  function setTask(
    app: ContractAddress,
    tag: bigint,
    task: { every_ms: bigint; due: bigint } | null,
  ) {
    const key = keyOf(app, tag);
    if (!task) return waiting.delete(tasks, key);
    const old = tasks.get(key);
    const every = Number(task.every_ms);
    // The block that runs a tick must be stamped after it is due.
    const due = Number(task.due / MS) + o.blockMs;
    if (!old) waiting.add(tasks, key, { app, tag, ...idle(), every, due });
    // This may be news of a tick older than the one last sent.
    else if (old.every === every) old.due = Math.max(old.due, due);
    else Object.assign(old, { every, due });
  }

  function takeAll(events: EngineEvent[], behind: boolean) {
    take(events, (app) => read.get(app) ?? -1n);
    block = events.at(-1)!.blockHeight;
    for (const [app, upTo] of read) if (upTo <= block && !lines.has(app)) read.delete(app);
    if (!behind) return void (late = undefined);
    behindAt = performance.now();
    late ??= behindAt;
    if (behindAt - late > LATE_MS) for (const app of waiting.known) openLine(app);
  }

  function openLine(app: string) {
    if (lines.has(app) || lines.size >= MOST_LINES) return;
    const topics = { app: engineAddress(app) };
    const filters = [
      TaskEvent.filter({ addresses: [o.tasks], topics }),
      RandomRequestEvent.filter({ addresses: [o.random], topics }),
      ...[RandomEvent, RandomSealEvent, RandomOpenEvent, RandomLedgerEvent, RandomTakenEvent].map((kind) => kind.filter({ addresses: [o.random], topics })),
    ];
    const taken = (events: EngineEvent[]) => {
      take(events, () => block);
      read.set(app, events.at(-1)!.blockHeight);
    };
    lines.set(app, tail(o.client, () => filters, Math.max(20, o.blockMs), taken, o.onError, block + 1n));
  }

  function closeLines() {
    for (const [app, stop] of lines) {
      const done = stop().finally(() => closing.delete(done));
      closing.add(done);
      lines.delete(app);
    }
  }

  /** Both lines have an app's events, and one it has had since may not be undone by an older one. */
  function take(events: EngineEvent[], had: (app: string) => bigint) {
    for (const e of events) {
      const task = taskEvent(e.event);
      const random = randomEvent(e.event);
      const app = (task ?? random)?.topics.app;
      if (!app || e.blockHeight <= had(toBase58(app))) continue;
      if (task) {
        const { tag, task: now } = task.fields;
        // It ran or was set anew, so earlier failures no longer count.
        const job = tasks.get(keyOf(task.topics.app, tag));
        if (job?.failures) Object.assign(job, { failures: 0, refusals: 0, due: 0, rests: 0 });
        if (job) job.news++;
        setTask(task.topics.app, tag, now);
        const kept = tasks.get(keyOf(task.topics.app, tag));
        if (kept) kept.seen = e.blockHeight;
      }
      if (random?.name === "RandomRequestEvent") {
        const { app } = random.topics;
        const { tag, count, seed } = random.fields;
        const key = keyOf(app, tag);
        waiting.add(requests, key, { app, tag, count, seed, ...idle() });
      } else if (random?.name === "RandomOpenEvent") {
        if (random.fields.value) lookAgain(random.topics.app, random.fields.tag);
      } else if (random) {
        const { app } = random.topics;
        const { tag } = random.fields;
        const key = keyOf(app, tag);
        if (random.name === "RandomSealEvent") {
          // Without its request it was dropped, and gets no answer.
          if (random.fields.hashes.length) requests.has(key) && keepSeal(app, tag);
          else waiting.add(ledgers, key, { app, tag, ...idle(), due: Infinity });
          continue;
        }
        if (random.name === "RandomTakenEvent") unseal(app, tag);
        waiting.delete(requests, key);
        const closing = ledgers.get(key);
        if (closing && random.name === "RandomEvent") void seek(closing, true);
        else waiting.delete(ledgers, key);
      }
    }
    dirty = true;
  }

  function work(job: () => Promise<void>, among = working) {
    const done = job()
      .catch(o.onError)
      .finally(() => among.delete(done));
    among.add(done);
  }

  function failed(job: Job) {
    const most = job.refusals > MAX_REFUSALS ? REFUSED_RETRY_MS : MAX_RETRY_MS;
    job.rests = performance.now() + Math.min(RETRY_MS * 2 ** job.failures++, most);
  }

  /** Before its call goes out, so that no request holds a call's place while others are proved. */
  async function prove(job: Request) {
    job.proving = true;
    try {
      job.proof = await o.prove(job);
    } catch (e) {
      failed(job);
      throw e;
    } finally {
      job.proving = false;
    }
  }

  /** `run` gives a call 300 blocks to land. */
  const CALL_BLOCKS = blocksIn(300n, o.blockMs);
  /** By app, so that one with many holds up only itself. */
  const seals = new Map<string, Map<bigint, Seal>>();
  let sealed = 0;
  function keepSeal(app: ContractAddress, tag: bigint, wait = PUT_MS) {
    unseal(app, tag);
    const name = toBase58(app), its = seals.get(name) ?? new Map<bigint, Seal>();
    seals.set(name, its.set(tag, { app, tag, due: performance.now() + wait, missing: [], losses: 0 }));
    sealed++;
  }
  function unseal(app: ContractAddress, tag: bigint) {
    const name = toBase58(app), its = seals.get(name);
    if (!its?.delete(tag)) return;
    sealed--;
    dirty = true;
    if (!its.size) seals.delete(name);
  }

  const isKept = (seal: Seal) => seals.get(toBase58(seal.app))?.get(seal.tag) === seal;
  /** Its app may have the number now, which only a look says. */
  function lookAgain(app: ContractAddress, tag: bigint) {
    const seal = seals.get(toBase58(app))?.get(tag);
    if (!seal) return;
    seal.isFull = true;
    if (seal.at !== undefined) Object.assign(seal, { at: undefined, due: performance.now() + PUT_MS });
  }

  /** Whether this request has to wait for others of its app to be opened or taken back. */
  function isTooMany({ app, tag }: Request) {
    const its = sealed >= MOST_SEALS && seals.get(toBase58(app));
    return !!its && its.has(tag) && its.size > MOST_SEALS / seals.size;
  }

  /** Gives apps the numbers whose last secret came from Stellar, one after the other for each: an app can keep such a call from running.
   * One that is lost goes out again after a later look, until the app has its number or refuses it. */
  const handing = new Map<string, Promise<void>>();
  function hand(seal: Seal, call: () => ReturnType<typeof run>) {
    if (seal.handing) return;
    seal.handing = true;
    const { app, tag } = seal, name = toBase58(app), before = handing.get(name);
    const now = (async () => {
      await before;
      if (stopping.signal.aborted) return;
      try {
        // Its app runs in it, as in a timer's call.
        if (o.isFull?.() || !affords(name)) return void (seal.due = performance.now() + PUT_MS);
        charge(name, (await call()).receipt);
      } catch (e) {
        o.onError(e);
        if (!refusal(e)) return void (seal.due = performance.now() + Math.min(PUT_MS * 2 ** seal.losses++, REFUSED_RETRY_MS));
      } finally {
        seal.handing = false;
      }
      if (isKept(seal)) unseal(app, tag);
    })().finally(() => handing.get(name) === now && handing.delete(name));
    handing.set(name, now);
    work(() => now);
  }

  /** Takes in the secrets that players put on Stellar. */
  async function takeSecrets() {
    const now = performance.now();
    const { open: give, put } = FlybyRandom.v0_1;
    const by = (method: typeof give | typeof put, args: { app: ContractAddress; tag: bigint; place: bigint; secret: Uint8Array & { readonly length: 32 } }) => () =>
      run(o.wallet, method.invocation(o.random, gas(), args), method, RUN_MS);
    const all = [...seals.values()].flatMap((its) => [...its.values()].filter(({ due, handing }) => due <= now && !handing));
    for (const some of groups(all.filter(({ at }) => at === undefined), READ_AT_ONCE)) {
      await Promise.all(some.map(async (seal) => {
        const { app, tag } = seal;
        const { value, stateBlockHeight: height } = await FlybyRandom.v0_1.sealed.view({ client: o.client, address: o.random, args: { app, tag } });
        const missing = value?.hashes.flatMap((hash, i) => (value.secrets[i] ? [] : [{ hash, place: BigInt(i) }])) ?? [];
        // Its app asked again meanwhile, and this was about the one before.
        if (!isKept(seal)) return;
        // Pushed out by others. Or it was just answered, which the next look sees.
        const isLeft = value && !value.answer && !requests.has(keyOf(app, tag));
        seal.until = isLeft ? seal.until ?? height + CALL_BLOCKS : undefined;
        if (!value || (seal.until !== undefined && height > seal.until)) unseal(app, tag);
        else if (!missing.length) hand(seal, by(give, { app, tag, place: 0n, secret: value.secrets[0]! as never }));
        // An answer from before the last secret came in doesn't count.
        else if (value.answer && !seal.isFull) Object.assign(seal, { at: Number(value.answer.at), missing });
        else seal.due = now + PUT_MS;
      }));
    }
    const open = all.filter(({ at }) => at !== undefined);
    if (!open.length) return;
    // For no longer, as Stellar may close no ledgers, and a start and a stop wait for this.
    await o.memos.read(open.reduce((least, { at }) => Math.min(least, at!), Infinity), AbortSignal.any([stopping.signal, AbortSignal.timeout(MOST_READ_MS)]));
    const found = open.flatMap((seal) => {
      const known = seal.missing.flatMap(({ hash, place }) => {
        const secret = o.memos.find(hash)?.secret as (Uint8Array & { readonly length: 32 }) | undefined;
        return secret ? [{ app: seal.app, tag: seal.tag, place, secret }] : [];
      });
      return known.length ? [{ seal, known }] : [];
    });
    for (const some of groups(found, READ_AT_ONCE)) {
      await Promise.all(some.map(async ({ seal, known }) => {
        Object.assign(seal, { at: undefined, due: now + PUT_MS });
        try {
          // First without the app, which could refuse its number or hold it up. So the secret counts as given in any case.
          for (const one of known) await by(put, one)();
          if (known.length === seal.missing.length) hand(seal, by(give, known[0]!));
        } catch (e) {
          o.onError(e);
        }
      }));
    }
  }

  /** One look at Stellar for all requests whose operator's part was out at the same time. */
  const looks = new Map<number, Promise<SignedLedger>>();
  const stopping = new AbortController();
  function firstAfter(at: number) {
    const look = looks.get(at) ?? ledgerAfter(o.stellar, at, validators!, stopping.signal).finally(() => looks.delete(at));
    looks.set(at, look);
    return look;
  }

  /** Finds the ledger that opens a request, and has it brought. */
  async function seek(job: Closing, isAnswered = false) {
    const { app, tag } = job;
    const key = keyOf(app, tag);
    const isOurs = () => ledgers.get(key) === job && !stopping.signal.aborted;
    while (isOurs() && !job.ledger) {
      try {
        const { value } = await FlybyRandom.v0_1.sealed.view({ client: o.client, address: o.random, args: { app, tag } });
        if (!isOurs()) return;
        if (!value && !isAnswered) return waiting.delete(ledgers, key);
        if (value?.answer) {
          const from = Number(value.answer.at) + AFTER_MS;
          const ledger = await firstAfter(from);
          if (!isOurs()) return;
          if (Number(ledger.closed_ms) > from + WITHIN_MS) {
            waiting.delete(ledgers, key);
            dirty = true;
            return o.onError(new Error(`No ledger completes ${key}: the first one after the answer closed too late, or no validator that we know signed it. Its app can take it back`));
          }
          job.ledger = ledger;
        }
        // The event of the answer brings us here again.
        else if (!isAnswered) return;
        // The view was from before the answer that we heard of.
        else await sleep(o.blockMs);
      } catch (e) {
        if (!isOurs()) return;
        o.onError(e);
        await sleep(RETRY_MS * 10);
      }
    }
    job.due = Date.now();
  }

  /** One value for each app in turn, so that an app with many holds up only itself. */
  function proveNext(now: number) {
    const free = mostProving - proving.size;
    if (free <= 0) return;
    if (!requests.size) turns.clear();
    const found = new Map<string, Request[]>();
    for (const [key, job] of requests) {
      if (job.proof || job.proving || job.rests > now || isTooMany(job)) continue;
      const app = appOf(key);
      const jobs = found.get(app);
      if (!jobs) found.set(app, [job]);
      else if (jobs.length < free) jobs.push(job);
    }
    const next = [...found].flatMap(([app, jobs]) =>
      jobs.map((job, nth) => ({ app, job, nth, last: turns.get(app) ?? 0, other: Number(!waiting.known.has(app)) })));
    next.sort((a, b) => a.nth - b.nth || a.other - b.other || a.last - b.last);
    for (const { app, job } of next.slice(0, free)) {
      turns.set(app, ++turn);
      work(() => prove(job), proving);
    }
  }

  async function attempt(job: Job, call: (pollMs?: number) => ReturnType<typeof run>) {
    const app = toBase58(job.app);
    const other = Number(!waiting.known.has(app));
    job.sending = true;
    sendingOthers += other;
    sending.set(app, (sending.get(app) ?? 0) + 1);
    try {
      const { receipt } = await call(other ? POLL_OTHERS_MS : undefined);
      charge(app, receipt);
      job.failures = job.refusals = 0;
      return true;
    } catch (e) {
      if (refusal(e)) job.refusals++;
      failed(job);
      return false;
    } finally {
      job.sending = false;
      sendingOthers -= other;
      const left = sending.get(app)! - 1;
      if (left) sending.set(app, left);
      else sending.delete(app);
    }
  }

  async function tick(job: Ticking) {
    const { app, tag, every } = job;
    const { run: method } = FlybyTasks.v0_1;
    const next = Math.max(job.due + every, Date.now());
    const ok = await attempt(job, (pollMs) =>
      run(o.wallet, method.invocation(o.tasks, gas(), { app, tag }), method, RUN_MS, pollMs),
    );
    // Only now, as one that was lost or came too early is still due. News of it may have come first.
    if (ok && job.every === every) job.due = Math.max(job.due, next);
    const key = keyOf(app, tag);
    if (ok || tasks.get(key) !== job) return;
    if (job.refusals < MAX_REFUSALS) return reload(app, tag);
    waiting.delete(tasks, key);
    dirty = true;
    o.onError(new Error(`Dropped the timer ${key}: its app keeps refusing`));
  }

  async function fulfil(job: Request) {
    const { app, tag } = job;
    const { fulfil: method } = FlybyRandom.v0_1;
    const proof = job.proof!;
    const ok = await attempt(job, (pollMs) => run(o.wallet, method.invocation(o.random, gas(), { app, tag, proof }), method, RUN_MS, pollMs));
    const key = keyOf(app, tag);
    if ((!ok && job.refusals < MAX_ANSWERS) || requests.get(key) !== job) return;
    waiting.delete(requests, key);
    dirty = true;
    if (!ok) o.onError(new Error(`Dropped the random value ${key}: its app keeps refusing`));
  }

  async function bring(job: Closing) {
    const { app, tag } = job;
    const { bring: method } = FlybyRandom.v0_1;
    const { sequence: _, ...ledger } = job.ledger!;
    const ok = await attempt(job, (pollMs) => run(o.wallet, method.invocation(o.random, gas(), { app, tag, ledger }), method, RUN_MS, pollMs));
    const key = keyOf(app, tag);
    if ((!ok && job.refusals < MAX_ANSWERS) || ledgers.get(key) !== job) return;
    waiting.delete(ledgers, key);
    dirty = true;
    if (!ok) o.onError(new Error(`Dropped the ledger for ${key}: its app keeps refusing`));
  }

  let dirty = false;
  /** How far the arrivals were read, beside `block`. */
  let met = block;
  let saved = block;
  const save = () => {
    // Blocks without news count too, now and then: none from the saved one on may go.
    const both = met < block ? met : block;
    if (!dirty && both - saved < SAVE_AFTER) return;
    dirty = false;
    saved = both;
    const name = (key: string) => ({ app: appOf(key), tag: key.slice(key.indexOf("/") + 1) });
    o.save({
      block: String(both),
      tasks: [...tasks.keys()].map(name),
      requests: [...requests].map(([key, r]) => ({ ...name(key), count: String(r.count), seed: Buffer.from(r.seed).toString("hex") })),
      ledgers: [...ledgers.keys()].map(name),
      seals: [...seals].flatMap(([app, its]) => [...its.keys()].map((tag) => ({ app, tag: String(tag) }))),
      apps: [...waiting.known],
    });
  };
  for (const { app, tag, count, seed } of o.owed.requests) {
    const at = engineAddress(app);
    waiting.add(requests, `${app}/${tag}`, { app: at, tag: BigInt(tag), count: BigInt(count), seed: Buffer.from(seed, "hex"), ...idle() });
  }
  for (const { app, tag } of o.owed.ledgers ?? []) {
    const job: Closing = { app: engineAddress(app), tag: BigInt(tag), ...idle(), due: Infinity };
    waiting.add(ledgers, `${app}/${tag}`, job);
    void seek(job);
  }
  for (const { app, tag } of o.owed.seals ?? []) keepSeal(engineAddress(app), BigInt(tag), 0);
  // Before anyone can say that they are missing, as they may have come while this was off.
  if (sealed) await takeSecrets().catch(o.onError);
  for (const some of groups(o.owed.tasks, READ_AT_ONCE)) {
    await Promise.all(some.map((t) => patiently(() => reload(engineAddress(t.app), BigInt(t.tag)))));
  }
  const timer = setInterval(() => {
    const now = Date.now();
    const uptime = performance.now();
    if (lines.size && uptime - behindAt > CALM_MS) closeLines();
    proveNext(uptime);
    if (o.isFull?.()) return;
    const out = (key: string) => sending.get(appOf(key)) ?? 0;
    const isKnown = (key: string) => waiting.known.has(appOf(key));
    const busy = (key: string) => (isKnown(key)
      ? out(key) >= Math.min(MOST_SENDING, (MOST_SENDING_ALL - working.size) / PART)
      : out(key) >= MOST_SENDING || sendingOthers >= MOST_SENDING_OTHERS - (out(key) ? FOR_FIRST : 0));
    const cost = costOf(CALL_BYTES);
    const spent = new Set(["known", "others"].filter((group) => bytesOfAll.secondsTo(group, cost) > 0));
    const pays = new Map<string, boolean>();
    /** Whether the app has bytes left for a call. */
    const canPay = (key: string) => {
      const app = appOf(key);
      const can = pays.get(app) ?? (!spent.has(groupOf(app)) && bytes.secondsTo(app, cost) <= 0);
      pays.set(app, can);
      return can;
    };
    // One at a time: of two ticks in a block, the engine keeps one and stalls the other.
    const ready = (jobs: Map<string, Job>) => {
      // Without a copy of the list, as this is done for each block and most of them wait for hours.
      const found: [string, Job][] = [];
      for (const [key, j] of jobs) if (j.rests <= uptime && (jobs !== tasks || j.due <= now) && !j.sending && !busy(key) && canPay(key)) found.push([key, j]);
      return found;
    };
    // The longest wait first, or an app's fast timers would take all of its places.
    const proved = ready(requests).filter(([, j]) => (j as Request).proof);
    const closed = ready(ledgers).filter(([, j]) => (j as Closing).ledger);
    const longest = [...ready(tasks), ...proved, ...closed].sort(([, a], [, b]) => a.due - b.due);
    // Whose app has the fewest calls out and went longest without, or a few apps with a long backlog would keep the rest waiting.
    const nths = new Map<string, number>();
    const inTurn = longest.map(([key, job]) => {
      const app = appOf(key);
      const nth = nths.get(app) ?? out(key);
      nths.set(app, nth + 1);
      return { key, app, job, nth, last: served.get(app) ?? 0, other: Number(!isKnown(key)) };
    }).sort((a, b) => a.other - b.other || a.nth - b.nth || a.last - b.last);
    if (served.size > MOST_ALL) served.clear();
    if (logs.size > MOST_ALL) logs.clear();
    for (const { key, app, job } of inTurn) {
      if (working.size >= MOST_SENDING_ALL) break;
      if (!pays.get(app) || busy(key)) continue;
      if (!affords(app)) {
        pays.set(app, false);
        continue;
      }
      served.set(app, ++serving);
      const ticking = tasks.get(key);
      if (ledgers.get(key) === job) work(() => bring(job as Closing));
      else work(() => (ticking === job ? tick(ticking) : fulfil(job as Request)));
    }
  }, o.blockMs);

  // Only now: a save before all that is owed was read back would forget the rest.
  // Behind by a second at most, and reading an event twice does no harm.
  const saver = setInterval(save, 1000);
  const forget = setInterval(() => said.clear(), 60_000);
  const secrets = setInterval(() => {
    // Also while the session is full, as the time in which a secret counts goes on.
    if (!sealed || taking) return;
    taking = takeSecrets().catch(o.onError).finally(() => (taking = undefined));
  }, MEMOS_MS);
  let taking: Promise<void> | undefined;
  const arrivals = [ReceiveEvent.filter({ addresses: [o.port] })];
  const meetTo = (told: bigint) => {
    if (told > met) met = told;
    return arrivals;
  };
  const stopMeeting = tail(o.client, meetTo, o.blockMs, (events) => {
    for (const e of events) {
      const app = ReceiveEvent.decode(e.event)?.fields.engine_app;
      if (!app) continue;
      waiting.meet(toBase58(app));
      if (lines.size) openLine(toBase58(app));
      dirty = true;
    }
  }, o.onError, block);
  const readTo = (told: bigint) => {
    if (told > block) block = told;
    return allOf([o.tasks, o.random]);
  };
  const stopTail = tail(o.client, readTo, o.blockMs, takeAll, o.onError, block);

  return async () => {
    stopping.abort();
    clearInterval(timer);
    clearInterval(saver);
    clearInterval(forget);
    clearInterval(secrets);
    await taking;
    await Promise.all([stopTail(), stopMeeting()]);
    closeLines();
    await Promise.all(closing);
    await Promise.all([...working, ...proving]);
    save();
  };
}

/** An engine that has just started now and then cannot answer a read yet. */
async function patiently<T>(read: () => Promise<T>) {
  for (let left = 40; ; left--) {
    try {
      return await read();
    } catch (e) {
      if (left === 0) throw e;
      await sleep(250);
    }
  }
}
