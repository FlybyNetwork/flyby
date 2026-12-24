// What the timer and random services remember, against a pretend engine.
// Needs nothing running.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mock, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, ThruputError, toBase58 } from "@thruputchain/client";
import type { FixedBytes } from "@thruputchain/client/contract";
import { checkRandom, type Client, randomProver, type Wallet } from "@flyby/sdk";
import { flyby_engine as random_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { FlybyTasks, flyby_engine } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { type Owed, startServices } from "../src/services.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const app = toBase58(address(7));

/** Starts the services with an engine that has these events and accepts these calls. */
function start(t: TestContext, owed: Owed, events: unknown[] = [], call = async () => ({})) {
  const saves: Owed[] = [];
  const starting = startServices({
    client: {
      getEvents: async ({ start }: any) => ({
        events: start.anchor.blockHeight <= 60n ? events : [],
        latestIndexedBlockHeight: 60n,
        nextCursor: null,
      }),
    } as unknown as Client,
    wallet: { executeAndWait: call } as unknown as Wallet,
    tasks: address(1),
    random: address(2),
    prove: async () => ({ point: new Uint8Array(32), challenge: new Uint8Array(16), response: new Uint8Array(32) }) as any,
    blockMs: 2,
    owed,
    save: (now) => saves.push(now),
    onError: () => {},
  });
  // A failed test must not leave them running.
  t.after(async () => (await starting)());
  const timers = () => saves.at(-1)?.tasks.map((t) => t.tag).sort();
  return { saves, starting, timers };
}

/** What a view of a timer answers, and as of which block. */
function views(answer: (tag: bigint) => { task: unknown; at: bigint }) {
  mock.method(FlybyTasks.v0_1.task, "view", async ({ args }: any) => {
    const { task, at } = answer(args.tag);
    return { value: task, stateBlockHeight: at };
  });
}

test("a stop while timers are still being read back forgets none of them", async (t) => {
  t.after(() => mock.restoreAll());
  let ready = false;
  views((tag) => {
    if (tag === 2n && !ready) throw new Error("The engine is not ready");
    return { task: tag === 3n ? null : { every_ms: 60_000n, left: 5n, due: 1n << 61n }, at: 60n };
  });
  const { saves, starting, timers } = start(t, {
    block: "50",
    tasks: ["1", "2", "3"].map((tag) => ({ app, tag })),
    requests: [{ app, tag: "9", count: "1", seed: "00".repeat(32) }],
  });
  await sleep(1500);
  const early = saves.length;
  ready = true;
  const stop = await starting;
  await sleep(200);
  await stop();
  assert.equal(early, 0, "saved before everything was read back");
  assert.deepEqual(timers(), ["1", "2"]);
});

for (const [at, left] of [
  [59n, ["1"]],
  [60n, []],
] as const) {
  test(`a timer set in block 60 that a view of block ${at} does not have`, async (t) => {
    t.after(() => mock.restoreAll());
    views(() => ({ task: null, at }));
    const news = {
      name: "TaskEvent",
      topics: { app: address(7) },
      fields: { tag: 1n, task: { every_ms: 60_000n, left: 5n, due: 0n } },
    };
    mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.news);
    let calls = 0;
    const { starting, timers } = start(
      t,
      { block: "50", tasks: [], requests: [] },
      [{ blockHeight: 60n, event: { topics: [], data: new Uint8Array(), news } }],
      async () => {
        calls++;
        throw new Error("The call was lost");
      },
    );
    const stop = await starting;
    await sleep(300);
    await stop();
    assert.ok(calls > 0);
    assert.deepEqual(timers(), left);
  });
}

test("an app with thousands of timers and requests is held to its share", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  mock.method(random_engine.v0_1.RandomRequestEvent, "decode", (e: any) => e.request);
  const timer = (n: number, tag: number) => ({
    task: { name: "TaskEvent", topics: { app: address(n) }, fields: { tag: BigInt(tag), task: { every_ms: 50n, left: 5n, due: 0n } } },
  });
  const request = (n: number, tag: number) => ({
    request: { name: "RandomRequestEvent", topics: { app: address(n) }, fields: { tag: BigInt(tag), count: 1n, seed: new Uint8Array(32) } },
  });
  const list = (n: number, make: typeof timer | typeof request) => Array.from({ length: n }, (_, i) => make(7, i));
  const news = [...list(600, timer), ...list(600, request), timer(8, 0)];
  let calls = 0;
  const { saves, starting } = start(
    t,
    { block: "50", tasks: [], requests: [] },
    news.map((n) => ({ blockHeight: 60n, event: { topics: [], data: new Uint8Array(), ...n } })),
    // Calls that never end, so all that were let through are counted.
    () => (calls++, sleep(1500).then(() => ({}))),
  );
  const stop = await starting;
  await sleep(1200);
  const waiting = saves.at(-1)!;
  const sent = calls;
  await stop();
  assert.equal(waiting.tasks.filter((j) => j.app === app).length, 600);
  assert.equal(waiting.requests.length, 400);
  assert(waiting.tasks.some((j) => j.app !== app));
  assert.equal(sent, 32 + 1);
});

/** An engine that answers each call with the next of these, on a clock that leaps past every wait. */
function answers(...list: ("lost" | "refused" | "done")[]) {
  let clock = Date.now();
  mock.method(Date, "now", () => (clock += 700_000));
  const engine = {
    calls: 0,
    call: async () => {
      const answer = list[engine.calls++];
      if (answer === "done") return {};
      const transaction = { outcome: "failed", hash: new Uint8Array(32) } as any;
      throw answer === "refused"
        ? new ThruputError("transactionFailed", "No", { transaction })
        : new Error("The call was lost");
    },
  };
  return engine;
}
const times = <T>(n: number, what: T) => new Array<T>(n).fill(what);

async function until(done: () => boolean) {
  for (let i = 0; !done(); i++) {
    assert.ok(i < 600, "Timed out");
    await sleep(50);
  }
  await sleep(200);
}

test("a timer survives lost calls and nine refusals, and is dropped at the tenth in a row", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: { every_ms: 60_000n, left: 99n, due: 0n }, at: 60n }));
  const engine = answers(...times(15, "lost" as const), ...times(9, "refused" as const), "done", ...times(12, "refused" as const));
  const { starting, timers } = start(t, { block: "50", tasks: [{ app, tag: "1" }], requests: [] }, [], engine.call);
  const stop = await starting;
  await until(() => engine.calls >= 35);
  await stop();
  assert.equal(engine.calls, 35);
  assert.deepEqual(timers(), []);
});

test("a random request survives lost calls and is dropped at its thousandth refusal", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 60n }));
  const engine = answers(...times(20, "lost" as const), ...times(1010, "refused" as const));
  const owed = { block: "50", tasks: [], requests: [{ app, tag: "9", count: "1", seed: "00".repeat(32) }] };
  const { saves, starting } = start(t, owed, [], engine.call);
  const stop = await starting;
  await until(() => engine.calls >= 1020);
  await stop();
  assert.equal(engine.calls, 1020);
  assert.deepEqual(saves.at(-1)?.requests, []);
});

test("anyone can check a random value, and a wrong one is caught", async () => {
  const app = new Uint8Array(32).fill(3) as ContractAddress;
  const other = new Uint8Array(32).fill(8) as FixedBytes<32>;
  const seed = new Uint8Array(32).fill(9) as FixedBytes<32>;
  const operator = randomProver(new Uint8Array(32).fill(7));
  const request = { tag: 258n, count: 4n, seed };
  const asked = { topics: { app }, fields: { ...request, key: await operator.key } };
  const answer = async (prover: typeof operator, to: typeof request) => {
    const proof = await prover.prove({ app, ...to });
    const value = new Uint8Array(createHash("sha256").update("flyby_random/val").update(proof.point).digest()) as FixedBytes<32>;
    return { topics: { app }, fields: { tag: 258n, count: 4n, proof, value } };
  };
  const good = await answer(operator, request);
  assert.equal(await checkRandom(asked, good), true);
  const { fields } = good;
  const { proof } = fields;
  const unlike = await answer(operator, { ...request, seed: other });
  for (const wrong of [
    { ...good, topics: { app: other as Uint8Array as ContractAddress } },
    { ...good, fields: { ...fields, tag: 259n } },
    { ...good, fields: { ...fields, count: 5n } },
    { ...good, fields: { ...fields, value: other } },
    // Another key, another seed, and another time asked, each with its own good proof.
    await answer(randomProver(other), request),
    unlike,
    await answer(operator, { ...request, count: 5n }),
    { ...good, fields: { ...unlike.fields, proof: { ...proof, point: unlike.fields.proof.point } } },
    // Neither a scalar nor a point.
    { ...good, fields: { ...fields, proof: { ...proof, response: new Uint8Array(32).fill(255) as FixedBytes<32> } } },
    { ...good, fields: { ...fields, proof: { ...proof, point: new Uint8Array(32).fill(255) as FixedBytes<32> } } },
  ]) assert.equal(await checkRandom(asked, wrong), false);
});
