// Runs apps' timed tasks and answers their requests for random values.

import type { ContractAddress } from "@thruputchain/client";
import { toBase58 } from "@thruputchain/client";
import type { FixedBytes } from "@thruputchain/client/contract";
import { type Client, engineAddress, gas, run, type Wallet } from "@flyby/sdk";
import { FlybyRandom, decodeEvent as randomEvent } from "@flyby/sdk/bindings/flyby_random.ts";
import { FlybyTasks, decodeEvent as taskEvent } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { type EngineEvent, tail } from "./tail.ts";

const MS = 1_000_000n;
/** Ticks of one task sent ahead of their confirmations. */
const MAX_AHEAD = 5;
/** An app that refuses this many calls in a row is left alone. */
const MAX_FAILURES = 10;
const RETRY_MS = 100;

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
  sending: number;
  failures: number;
  /** Not before this time, in milliseconds. */
  due: number;
}
type Ticking = Job & { every: number; left: number };
type Request = Job & { round: bigint };

const idle = { sending: 0, failures: 0, due: 0 };
const keyOf = (app: ContractAddress, tag: bigint) => `${toBase58(app)}/${tag}`;

export async function startServices(o: ServiceOptions) {
  const tasks = new Map<string, Ticking>();
  const requests = new Map<string, Request>();
  const working = new Set<Promise<void>>();
  let block = BigInt(o.owed.block);
  let round = (await FlybyRandom.v0_1.round.view({ client: o.client, address: o.random, args: undefined }))
    .value.number;
  let turning = false;

  async function reload(app: ContractAddress, tag: bigint) {
    const call = { client: o.client, address: o.tasks, args: { app, tag } };
    const { value } = await FlybyTasks.v0_1.task.view(call);
    setTask(app, tag, value, true);
  }

  function setTask(
    app: ContractAddress,
    tag: bigint,
    task: { every_ms: bigint; left: bigint; due: bigint } | null,
    exact = false,
  ) {
    const key = keyOf(app, tag);
    if (!task) return void tasks.delete(key);
    const old = tasks.get(key);
    const every = Number(task.every_ms);
    // The block that runs a tick must be stamped after it is due.
    const next = { every, left: Number(task.left), due: Number(task.due / MS) + o.blockMs };
    if (!old) return void tasks.set(key, { app, tag, ...idle, ...next });
    // While ticks are on their way, our own count is ahead of the chain's.
    if (exact) next.due = Math.max(next.due, old.due);
    if (exact || !old.sending || old.every !== every) Object.assign(old, next);
  }

  function take(events: EngineEvent[]) {
    for (const e of events) {
      const task = taskEvent(e.event);
      if (task) setTask(task.topics.app, task.fields.tag, task.fields.task);
      const random = randomEvent(e.event);
      if (random?.name === "RandomRequestEvent") {
        const { app } = random.topics;
        const { tag, round: asked } = random.fields;
        requests.set(keyOf(app, tag), { app, tag, round: asked.number, ...idle });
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

  async function attempt(jobs: Map<string, Job>, job: Job, call: () => Promise<unknown>) {
    job.sending++;
    try {
      await call();
      job.failures = 0;
      return true;
    } catch (e) {
      job.due = Date.now() + RETRY_MS * ++job.failures;
      const key = keyOf(job.app, job.tag);
      if (job.failures >= MAX_FAILURES && jobs.get(key) === job) {
        jobs.delete(key);
        o.onError(new Error(`Gave up on ${key}`, { cause: e }));
      }
      return false;
    } finally {
      job.sending--;
    }
  }

  async function tick(job: Ticking) {
    const { app, tag } = job;
    const { run: method } = FlybyTasks.v0_1;
    const ok = await attempt(tasks, job, () =>
      run(o.wallet, method.invocation(o.tasks, gas(), { app, tag }), method),
    );
    if (ok || job.sending || tasks.get(keyOf(app, tag)) !== job) return;
    job.left = Math.max(job.left, 1);
    await reload(app, tag);
  }

  async function turn() {
    turning = true;
    try {
      const { turn: method } = FlybyRandom.v0_1;
      const args = { commitment: o.commitment(round + 1n) };
      await run(o.wallet, method.invocation(o.random, gas(), args), method);
    } finally {
      // Read back rather than counted: a timed-out turn may still have landed.
      const call = { client: o.client, address: o.random, args: undefined };
      round = (await FlybyRandom.v0_1.round.view(call)).value.number;
      turning = false;
    }
  }

  async function fulfil(job: Request) {
    const { app, tag } = job;
    const { fulfil: method } = FlybyRandom.v0_1;
    const args = { app, tag, secret: o.secret(job.round) };
    const ok = await attempt(requests, job, () =>
      run(o.wallet, method.invocation(o.random, gas(), args), method),
    );
    const key = keyOf(app, tag);
    if (ok && requests.get(key) === job) requests.delete(key);
  }

  const timer = setInterval(() => {
    const now = Date.now();
    for (const job of tasks.values()) {
      if (job.due > now || job.left <= 0 || job.sending >= MAX_AHEAD) continue;
      job.due = Math.max(job.due + job.every, now);
      job.left--;
      work(() => tick(job));
    }
    for (const job of requests.values()) {
      if (job.round >= round) {
        if (!turning) work(turn);
      } else if (!job.sending && job.due <= now) {
        work(() => fulfil(job));
      }
    }
  }, o.blockMs);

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
  // Behind by a second at most, and reading an event twice does no harm.
  const saver = setInterval(save, 1000);

  for (const { app, tag, round: asked } of o.owed.requests) {
    const at = engineAddress(app);
    requests.set(`${app}/${tag}`, { app: at, tag: BigInt(tag), round: BigInt(asked), ...idle });
  }
  await Promise.all(o.owed.tasks.map((t) => reload(engineAddress(t.app), BigInt(t.tag))));
  const stopTail = tail(o.client, () => [o.tasks, o.random], o.blockMs, take, o.onError, block);

  return async () => {
    clearInterval(timer);
    clearInterval(saver);
    await stopTail();
    await Promise.all(working);
    save();
  };
}
