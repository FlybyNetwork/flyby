// Runs apps' timed tasks and answers their requests for random values.

import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress } from "@thruputchain/client";
import { toBase58 } from "@thruputchain/client";
import type { FixedBytes } from "@thruputchain/client/contract";
import { type Client, engineAddress, gas, refusal, run, type Wallet } from "@flyby/sdk";
import { FlybyRandom, decodeEvent as randomEvent } from "@flyby/sdk/bindings/flyby_random.ts";
import { FlybyTasks, decodeEvent as taskEvent } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { type EngineEvent, tail } from "./tail.ts";

const MS = 1_000_000n;
/** A timer whose app refuses this many calls in a row is dropped. */
const MAX_REFUSALS = 10;
/** A random request keeps its tag until it is answered, so it is tried for a week. */
const MAX_ANSWERS = 1000;
/** Timers and random requests of one app: how many may wait, and how many calls for
 * them are out at once, so that its thousands do not hold up other apps'. */
const MOST_EACH = 1000;
const MOST_SENDING = 32;
const RETRY_MS = 100;
const MAX_RETRY_MS = 60_000;
const REFUSED_RETRY_MS = 600_000;

/** What the services still owe, so a restart does not have to read all history. */
export interface Owed {
  block: string;
  tasks: { app: string; tag: string }[];
  requests: { app: string; tag: string; round: string }[];
}

export interface ServiceOptions {
  client: Client;
  wallet: Wallet;
  tasks: ContractAddress;
  random: ContractAddress;
  /** The secret of a round and the hash that binds the operator to it. */
  secret: (round: bigint) => FixedBytes<32>;
  commitment: (round: bigint) => FixedBytes<32>;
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
type Request = Job & { round: bigint };

const idle = { sending: false, failures: 0, refusals: 0, news: 0, seen: 0n, due: 0 };
const keyOf = (app: ContractAddress, tag: bigint) => `${toBase58(app)}/${tag}`;
const appOf = (key: string) => key.slice(0, key.indexOf("/"));

export async function startServices(o: ServiceOptions) {
  const tasks = new Map<string, Ticking>();
  const requests = new Map<string, Request>();
  const working = new Set<Promise<void>>();
  let block = BigInt(o.owed.block);
  const readRound = async () =>
    (await FlybyRandom.v0_1.round.view({ client: o.client, address: o.random, args: undefined }))
      .value.number;
  let round = await patiently(readRound);
  let turning = false;
  const sending = new Map<string, number>();

  function hasRoom(key: string) {
    const app = appOf(key);
    let waiting = 0;
    for (const jobs of [tasks, requests]) for (const other of jobs.keys()) if (appOf(other) === app) waiting++;
    if (waiting < MOST_EACH) return true;
    o.onError(new Error(`Dropped ${key}: its app has ${MOST_EACH} timers and random requests waiting`));
    return false;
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
    if (!task) return void tasks.delete(key);
    const old = tasks.get(key);
    const every = Number(task.every_ms);
    // The block that runs a tick must be stamped after it is due.
    const due = Number(task.due / MS) + o.blockMs;
    if (!old) hasRoom(key) && tasks.set(key, { app, tag, ...idle, every, due });
    // This may be news of a tick older than the one last sent.
    else if (old.every === every) old.due = Math.max(old.due, due);
    else Object.assign(old, { every, due });
  }

  function take(events: EngineEvent[]) {
    for (const e of events) {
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
        const { tag, round: asked } = random.fields;
        const key = keyOf(app, tag);
        if (requests.has(key) || hasRoom(key)) requests.set(key, { app, tag, round: asked.number, ...idle });
      } else if (random) {
        requests.delete(keyOf(random.topics.app, random.fields.tag));
      }
      block = e.blockHeight;
    }
    dirty = true;
  }

  function work(job: () => Promise<void>) {
    const done = job()
      .catch(o.onError)
      .finally(() => working.delete(done));
    working.add(done);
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
      const most = job.refusals > MAX_REFUSALS ? REFUSED_RETRY_MS : MAX_RETRY_MS;
      job.due = Date.now() + Math.min(RETRY_MS * 2 ** job.failures++, most);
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
    tasks.delete(key);
    dirty = true;
    o.onError(new Error(`Dropped the timer ${key}: its app keeps refusing`));
  }

  async function turn() {
    turning = true;
    const next = round + 1n;
    try {
      const { turn: method } = FlybyRandom.v0_1;
      const args = { number: next, commitment: o.commitment(next) };
      await run(o.wallet, method.invocation(o.random, gas(), args), method);
      round = next;
    } catch (e) {
      // It may have landed all the same. A view can be behind, never ahead.
      const seen = await readRound();
      if (seen <= round) {
        await sleep(1000);
        throw e;
      }
      round = seen;
    } finally {
      turning = false;
    }
  }

  async function fulfil(job: Request) {
    const { app, tag } = job;
    const { fulfil: method } = FlybyRandom.v0_1;
    const args = { app, tag, secret: o.secret(job.round) };
    const ok = await attempt(job, () =>
      run(o.wallet, method.invocation(o.random, gas(), args), method),
    );
    const key = keyOf(app, tag);
    if ((!ok && job.refusals < MAX_ANSWERS) || requests.get(key) !== job) return;
    requests.delete(key);
    dirty = true;
    if (!ok) o.onError(new Error(`Dropped the random value ${key}: its app keeps refusing`));
  }

  let dirty = false;
  const save = () => {
    if (!dirty) return;
    dirty = false;
    const name = ({ app, tag }: Job) => ({ app: toBase58(app), tag: String(tag) });
    o.save({
      block: String(block),
      tasks: [...tasks.values()].map(name),
      requests: [...requests.values()].map((r) => ({ ...name(r), round: String(r.round) })),
    });
  };
  for (const { app, tag, round: asked } of o.owed.requests) {
    const at = engineAddress(app);
    requests.set(`${app}/${tag}`, { app: at, tag: BigInt(tag), round: BigInt(asked), ...idle });
  }
  await Promise.all(
    o.owed.tasks.map((t) => patiently(() => reload(engineAddress(t.app), BigInt(t.tag)))),
  );
  const timer = setInterval(() => {
    const now = Date.now();
    const busy = (key: string) => (sending.get(appOf(key)) ?? 0) >= MOST_SENDING;
    for (const [key, job] of tasks) {
      // One at a time: of two ticks in a block, the engine keeps one and stalls the other.
      if (job.due > now || job.sending || busy(key)) continue;
      job.due = Math.max(job.due + job.every, now);
      work(() => tick(job));
    }
    for (const [key, job] of requests) {
      if (job.round >= round) {
        if (!turning) work(turn);
      } else if (!job.sending && job.due <= now && !busy(key)) {
        work(() => fulfil(job));
      }
    }
  }, o.blockMs);

  // Only now: a save before all that is owed was read back would forget the rest.
  // Behind by a second at most, and reading an event twice does no harm.
  const saver = setInterval(save, 1000);
  const stopTail = tail(o.client, () => [o.tasks, o.random], o.blockMs, take, o.onError, block);

  return async () => {
    clearInterval(timer);
    clearInterval(saver);
    await stopTail();
    await Promise.all(working);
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
