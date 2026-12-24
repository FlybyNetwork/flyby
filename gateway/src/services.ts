// Runs apps' timed tasks and answers their requests for random values.

import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress } from "@thruputchain/client";
import { toBase58 } from "@thruputchain/client";
import { type Client, engineAddress, gas, type randomProver, refusal, run, type Wallet } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_port.ts";
import { FlybyRandom, decodeEvent as randomEvent } from "@flyby/sdk/bindings/flyby_random.ts";
import { FlybyTasks, decodeEvent as taskEvent } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { allOf, type EngineEvent, groups, tail } from "./tail.ts";

const { ReceiveEvent } = flyby_engine.v0_1;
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
/** How many timers are read back at once after a restart. */
const READ_AT_ONCE = 100;
const MOST_SENDING = 32;
/** And for all apps: each call holds a connection to the engine, and a machine has a limited number. */
const MOST_SENDING_ALL = 2000;
/** How many values the thread that proves them is given for each 10 ms until it is asked again.
 * The rest wait here for their app's turn. */
const MOST_PROVING = 4;
const RETRY_MS = 100;
const MAX_RETRY_MS = 60_000;
const REFUSED_RETRY_MS = 600_000;

/** What the services still owe, so a restart does not have to read all history. */
export interface Owed {
  block: string;
  tasks: { app: string; tag: string }[];
  requests: { app: string; tag: string; count: string; seed: string }[];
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
  blockMs: number;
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
  /** Not before this time, in milliseconds. */
  due: number;
}
type Ticking = Job & { every: number };
type Request = Job & { count: bigint; seed: Uint8Array; proving?: boolean; proof?: Awaited<ReturnType<ServiceOptions["prove"]>> };

const idle = () => ({ sending: false, failures: 0, refusals: 0, news: 0, seen: 0n, due: Date.now() });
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
  /** Apps with a record from Stellar. */
  readonly known = new Set<string>();
  readonly #ranks = { known: new Ranks(), others: new Ranks() };
  readonly #apps = new Map<string, Set<{ from: Map<string, Job>; key: string }>>();
  readonly #places = new Map<Job, { from: Map<string, Job>; key: string }>();
  readonly #dropped: (key: string, why: string) => void;

  constructor(known: string[], dropped: (key: string, why: string) => void) {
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
    if (mine >= MOST_EACH) return this.#dropped(key, `its app has ${MOST_EACH} timers and random requests waiting`);
    if (this.#places.size >= MOST_ALL) {
      const crowded = "too many timers and random requests are waiting";
      const comes = this.known.has(app);
      const other = this.#ranks.others.first();
      const { app: from, places } = comes && !other.app ? this.#ranks.known.first() : other;
      const yields = from && ((comes && from === other.app) || places > mine + 1);
      if (!yields) return this.#dropped(key, crowded);
      const newest = [...this.#apps.get(from)!].at(-1)!;
      this.delete(newest.from, newest.key);
      this.#dropped(newest.key, crowded);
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
  const known = await patiently(() => FlybyRandom.v0_1.key.view({ client: o.client, address: o.random, args: undefined }))
    .catch((cause) => ({ value: undefined, cause }));
  if (!known.value || !Buffer.from(known.value).equals(o.key)) {
    const cause = "cause" in known ? known.cause : undefined;
    throw new Error("This session's random contract is not made for our key, so another version of this code opened it. Go back to that one, or move its folder away to start a new session", { cause });
  }
  const waiting = new Waiting(o.owed.apps ?? [], (key, why) => o.onError(new Error(`Dropped ${key}: ${why}`)));
  const { tasks, requests } = waiting;
  const working = new Set<Promise<void>>();
  const proving = new Set<Promise<void>>();
  const mostProving = MOST_PROVING * Math.ceil(o.blockMs / 10);
  /** When each app last had a value proved, counted in values. */
  const turns = new Map<string, number>();
  let turn = 0;
  let block = BigInt(o.owed.block);
  const sending = new Map<string, number>();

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

  function take(events: EngineEvent[]) {
    for (const e of events) {
      const received = ReceiveEvent.decode(e.event);
      if (received) waiting.meet(toBase58(received.fields.engine_app));
      const task = taskEvent(e.event);
      if (task) {
        const { tag, task: now } = task.fields;
        // It ran or was set anew, so earlier failures no longer count.
        const job = tasks.get(keyOf(task.topics.app, tag));
        if (job?.failures) Object.assign(job, { failures: 0, refusals: 0, due: 0 });
        if (job) job.news++;
        setTask(task.topics.app, tag, now);
        const kept = tasks.get(keyOf(task.topics.app, tag));
        if (kept) kept.seen = e.blockHeight;
      }
      const random = randomEvent(e.event);
      if (random?.name === "RandomRequestEvent") {
        const { app } = random.topics;
        const { tag, count, seed } = random.fields;
        const key = keyOf(app, tag);
        waiting.add(requests, key, { app, tag, count, seed, ...idle() });
      } else if (random) {
        waiting.delete(requests, keyOf(random.topics.app, random.fields.tag));
      }
      block = e.blockHeight;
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
    job.due = Date.now() + Math.min(RETRY_MS * 2 ** job.failures++, most);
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

  /** One value for each app in turn, so that an app with many holds up only itself. */
  function proveNext(now: number) {
    const free = mostProving - proving.size;
    if (free <= 0) return;
    if (!requests.size) turns.clear();
    const found = new Map<string, Request[]>();
    for (const [key, job] of requests) {
      if (job.proof || job.proving || job.due > now) continue;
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

  async function attempt(job: Job, call: () => Promise<unknown>) {
    const app = toBase58(job.app);
    job.sending = true;
    sending.set(app, (sending.get(app) ?? 0) + 1);
    try {
      await call();
      job.failures = job.refusals = 0;
      return true;
    } catch (e) {
      if (refusal(e)) job.refusals++;
      failed(job);
      return false;
    } finally {
      job.sending = false;
      const left = sending.get(app)! - 1;
      if (left) sending.set(app, left);
      else sending.delete(app);
    }
  }

  async function tick(job: Ticking) {
    const { app, tag } = job;
    const { run: method } = FlybyTasks.v0_1;
    const ok = await attempt(job, () =>
      run(o.wallet, method.invocation(o.tasks, gas(), { app, tag }), method),
    );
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
    const ok = await attempt(job, () => run(o.wallet, method.invocation(o.random, gas(), { app, tag, proof }), method));
    const key = keyOf(app, tag);
    if ((!ok && job.refusals < MAX_ANSWERS) || requests.get(key) !== job) return;
    waiting.delete(requests, key);
    dirty = true;
    if (!ok) o.onError(new Error(`Dropped the random value ${key}: its app keeps refusing`));
  }

  let dirty = false;
  const save = () => {
    if (!dirty) return;
    dirty = false;
    const name = (key: string) => ({ app: appOf(key), tag: key.slice(key.indexOf("/") + 1) });
    o.save({
      block: String(block),
      tasks: [...tasks.keys()].map(name),
      requests: [...requests].map(([key, r]) => ({ ...name(key), count: String(r.count), seed: Buffer.from(r.seed).toString("hex") })),
      apps: [...waiting.known],
    });
  };
  for (const { app, tag, count, seed } of o.owed.requests) {
    const at = engineAddress(app);
    waiting.add(requests, `${app}/${tag}`, { app: at, tag: BigInt(tag), count: BigInt(count), seed: Buffer.from(seed, "hex"), ...idle() });
  }
  for (const some of groups(o.owed.tasks, READ_AT_ONCE)) {
    await Promise.all(some.map((t) => patiently(() => reload(engineAddress(t.app), BigInt(t.tag)))));
  }
  const timer = setInterval(() => {
    const now = Date.now();
    proveNext(now);
    const busy = (key: string) => (sending.get(appOf(key)) ?? 0) >= MOST_SENDING;
    // One at a time: of two ticks in a block, the engine keeps one and stalls the other.
    const ready = (jobs: Map<string, Job>) => [...jobs].filter(([key, j]) => j.due <= now && !j.sending && !busy(key));
    // The longest wait first, or an app's fast timers would take all of its places.
    const proved = ready(requests).filter(([, j]) => (j as Request).proof);
    for (const [key, job] of [...ready(tasks), ...proved].sort(([, a], [, b]) => a.due - b.due)) {
      if (working.size >= MOST_SENDING_ALL) break;
      if (busy(key)) continue;
      const ticking = tasks.get(key);
      if (ticking !== job) work(() => fulfil(job as Request));
      else {
        ticking.due = Math.max(ticking.due + ticking.every, now);
        work(() => tick(ticking));
      }
    }
  }, o.blockMs);

  // Only now: a save before all that is owed was read back would forget the rest.
  // Behind by a second at most, and reading an event twice does no harm.
  const saver = setInterval(save, 1000);
  const stopTail = tail(o.client, () => [...allOf([o.tasks, o.random]), ReceiveEvent.filter({ addresses: [o.port] })], o.blockMs, take, o.onError, block);

  return async () => {
    clearInterval(timer);
    clearInterval(saver);
    await stopTail();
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
