// What the timer and random services remember, against a pretend engine.
// Needs nothing running.

import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import type { Client, Wallet } from "@flyby/sdk";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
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
    secret: () => new Uint8Array(32) as any,
    commitment: () => new Uint8Array(32) as any,
    blockMs: 10,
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
  mock.method(FlybyRandom.v0_1.round, "view", async () => ({ value: { number: 5n } }));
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
    requests: [{ app, tag: "9", round: "3" }],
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
