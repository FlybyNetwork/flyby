// What the timer and random services remember, against a pretend engine.
// Needs nothing running.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mock, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, ThruputError, toBase58 } from "@thruputchain/client";
import type { FixedBytes } from "@thruputchain/client/contract";
import { checkRandom, type Client, randomProver, type Wallet } from "@flyby/sdk";
import { FlybyRandom, flyby_engine as random_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { FlybyTasks, flyby_engine } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { flyby_engine as port_engine } from "@flyby/sdk/bindings/flyby_port.ts";
import { type Owed, startServices } from "../src/services.ts";
import { ledger, serverOf } from "./ledgers.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const app = toBase58(address(7));

/** Starts the services with an engine that has these events and accepts these calls. */
function start(t: TestContext, owed: Owed, events: unknown[] = [], call: (invocation: any, wait?: any) => Promise<object> = async () => ({}), theirs: number | null = 5, proving = async () => {}, engine?: Client, isFull?: () => boolean, ledgers = [ledger(1, 0)], memos: Parameters<typeof startServices>[0]["memos"] = { read: async () => {}, find: () => undefined }, isLow?: () => boolean) {
  mock.method(FlybyRandom.v0_1.key, "view", async () => {
    if (theirs === null) throw new Error("No such method");
    return { value: address(theirs) };
  });
  mock.method(FlybyRandom.v0_1.validators, "view", async () => ({ value: { network: address(8), keys: [address(9)] } }));
  const proved: unknown[] = [];
  const saves: Owed[] = [];
  const starting = startServices({
    client: engine ?? {
      getEvents: async ({ start }: any) => ({
        events: start.anchor.blockHeight <= 60n ? events : [],
        latestIndexedBlockHeight: 60n,
        nextCursor: null,
      }),
    } as unknown as Client,
    wallet: { executeAndWait: async (...asked: [any, any]) => ({ receipt: { events: [] }, ...(await call(...asked)) }) } as unknown as Wallet,
    tasks: address(1),
    random: address(2),
    port: address(3),
    key: address(5),
    prove: async (request: any) => {
      proved.push(request);
      await proving();
      return { point: new Uint8Array(32), challenge: new Uint8Array(16), response: new Uint8Array(32) } as any;
    },
    stellar: serverOf(ledgers),
    memos,
    blockMs: 2,
    isFull,
    isLow,
    owed: { seals: [], ...owed },
    save: (now) => saves.push(now),
    onError: () => {},
  });
  // A failed test must not leave them running.
  t.after(async () => (await starting.catch(() => () => {}))());
  const timers = () => saves.at(-1)?.tasks.map((t) => t.tag).sort();
  return { saves, starting, timers, proved };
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

test("blocks without news count as read too", async (t) => {
  t.after(() => mock.restoreAll());
  const engine = { getEvents: async () => ({ events: [], latestIndexedBlockHeight: 5000n, nextCursor: null }) } as unknown as Client;
  const { saves, starting } = start(t, { block: "0", tasks: [], requests: [] }, [], undefined, undefined, undefined, engine);
  const stop = await starting;
  await sleep(1500);
  assert.deepEqual(saves.map(({ block }) => block), ["5000"]);
  await stop();
});

test("no more counts as read than both the timers' and the arrivals' events", async (t) => {
  t.after(() => mock.restoreAll());
  const port = toBase58(address(3));
  const engine = { getEvents: async ({ filters }: any) => ({ events: [], latestIndexedBlockHeight: toBase58(filters[0].addresses[0]) === port ? 2000n : 5000n, nextCursor: null }) } as unknown as Client;
  const { saves, starting } = start(t, { block: "0", tasks: [], requests: [] }, [], undefined, undefined, undefined, engine);
  const stop = await starting;
  await sleep(1500);
  assert.deepEqual(saves.map(({ block }) => block), ["2000"]);
  await stop();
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

test("the calls of many apps together are held to a total", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  const news = Array.from({ length: 3200 }, (_, i) => {
    const fields = { tag: BigInt(i % 32), task: { every_ms: 50n, left: 5n, due: 0n } };
    const task = { name: "TaskEvent", topics: { app: address(100 + Math.floor(i / 32)) }, fields };
    return { blockHeight: 60n, event: { topics: [], data: new Uint8Array(), task } };
  });
  let [out, most] = [0, 0];
  const call = async () => {
    most = Math.max(most, ++out);
    await sleep(300);
    out--;
    return {};
  };
  // Those that a record came to from Stellar.
  const apps = Array.from({ length: 100 }, (_, i) => toBase58(address(100 + i)));
  const stop = await start(t, { block: "50", tasks: [], requests: [], apps }, news, call).starting;
  await sleep(1500);
  await stop();
  // Each app has fewer the more there are, so that there is always a place for the next one.
  assert(most > 1500 && most < 2000, `${most} at once`);
});

test("a hundred greedy apps that got a record leave another one its turns", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  const timer = (app: ContractAddress, tag: number, every_ms: bigint) => ({
    blockHeight: 60n, event: { topics: [], data: new Uint8Array(), task: { name: "TaskEvent", topics: { app }, fields: { tag: BigInt(tag), task: { every_ms, left: 99n, due: 0n } } } },
  });
  const honest = address(99);
  const news = [...Array.from({ length: 10_000 }, (_, i) => timer(address(100 + (i % 100)), i, 50n)), timer(honest, 0, 1000n)];
  let [out, ran] = [0, 0];
  const call = async ({ invocation }: any) => {
    if (Buffer.from(invocation.calldata).includes(Buffer.from(honest))) return ran++, {};
    out++;
    // As long as one that never runs is waited for.
    await sleep(3000);
    throw new Error("The call was lost");
  };
  const apps = [honest, ...Array.from({ length: 100 }, (_, i) => address(100 + i))].map((app) => toBase58(app));
  const stop = await start(t, { block: "50", tasks: [], requests: [], apps }, news, call).starting;
  await until(() => out >= 1000);
  const before = ran;
  await sleep(5000);
  await stop();
  assert(ran >= before + 3, `${ran - before} in five seconds`);
});

test("an app whose timers log without end is slowed down, more so when little room is left, and no other app is", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  const [loud, other] = [address(98), address(99)];
  const news = [loud, other].flatMap((app) => Array.from({ length: app === loud ? 5 : 30 }, (_, tag) => ({
    blockHeight: 60n, event: { topics: [], data: new Uint8Array(), task: { name: "TaskEvent", topics: { app }, fields: { tag: BigInt(tag), task: { every_ms: 50n, left: 9999n, due: 0n } } } },
  })));
  const event = { address: address(98), topics: [new Uint8Array(32)], data: new Uint8Array(1024) };
  for (const [isLow, most] of [[false, 14], [true, 5]] as const) {
    const ran = { loud: 0, other: 0 };
    const call = async ({ invocation }: any) => {
      const isLoud = Buffer.from(invocation.calldata).includes(Buffer.from(loud));
      ran[isLoud ? "loud" : "other"]++;
      return { receipt: { events: isLoud ? Array(1000).fill(event) : [] } };
    };
    const apps = [loud, other].map((app) => toBase58(app));
    const stop = await start(t, { block: "50", tasks: [], requests: [], apps }, news, call, 5, async () => {}, undefined, undefined, undefined, undefined, () => isLow).starting;
    await until(() => ran.other >= 200);
    await stop();
    // Those that were out together when it was found out.
    assert(ran.loud <= most, `${ran.loud} megabytes`);
  }
});

test("any number of apps whose timers log without end slow down no other app", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  const event = { address: address(98), topics: [new Uint8Array(32)], data: new Uint8Array(1024) };
  const honest = address(99);
  const timer = (app: ContractAddress, tag: number, every_ms: bigint) => ({
    blockHeight: 60n, event: { topics: [], data: new Uint8Array(), task: { name: "TaskEvent", topics: { app }, fields: { tag: BigInt(tag), task: { every_ms, left: 9999n, due: 0n } } } },
  });
  // With a record from Stellar all of them, or none.
  for (const isKnown of [true, false]) for (const [isLow, loud] of [[false, 13], [true, 13], [true, 1]] as const) {
    const louds = Array.from({ length: loud }, (_, n) => address(100 + n));
    let ran = 0;
    const call = async ({ invocation }: any) => {
      if (Buffer.from(invocation.calldata).includes(Buffer.from(honest))) return ran++, {};
      await sleep(20);
      return { receipt: { events: Array(1000).fill(event) } };
    };
    const news = [...louds.flatMap((app) => Array.from({ length: 32 }, (_, tag) => timer(app, tag, 50n))), timer(honest, 0, 100n)];
    const apps = isKnown ? [...louds, honest].map((app) => toBase58(app)) : [];
    const stop = await start(t, { block: "50", tasks: [], requests: [], apps }, news, call, 5, async () => {}, undefined, undefined, undefined, undefined, () => isLow).starting;
    await until(() => ran > 0);
    const before = ran;
    await sleep(3000);
    const now = ran - before;
    await stop();
    assert(now >= 15, `${now} of 30, with ${loud} others`);
  }
});

test("what an app's calls leave in the session's own contracts counts for the app, and for all apps together", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  // As one that sets a thousand timers with each of its own, each of which takes 105 bytes of the engine's memory.
  const events = Array(1000).fill({ address: address(1), topics: [new Uint8Array(32), new Uint8Array(32)], data: new Uint8Array(17) });
  const news = Array.from({ length: 12 * 20 }, (_, i) => ({
    blockHeight: 60n, event: { topics: [], data: new Uint8Array(), task: { name: "TaskEvent", topics: { app: address(100 + (i % 12)) }, fields: { tag: BigInt(i), task: { every_ms: 50n, left: 9999n, due: 0n } } } },
  }));
  let ran = 0;
  const call = async () => {
    ran++;
    await sleep(20);
    return { receipt: { events } };
  };
  const stop = await start(t, { block: "50", tasks: [], requests: [] }, news, call).starting;
  await until(() => ran >= 200);
  await sleep(4000);
  await stop();
  // Each timer ran twice at most before it showed what its app's calls leave.
  assert(ran <= 480, `${ran} times a thousand entries`);
});

test("a game with a timer of 50 ms keeps its beat for good, with all that it logs", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  const events = [
    { address: address(1), topics: [new Uint8Array(32), new Uint8Array(32)], data: new Uint8Array(17) },
    // A full round of Outgrow says no more than this with each step.
    ...Array(3).fill({ address: address(99), topics: [new Uint8Array(32)], data: new Uint8Array(910) }),
  ];
  const news = [{ blockHeight: 60n, event: { topics: [], data: new Uint8Array(), task: { name: "TaskEvent", topics: { app: address(99) }, fields: { tag: 1n, task: { every_ms: 50n, left: 9999n, due: 0n } } } } }];
  let ran = 0, isLow = true;
  const call = async () => (ran++, { receipt: { events } });
  const stop = await start(t, { block: "50", tasks: [], requests: [], apps: [toBase58(address(99))] }, news, call, 5, async () => {}, undefined, undefined, undefined, undefined, () => isLow).starting;
  // What it may have at once is used up sooner that way.
  await sleep(8000);
  isLow = false;
  await sleep(500);
  const before = ran;
  await sleep(4000);
  const now = ran - before;
  await stop();
  assert(now >= 55, `${now} of 80`);
});

test("a timer whose call was lost or came too early is tried again at once, however long it is", async (t) => {
  t.after(() => mock.restoreAll());
  const [now, uptime] = [Date.now.bind(Date), performance.now.bind(performance)];
  let passed = 0;
  mock.method(Date, "now", () => now() + passed);
  mock.method(performance, "now", () => uptime() + passed);
  /** In steps, so that each is noticed. */
  const pass = async (ms: number) => {
    for (let i = 0; i < 100; i++) {
      passed += ms / 100;
      await sleep(5);
    }
  };
  const HOUR = 3_600_000;
  for (const [every, left] of [[720 * HOUR, 1], [HOUR, 99]] as const) for (const fault of ["lost", "refused"]) {
    let task: object | null = { every_ms: BigInt(every), left: BigInt(left), due: BigInt(Date.now() + every) * 1_000_000n };
    let calls = 0;
    views(() => ({ task, at: 60n }));
    const call = async () => {
      if (calls++) {
        task = left === 1 ? null : { every_ms: BigInt(every), left: BigInt(left - 1), due: BigInt(Date.now() + every) * 1_000_000n };
        return {};
      }
      throw fault === "lost" ? new Error("The call was lost") : new ThruputError("transactionFailed", "No", { transaction: { outcome: "failed", hash: new Uint8Array(32) } as any });
    };
    const stop = await start(t, { block: "50", tasks: [{ app, tag: "1" }], requests: [] }, [], call).starting;
    await pass(every * 0.98);
    assert.equal(calls, 0);
    await pass(every * 0.03);
    await sleep(2000);
    assert.equal(calls, 2, `${fault}, every ${every / HOUR} hours`);
    await pass(every * 0.9);
    assert.equal(calls, 2);
    if (left > 1) {
      await pass(every * 0.15);
      await sleep(500);
      assert.equal(calls, 3);
    }
    await stop();
  }
});

test("a call that failed while the clock ran ahead is tried again as soon as ever once that is set right", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(random_engine.v0_1.RandomRequestEvent, "decode", (e: any) => e.request);
  const now = Date.now.bind(Date);
  let ahead = 3_600_000, ran = 0;
  mock.method(Date, "now", () => now() + ahead);
  const news = [{ blockHeight: 60n, event: { topics: [], data: new Uint8Array(), request: { name: "RandomRequestEvent", topics: { app: address(99) }, fields: { tag: 2n, count: 1n, seed: new Uint8Array(32) } } } }];
  const call = async () => {
    ran++;
    ahead = 0;
    if (ran < 3) throw new Error("The call was lost");
    return {};
  };
  const stop = await start(t, { block: "50", tasks: [], requests: [] }, news, call).starting;
  await until(() => ran >= 3);
  await stop();
});

test("strangers' timers that never run leave places for everyone else's", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  const [mine, theirs] = [address(99), (n: number) => address(100 + n)];
  const timer = (app: ContractAddress, tag: number) => ({
    blockHeight: 60n, event: { topics: [], data: new Uint8Array(), task: { name: "TaskEvent", topics: { app }, fields: { tag: BigInt(tag), task: { every_ms: 50n, left: 5n, due: 0n } } } },
  });
  const news = [...Array.from({ length: 3200 }, (_, i) => timer(theirs(Math.floor(i / 32)), i % 32)), ...Array.from({ length: 32 }, (_, tag) => timer(mine, tag))];
  let [out, most, ran] = [0, 0, 0];
  const call = async ({ invocation }: any) => {
    if (Buffer.from(invocation.calldata).includes(Buffer.from(mine))) return ran++, {};
    most = Math.max(most, ++out);
    await sleep(1000);
    out--;
    throw new Error("The call was lost");
  };
  const stop = await start(t, { block: "50", tasks: [], requests: [], apps: [toBase58(mine)] }, news, call).starting;
  await until(() => ran >= 32);
  await stop();
  assert.equal(most, 400);
});

test("any number of apps without a record have only so many calls out, and one with a record runs", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  const mine = address(99);
  const other = (n: number) => {
    const app = new Uint8Array(32).fill(9) as ContractAddress;
    new DataView(app.buffer).setUint32(0, n);
    return app;
  };
  const timer = (app: ContractAddress) => ({
    blockHeight: 60n, event: { topics: [], data: new Uint8Array(), task: { name: "TaskEvent", topics: { app }, fields: { tag: 1n, task: { every_ms: 50n, left: 99n, due: 0n } } } },
  });
  const news = [...Array.from({ length: 2100 }, (_, n) => timer(other(n))), timer(mine)];
  let [out, most, ran] = [0, 0, 0];
  const call = async ({ invocation }: any) => {
    if (Buffer.from(invocation.calldata).includes(Buffer.from(mine))) return ran++, {};
    most = Math.max(most, ++out);
    await sleep(3000);
    out--;
    throw new Error("The call was lost");
  };
  const stop = await start(t, { block: "50", tasks: [], requests: [], apps: [toBase58(mine)] }, news, call).starting;
  await until(() => most >= 500);
  const before = ran;
  await until(() => ran > before + 5);
  await stop();
  assert.equal(most, 500);
});

test("calls for apps without a record are looked after less often, and those for one with a record as often as before", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  mock.method(random_engine.v0_1.RandomRequestEvent, "decode", (e: any) => e.request);
  const event = (more: object) => ({ blockHeight: 60n, event: { topics: [], data: new Uint8Array(), ...more } });
  const news = [7, 8].flatMap((n) => [
    event({ task: { name: "TaskEvent", topics: { app: address(n) }, fields: { tag: 1n, task: { every_ms: 60_000n, left: 5n, due: 0n } } } }),
    event({ request: { name: "RandomRequestEvent", topics: { app: address(n) }, fields: { tag: 2n, count: 1n, seed: new Uint8Array(32) } } }),
  ]);
  const every: Record<number, number[]> = { 7: [], 8: [] };
  const call = async ({ invocation }: any, wait?: any) => {
    const of = [7, 8].find((n) => Buffer.from(invocation.calldata).includes(Buffer.from(address(n))))!;
    every[of]!.push(wait.pollingIntervalMs);
    return {};
  };
  const stop = await start(t, { block: "50", tasks: [], requests: [], apps: [app] }, news, call).starting;
  await until(() => every[7]!.length >= 2 && every[8]!.length >= 2);
  await stop();
  assert.deepEqual([7, 8].map((n) => [...new Set(every[n])]), [[5], [25]]);
});

test("hundreds of apps with a backlog leave one that never had a record its turns", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  const app = (n: number) => {
    const one = new Uint8Array(32).fill(9) as ContractAddress;
    new DataView(one.buffer).setUint32(0, n);
    return one;
  };
  const honest = app(1_000_000);
  const timer = (app: ContractAddress, tag: number, every_ms: bigint) => ({
    blockHeight: 60n, event: { topics: [], data: new Uint8Array(), task: { name: "TaskEvent", topics: { app }, fields: { tag: BigInt(tag), task: { every_ms, left: 99n, due: 0n } } } },
  });
  const news = [...Array.from({ length: 19_500 }, (_, i) => timer(app(i % 500), i, 50n)), timer(honest, 0, 1000n)];
  let [out, most, ran] = [0, 0, 0];
  const call = async ({ invocation }: any) => {
    if (Buffer.from(invocation.calldata).includes(Buffer.from(honest))) return ran++, {};
    most = Math.max(most, ++out);
    await sleep(2000);
    out--;
    return {};
  };
  const stop = await start(t, { block: "50", tasks: [], requests: [] }, news, call).starting;
  await until(() => most >= 500);
  await sleep(15_000);
  await stop();
  assert.equal(most, 500);
  assert(ran >= 4, `${ran} in fifteen seconds`);
});

test("a few greedy apps leave one that never had a record its turns", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  const honest = address(99);
  const timer = (app: ContractAddress, tag: number, every_ms: bigint) => ({
    blockHeight: 60n, event: { topics: [], data: new Uint8Array(), task: { name: "TaskEvent", topics: { app }, fields: { tag: BigInt(tag), task: { every_ms, left: 99n, due: 0n } } } },
  });
  const news = [...Array.from({ length: 16_000 }, (_, i) => timer(address(100 + (i % 16)), i, 50n)), timer(honest, 0, 1000n)];
  let [out, most, ran] = [0, 0, 0];
  const call = async ({ invocation }: any) => {
    if (Buffer.from(invocation.calldata).includes(Buffer.from(honest))) return ran++, {};
    most = Math.max(most, ++out);
    await sleep(3000);
    out--;
    throw new Error("The call was lost");
  };
  const stop = await start(t, { block: "50", tasks: [], requests: [] }, news, call).starting;
  await until(() => most >= 400);
  const before = ran;
  await sleep(10_000);
  const turns = ran - before;
  await stop();
  assert.equal(most, 400);
  assert(turns >= 8, `${turns} in ten seconds`);
});

test("a burst of random requests holds up neither timers nor another app's request", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task);
  mock.method(random_engine.v0_1.RandomRequestEvent, "decode", (e: any) => e.request);
  let ticks = 0;
  const { invocation } = FlybyTasks.v0_1.run;
  mock.method(FlybyTasks.v0_1.run, "invocation", (...all: Parameters<typeof invocation>) => (ticks++, invocation(...all)));
  const ask = (n: number, tag: number) => ({
    request: { name: "RandomRequestEvent", topics: { app: address(n) }, fields: { tag: BigInt(tag), count: 1n, seed: new Uint8Array(32) } },
  });
  const timer = { name: "TaskEvent", topics: { app: address(8) }, fields: { tag: 0n, task: { every_ms: 50n, left: 99n, due: 0n } } };
  const news = [...Array.from({ length: 100 * 40 }, (_, i) => ask(100 + (i % 100), i)), ask(9, 0), { task: timer }];
  // One proof after another, as the thread makes them.
  let last = Promise.resolve();
  const proving = () => (last = last.then(() => sleep(5)));
  const { starting, proved } = start(
    t,
    { block: "50", tasks: [], requests: [] },
    news.map((n) => ({ blockHeight: 60n, event: { topics: [], data: new Uint8Array(), ...n } })),
    undefined,
    undefined,
    proving,
  );
  const stop = await starting;
  await until(() => proved.length > 150);
  await stop();
  assert(ticks > 5, `${ticks} ticks`);
  const turn = (proved as { app: ContractAddress }[]).findIndex((one) => toBase58(one.app) === toBase58(address(9)));
  assert(turn >= 0 && turn <= 101, `proved at ${turn}`);
});

/** Counts what is taken out of any Map or Set by going through it, until the test ends. */
function countSteps(t: TestContext) {
  const count = { steps: 0 };
  for (const some of [new Map().keys(), new Set().keys()]) {
    const proto = Object.getPrototypeOf(some);
    const { next } = proto;
    proto.next = function () {
      count.steps++;
      return next.call(this);
    };
    t.after(() => { proto.next = next; });
  }
  return count;
}

test("timers of any number of apps are held to a total, and one more takes no look through all the others", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: { every_ms: 60_000n, left: 5n, due: 1n << 61n }, at: 60n }));
  const count = countSteps(t);
  // They are taken in one go, so nothing else is counted between the first and the last.
  const [seen, steps] = [new Set<unknown>(), { first: 0, last: 0 }];
  t.mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => {
    if (!seen.size) steps.first = count.steps;
    seen.add(e);
    steps.last = count.steps;
    return e.task;
  });
  const event = (n: number, tag: number) => {
    const app = new Uint8Array(32).fill(9) as ContractAddress;
    new DataView(app.buffer).setUint32(0, n);
    const task = { name: "TaskEvent", topics: { app }, fields: { tag: BigInt(tag), task: { every_ms: 60_000n, left: 5n, due: 1n << 61n } } };
    return { blockHeight: 60n, event: { topics: [], data: new Uint8Array(), task } };
  };
  const news = Array.from({ length: 30_000 }, (_, i) => event(i % 100, Math.floor(i / 100)));
  const { saves, starting } = start(t, { block: "50", tasks: [], requests: [] }, news);
  const stop = await starting;
  await until(() => seen.size === news.length);
  await stop();
  assert.equal(saves.at(-1)!.tasks.length, 20_000);
  // A look through all of them for each would be 400 million.
  const each = (steps.last - steps.first) / news.length;
  assert(each < 10, `${each} steps for each timer`);
});

test("callers without a record from Stellar take no place from an app that has one", async (t) => {
  t.after(() => mock.restoreAll());
  const task = { every_ms: 60_000n, left: 5n, due: 1n << 61n };
  views(() => ({ task, at: 60n }));
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task ?? null);
  mock.method(port_engine.v0_1.ReceiveEvent, "decode", (e: any) => e.received ?? null);
  const one = (n: number) => {
    const app = new Uint8Array(32).fill(9) as ContractAddress;
    new DataView(app.buffer).setUint32(0, n);
    return app;
  };
  const timers = (n: number, many: number) => Array.from({ length: many }, (_, tag) => ({ task: { name: "TaskEvent", topics: { app: one(n) }, fields: { tag: BigInt(tag), task } } }));
  const joins = (n: number) => ({ received: { fields: { engine_app: one(n) } } });
  const strangers = (from: number) => Array.from({ length: 21_000 }, (_, i) => timers(from + i, 1)).flat();
  // One app was there first, and one comes when every place is taken.
  const news = [joins(1), ...timers(1, 900), ...strangers(100_000), joins(2), ...timers(2, 900), ...strangers(200_000)];
  const { saves, starting } = start(t, { block: "50", tasks: [], requests: [] }, news.map((e) => ({ blockHeight: 60n, event: { topics: [], data: new Uint8Array(), ...e } })));
  const stop = await starting;
  await sleep(1500);
  await stop();
  const { tasks, apps } = saves.at(-1)!;
  const has = (n: number) => tasks.filter((j) => j.app === toBase58(one(n))).length;
  assert.deepEqual([has(1), has(2), tasks.length], [900, 900, 20_000]);
  assert.deepEqual(apps, [1, 2].map((n) => toBase58(one(n))));
});

test("a flood of events does not hold up the timers and requests of an app with a record", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: null, at: 0n }));
  const [mine, theirs] = [address(7), address(8)];
  mock.method(flyby_engine.v0_1.TaskEvent, "decode", (e: any) => e.task ?? null);
  mock.method(random_engine.v0_1.RandomRequestEvent, "decode", (e: any) => e.request ?? null);
  mock.method(random_engine.v0_1.RandomEvent, "decode", (e: any) => e.answer ?? null);
  // Each filter says whose events it wants.
  mock.method(flyby_engine.v0_1.TaskEvent, "filter", (f: any) => f);
  mock.method(random_engine.v0_1.RandomRequestEvent, "filter", (f: any) => f);
  for (const kind of ["RandomEvent", "RandomSealEvent", "RandomLedgerEvent", "RandomTakenEvent"] as const) mock.method(random_engine.v0_1[kind], "filter", (f: any) => f);
  const of = (block: number, what: object) => ({ blockHeight: BigInt(block), event: { topics: [], data: new Uint8Array(), ...what } });
  const request = (count: bigint) => ({ request: { name: "RandomRequestEvent", topics: { app: mine }, fields: { tag: 1n, count, seed: new Uint8Array(32) } } });
  const answer = { answer: { name: "RandomEvent", topics: { app: mine }, fields: { tag: 1n } } };
  // A stranger fills every block with more than one read takes, and ours asks in a far one.
  const [start0, tip] = [51, 100_000];
  const ours = [of(90_000, request(1n)), of(90_001, answer), of(90_002, request(2n))];
  const junk = Array.from({ length: 6000 }, (_, tag) => ({ task: { name: "TaskEvent", topics: { app: theirs }, fields: { tag: BigInt(tag), task: null } } }));
  let pages = 0;
  const client = {
    getEvents: async ({ start, cursor, filters }: any) => {
      const page = (events: object[], nextCursor: string | null = null) => ({ events, latestIndexedBlockHeight: BigInt(tip), nextCursor });
      const from = Number(start?.anchor.blockHeight ?? 0);
      if (filters[0].topics) return page(filters[0].topics.app[0] === 7 ? ours.filter((e) => e.blockHeight >= from) : []);
      // Of the port, which nobody floods.
      if (filters[0].addresses?.[0]?.[0] !== 1) return page([]);
      pages++;
      const block = cursor ? Number(cursor) : Math.max(from, start0);
      return block > tip ? page([]) : page(junk.map((e) => of(block, e)), String(block + 1));
    },
  } as unknown as Client;
  const { saves, starting, proved } = start(t, { block: "50", tasks: [], requests: [], apps: [app] }, [], async () => sleep(10_000), 5, undefined, client);
  const stop = await starting;
  await until(() => proved.length > 0);
  assert.equal((proved.at(-1) as any).count, 2n);
  await stop();
  assert.ok(pages > 2);
  // The flood's own place is what a restart reads on from.
  assert.ok(Number(saves.at(-1)!.block) < 90_000);
});

/** An engine that answers each call with the next of these, on a clock that leaps past every wait. */
function answers(...list: ("lost" | "refused" | "done")[]) {
  let [clock, uptime] = [Date.now(), performance.now()];
  mock.method(Date, "now", () => (clock += 700_000));
  mock.method(performance, "now", () => (uptime += 700_000));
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

test("timers and random values wait while the session is full, and none is lost", async (t) => {
  t.after(() => mock.restoreAll());
  views(() => ({ task: { every_ms: 60_000n, left: 99n, due: 0n }, at: 60n }));
  let full = true;
  let calls = 0;
  const owed = { block: "50", tasks: [{ app, tag: "1" }], requests: [{ app, tag: "9", count: "1", seed: "00".repeat(32) }] };
  const { starting } = start(t, owed, [], async () => { calls++; return {}; }, 5, async () => {}, undefined, () => full);
  const stop = await starting;
  await sleep(200);
  assert.equal(calls, 0);
  full = false;
  await until(() => calls >= 2);
  await stop();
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

test("a random request is the same one after a restart", async (t) => {
  t.after(() => mock.restoreAll());
  const seed = Uint8Array.from({ length: 32 }, (_, i) => i);
  mock.method(random_engine.v0_1.RandomRequestEvent, "decode", (e: any) => e.request);
  const request = { name: "RandomRequestEvent", topics: { app: address(7) }, fields: { tag: 9n, count: 3n, seed } };
  const event = { blockHeight: 60n, event: { topics: [], data: new Uint8Array(), request } };
  const lost = async () => { throw new Error("The call was lost"); };
  const first = start(t, { block: "50", tasks: [], requests: [] }, [event], lost);
  await until(() => first.saves.at(-1)?.requests.length === 1);
  await (await first.starting)();
  const second = start(t, JSON.parse(JSON.stringify(first.saves.at(-1))));
  await until(() => second.proved.length > 0);
  const { app, tag, count, seed: kept } = second.proved[0] as any;
  assert.deepEqual([toBase58(app), tag, count, toBase58(kept)], [toBase58(address(7)), 9n, 3n, toBase58(seed as any)]);
});

/** The random contract's word on requests that a ledger opens, by tag: when their answer was out, or that it isn't yet. */
function seals(answers: Record<string, number | null>) {
  mock.method(FlybyRandom.v0_1.sealed, "view", async ({ args: { tag } }: any) => {
    const at = answers[tag];
    return { value: at === undefined ? null : { answer: at === null ? null : { at: BigInt(at) } } };
  });
  mock.method(FlybyRandom.v0_1.bring, "invocation", (_to: unknown, _gas: unknown, args: object) => args);
}
const none = { block: "50", tasks: [], requests: [] };

test("the first ledger after the answer is brought, also one that closed while nobody was here", async (t) => {
  t.after(() => mock.restoreAll());
  const answered = Date.now() - 60_000;
  seals({ 1: answered, 2: null });
  // One is too early by a moment, and the first after it is of a validator that the session doesn't know.
  const all = [ledger(1, answered - 4000), ledger(2, answered + 1000), ledger(3, answered + 1500, 7), ledger(4, answered + 6000), ledger(5, answered + 11_000)];
  const calls: any[] = [];
  const { starting, saves } = start(t, { ...none, ledgers: ["1", "2", "3"].map((tag) => ({ app, tag })) }, [], async ({ invocation }: any) => (calls.push(invocation), {}), 5, undefined, undefined, undefined, all);
  await starting;
  await until(() => calls.length === 1);
  assert.deepEqual([calls[0].tag, calls[0].ledger.closed_ms, "sequence" in calls[0].ledger], [1n, BigInt(answered + 6000), false]);
  // One still waits for its answer, and one is over.
  await until(() => saves.at(-1)?.ledgers?.length === 1);
  assert.deepEqual(saves.at(-1)!.ledgers, [{ app, tag: "2" }]);
  assert.equal(calls.length, 1);
});

test("a request that no ledger can complete is let go without a call", async (t) => {
  t.after(() => mock.restoreAll());
  const answered = Date.now() - 60_000;
  seals({ 1: answered });
  // The one that counts is of a validator that the session doesn't know, and the next is a moment too late.
  const all = [ledger(1, answered - 4000), ledger(2, answered + 1001, 7), ledger(3, answered + 6001)];
  const calls: unknown[] = [];
  const { starting, saves } = start(t, { ...none, ledgers: [{ app, tag: "1" }] }, [], async ({ invocation }: any) => (calls.push(invocation), {}), 5, undefined, undefined, undefined, all);
  await starting;
  await until(() => saves.at(-1)?.ledgers?.length === 0);
  assert.deepEqual(calls, []);
});

test("a request that waits for a ledger is known from its events until it is open or taken back", async (t) => {
  t.after(() => mock.restoreAll());
  const answered = Date.now() - 5000;
  seals({ 1: answered, 2: answered, 3: answered });
  const names = ["RandomRequestEvent", "RandomSealEvent", "RandomEvent", "RandomTakenEvent", "RandomLedgerEvent"] as const;
  for (const name of names) mock.method(random_engine.v0_1[name], "decode", (e: any) => (e.random.name === name ? e.random : null));
  const said = (name: typeof names[number], tag: bigint, more = {}) => ({ blockHeight: 60n, event: { topics: [], data: new Uint8Array(), random: { name, topics: { app: address(7) }, fields: { tag, count: 1n, seed: address(0), ...more } } } });
  const ask = (tag: bigint, hashes: Uint8Array[] = []) => [said("RandomRequestEvent", tag), said("RandomSealEvent", tag, { hashes }), said("RandomEvent", tag)];
  const calls: any[] = [];
  const events = [...ask(1n), ...ask(2n), said("RandomTakenEvent", 2n), ...ask(3n), said("RandomLedgerEvent", 3n), ...ask(4n, [address(4)])];
  const { starting, saves } = start(t, none, events, async ({ invocation }: any) => (calls.push(invocation), {}), 5, undefined, undefined, undefined, [ledger(1, answered - 1000), ledger(2, answered + 4000)]);
  await starting;
  await until(() => calls.length > 0 && saves.at(-1)?.ledgers?.length === 0);
  await sleep(100);
  assert.deepEqual(calls.map(({ tag }) => tag), [1n]);
  assert.deepEqual(saves.at(-1)!.requests, []);
});

test("a ledger that Stellar doesn't give yet is waited for, and a call that is lost is sent again", async (t) => {
  t.after(() => mock.restoreAll());
  const answered = Date.now();
  seals({ 1: answered });
  const all = [ledger(1, answered - 3000)];
  let calls = 0;
  const { starting } = start(t, { ...none, ledgers: [{ app, tag: "1" }] }, [], async () => { if (++calls < 3) throw new Error("The call was lost"); return {}; }, 5, undefined, undefined, undefined, all);
  await starting;
  await sleep(400);
  assert.equal(calls, 0);
  all.push(ledger(2, answered + 2000));
  await until(() => calls === 3);
});

test("once its ledger is there a request is completed at once, also when this computer's clock is set back meanwhile", async (t) => {
  t.after(() => mock.restoreAll());
  const { now } = Date;
  const answered = now() - 60_000;
  seals({ 1: answered });
  let calls = 0;
  const call = async () => {
    if (++calls > 1) return {};
    mock.method(Date, "now", () => now() - 3_600_000);
    throw new Error("The call was lost");
  };
  const at = performance.now();
  const { starting } = start(t, { ...none, ledgers: [{ app, tag: "1" }] }, [], call, 5, undefined, undefined, undefined, [ledger(1, answered - 3000), ledger(2, answered + 6000)]);
  await starting;
  await until(() => calls === 2);
  assert(performance.now() - at < 3000);
});

test("a secret that a player put on Stellar is taken in, also if its app refuses, and is found again after a restart", { timeout: 60_000 }, async (t) => {
  t.after(() => mock.restoreAll());
  const answered = Date.now() - 60_000;
  const secrets = [1, 2, 3, 4].map(address), hashes = secrets.map((secret) => new Uint8Array(createHash("sha256").update(secret).digest()));
  // The first's app takes no number, the second waits for somebody else's secret too, and the third isn't on Stellar.
  const requests: Record<string, { hashes: Uint8Array[]; secrets: (Uint8Array | null)[] } | undefined> = {
    1: { hashes: [hashes[0]!], secrets: [null] }, 2: { hashes: [hashes[3]!, hashes[1]!], secrets: [null, null] }, 3: { hashes: [hashes[2]!], secrets: [null] },
  };
  mock.method(FlybyRandom.v0_1.sealed, "view", async ({ args: { tag } }: any) => ({ value: requests[tag] ? { ...requests[tag], answer: { at: BigInt(answered) } } : null }));
  const calls: string[] = [], since: number[] = [];
  for (const name of ["open", "put"] as const) {
    mock.method(FlybyRandom.v0_1[name], "invocation", (_to: unknown, _gas: unknown, { tag, place, secret }: any) => () => {
      calls.push(`${name} ${tag} ${place} ${secret[0]}`);
      if (name === "open" && tag === 1n) throw new ThruputError("transactionFailed", "No", { transaction: { outcome: "failed", hash: new Uint8Array(32) } as any });
      requests[tag]!.secrets[Number(place)] = secret;
    });
  }
  const memos = {
    read: async (from: number) => void since.push(from),
    find: (hash: Uint8Array) => { const i = [0, 1].find((i) => Buffer.from(hash).equals(hashes[i]!)); return i === undefined ? undefined : { secret: secrets[i]!, at: [answered + 1000] }; },
  };
  const owed = { ...none, seals: ["1", "2", "3", "4"].map((tag) => ({ app, tag })) };
  const { starting, saves } = start(t, owed, [], async ({ invocation }: any) => (invocation(), {}), 5, undefined, undefined, undefined, undefined, memos);
  await starting;
  // Before it opens its door, as somebody may say at once that they are missing.
  assert.deepEqual(calls.filter((call) => call.startsWith("put")).sort(), ["put 1 0 1", "put 2 1 2"]);
  await until(() => calls.length === 3);
  assert.equal(calls[2], "open 1 0 1");
  assert.equal(since[0], answered);
  requests[2] = undefined;
  await until(() => saves.at(-1)?.seals?.length === 1);
  assert.deepEqual(saves.at(-1)!.seals, [{ app, tag: "3" }]);
  assert.equal(calls.length, 3, "what is in is not sent again");
});

/** Random requests that wait for one secret each, all answered a minute ago, and what is called for them. */
function answered(hashOf: (tag: number) => Uint8Array, call: (name: "open" | "put", tag: bigint) => Promise<void> | void) {
  const at = BigInt(Date.now() - 60_000), taken = new Set<bigint>(), calls: string[] = [];
  mock.method(FlybyRandom.v0_1.sealed, "view", async ({ args: { tag } }: any) => ({ value: { hashes: [hashOf(Number(tag))], secrets: [taken.has(tag) ? address(1) : null], answer: { at } } }));
  for (const name of ["open", "put"] as const) mock.method(FlybyRandom.v0_1[name], "invocation", (_to: unknown, _gas: unknown, { app, tag }: any) => async () => {
    calls.push(`${name} ${app[0]} ${tag}`);
    await call(name, tag);
    if (name === "put") taken.add(tag);
  });
  mock.method(FlybyRandom.v0_1.fulfil, "invocation", (_to: unknown, _gas: unknown, { app, tag }: any) => async () => void calls.push(`fulfil ${app[0]} ${tag}`));
  return calls;
}
const runs = async ({ invocation }: any) => (await invocation(), {});

test("however many requests an app has waiting for secrets, none is forgotten, and past the limit it gets no more answers", { timeout: 180_000 }, async (t) => {
  t.after(() => mock.restoreAll());
  const secret = address(9), hash = new Uint8Array(createHash("sha256").update(secret).digest());
  // The oldest one's secret is on Stellar.
  const calls = answered((tag) => (tag === 0 ? hash : address(0)), () => {});
  const memos = { read: async () => {}, find: (one: Uint8Array) => (Buffer.from(one).equals(hash) ? { secret, at: [Date.now() - 50_000] } : undefined) };
  const other = toBase58(address(6)), seed = "00".repeat(32), last = 100_001;
  const seals = [...Array.from({ length: last + 1 }, (_, tag) => ({ app, tag: String(tag) })), { app: other, tag: "1" }];
  // One more of the same app, a quick one of it, and one of another app.
  const requests = [{ app, tag: String(last) }, { app, tag: "quick" }, { app: other, tag: "1" }].map((one) => ({ ...one, tag: one.tag === "quick" ? "900000" : one.tag, count: "1", seed }));
  const { starting } = start(t, { ...none, seals, requests }, [], runs, 5, undefined, undefined, undefined, undefined, memos);
  await starting;
  assert(calls.includes("put 7 0"));
  await until(() => calls.includes("fulfil 6 1") && calls.includes("fulfil 7 900000"));
  await sleep(200);
  assert(!calls.includes(`fulfil 7 ${last}`));
});

test("a number that was lost on its way while the clock ran ahead is sent again as soon as ever once that is set right", { timeout: 60_000 }, async (t) => {
  t.after(() => mock.restoreAll());
  const secret = address(9), now = Date.now.bind(Date);
  let ahead = 3_600_000;
  const calls = answered(() => new Uint8Array(createHash("sha256").update(secret).digest()), (name) => {
    if (name !== "open" || !ahead) return;
    setTimeout(() => (ahead = 0), 50);
    throw new Error("The call was lost");
  });
  mock.method(Date, "now", () => now() + ahead);
  const memos = { read: async () => {}, find: () => ({ secret, at: [now() - 50_000] }) };
  const { starting } = start(t, { ...none, seals: [{ app, tag: "1" }] }, [], runs, 5, undefined, undefined, undefined, undefined, memos);
  await starting;
  await until(() => calls.filter((call) => call === "open 7 1").length === 2);
});

test("an app that never lets its number in keeps neither its own secrets out nor those of others", { timeout: 60_000 }, async (t) => {
  t.after(() => mock.restoreAll());
  const secret = address(9), hash = new Uint8Array(createHash("sha256").update(secret).digest());
  let ends = () => {};
  t.after(() => ends());
  // As a call that expires, only longer.
  const calls = answered(() => hash, (name, tag) => (name === "open" && tag < 100n ? new Promise<void>((_, no) => { ends = () => no(new Error("It expired")); }) : undefined));
  const memos = { read: async () => {}, find: () => ({ secret, at: [Date.now() - 50_000] }) };
  const seals = [...Array.from({ length: 5 }, (_, tag) => ({ app, tag: String(tag) })), { app: toBase58(address(6)), tag: "100" }];
  const { starting, saves } = start(t, { ...none, seals }, [], runs, 5, undefined, undefined, undefined, undefined, memos);
  await starting;
  await until(() => calls.includes("open 6 100"));
  assert.deepEqual(calls.filter((call) => call.startsWith("put")).sort(), ["put 6 100", ...[0, 1, 2, 3, 4].map((tag) => `put 7 ${tag}`)]);
  assert.deepEqual(calls.filter((call) => call.startsWith("open 7")), ["open 7 0"]);
  // Its own wait for it, also over a restart, and nobody else's.
  await until(() => saves.at(-1)?.seals?.length === 5);
  assert(saves.at(-1)!.seals!.every((seal) => seal.app === app));
  const stopped = (await starting)();
  ends();
  await stopped;
  assert.equal(calls.filter((call) => call.startsWith("open 7")).length, 1);
});

test("a number whose last secret came from Stellar is offered to its app until that has it, also after a restart", { timeout: 90_000 }, async (t) => {
  t.after(() => mock.restoreAll());
  for (const name of ["RandomRequestEvent", "RandomSealEvent", "RandomOpenEvent"] as const) mock.method(random_engine.v0_1[name], "decode", (e: any) => (e.random.name === name ? e.random : null));
  const secret = address(9), hash = new Uint8Array(createHash("sha256").update(secret).digest());
  const memos = { read: async () => {}, find: () => ({ secret, at: [Date.now() - 50_000] }) };
  // The first two calls to the app are lost. So is the answer to the second one's `put`, which got in.
  let lost = 0;
  const calls = answered(() => hash, (name, tag) => {
    if (name === "open" && tag === 1n && lost++ < 2) throw new Error("It expired");
  });
  let isLost = false;
  const call = async (given: any) => {
    const nth = calls.length;
    await given.invocation();
    if (calls[nth] === "put 7 2" && !isLost) {
      isLost = true;
      throw new Error("It expired");
    }
    return {};
  };
  const waiting = ["1", "2"].map((tag) => ({ app, tag }));
  const first = start(t, { ...none, seals: waiting }, [], call, 5, undefined, undefined, undefined, undefined, memos);
  const stop = await first.starting;
  await until(() => calls.includes("open 7 1"));
  await stop();
  // Without news nothing is saved, and what was stays.
  const seals = first.saves.at(-1)?.seals ?? waiting;
  assert.deepEqual(seals, waiting);
  // What `put` said on the session is read again now, and doesn't mean that the app has it.
  const events = [1n, 2n].map((tag) => ({ blockHeight: 60n, event: { topics: [], data: new Uint8Array(), random: { name: "RandomOpenEvent", topics: { app: address(7) }, fields: { tag, value: address(1) } } } }));
  const second = start(t, { ...none, seals }, events, call, 5, undefined, undefined, undefined, undefined, memos);
  await second.starting;
  await until(() => second.saves.at(-1)?.seals?.length === 0);
  assert.deepEqual(calls.filter((one) => one.startsWith("open")).sort(), ["open 7 1", "open 7 1", "open 7 1", "open 7 2"]);
  assert.equal(calls.filter((one) => one.startsWith("put")).length, 2);
});

for (const isLost of [false, true]) test(`a request that others push out while its answer is on the way${isLost ? ", or after nobody heard what came of it," : ""} keeps its place among those that wait for secrets`, { timeout: 90_000 }, async (t) => {
  t.after(() => mock.restoreAll());
  let land = () => {};
  const landed = new Promise<void>((done) => (land = done));
  t.after(() => land());
  for (const name of ["RandomRequestEvent", "RandomSealEvent"] as const) mock.method(random_engine.v0_1[name], "decode", (e: any) => (e.random.name === name ? e.random : null));
  const calls = answered(() => address(0), () => {});
  const said = (blockHeight: bigint, name: string, of: Uint8Array, tag: bigint, more = {}) => ({ blockHeight, event: { topics: [], data: new Uint8Array(), random: { name, topics: { app: of }, fields: { tag, ...more } } } });
  const ask = (of: Uint8Array, tag: bigint) => [said(60n, "RandomRequestEvent", of, tag, { count: 1n, seed: address(0) }), said(60n, "RandomSealEvent", of, tag, { hashes: [address(1)] })];
  const other = (n: number) => { const of = new Uint8Array(32); new DataView(of.buffer).setUint32(1, n); return of; };
  // This app has the most, and its newest goes first.
  const events = [...ask(address(7), 1n), ...ask(address(7), 2n)];
  let tip = 60n;
  const client = {
    getEvents: async ({ start }: any) => ({ events: events.filter((e) => e.blockHeight >= start.anchor.blockHeight), latestIndexedBlockHeight: tip, nextCursor: null }),
  } as unknown as Client;
  let height = 61n, looks = 0;
  mock.method(FlybyRandom.v0_1.sealed, "view", async ({ args: { tag } }: any) => {
    if (tag === 2n) looks++;
    return { value: { answer: null, hashes: [address(1)], secrets: [null] }, stateBlockHeight: height };
  });
  const call = async ({ invocation }: any) => {
    await invocation();
    if (isLost && calls.at(-1) === "fulfil 7 2") throw new Error("Nobody heard of it");
    await landed;
    return {};
  };
  const { starting, saves } = start(t, none, [], call, 5, undefined, client);
  await starting;
  await until(() => calls.includes("fulfil 7 2"));
  await sleep(50);
  events.push(...Array.from({ length: 19_999 }, (_, n) => said(61n, "RandomRequestEvent", other(n), 1n, { count: 1n, seed: address(0) })));
  tip = 61n;
  await until(() => saves.at(-1)?.requests.length === 20_000);
  assert(!saves.at(-1)!.requests.some((one) => one.app === app && one.tag === "2"));
  const both = [{ app, tag: "1" }, { app, tag: "2" }];
  assert.deepEqual(saves.at(-1)!.seals, both);
  if (isLost) {
    // While the session stands still the call can still land, however long that takes.
    await until(() => looks === 3);
    await sleep(500);
    assert.deepEqual(saves.at(-1)!.seals, both);
    height += 10_000n;
    await until(() => saves.at(-1)!.seals!.length === 1);
  }
  land();
});

test("while the session is full a player's secret is taken in, and the app gets its number once there is room", { timeout: 60_000 }, async (t) => {
  t.after(() => mock.restoreAll());
  const secret = address(9), hash = new Uint8Array(createHash("sha256").update(secret).digest());
  const calls = answered(() => hash, () => {});
  let isFull = true;
  const memos = { read: async () => {}, find: () => ({ secret, at: [Date.now()] }) };
  const { starting } = start(t, { ...none, seals: [{ app, tag: "1" }] }, [], runs, 5, undefined, undefined, () => isFull, undefined, memos);
  await starting;
  await sleep(12_000);
  assert.deepEqual(calls, ["put 7 1"]);
  isFull = false;
  await until(() => calls.length > 1);
  assert.deepEqual(calls, ["put 7 1", "open 7 1"]);
});

test("an app that logs without end as it gets its numbers is slowed down, and no other app is", { timeout: 60_000 }, async (t) => {
  t.after(() => mock.restoreAll());
  const secret = address(9), hash = new Uint8Array(createHash("sha256").update(secret).digest());
  const calls = answered(() => hash, () => {});
  const event = { address: address(98), topics: [new Uint8Array(32)], data: new Uint8Array(1024) };
  const ran = { loud: 0, other: 0 };
  const call = async ({ invocation }: any) => {
    const called = invocation(), [name, by] = calls.at(-1)!.split(" ");
    await called;
    const isLoud = by === "98";
    if (name === "open") ran[isLoud ? "loud" : "other"]++;
    return { receipt: { events: name === "open" && isLoud ? Array(1000).fill(event) : [] } };
  };
  const seals = [98, 99].flatMap((n) => Array.from({ length: 30 }, (_, tag) => ({ app: toBase58(address(n)), tag: String(tag) })));
  const memos = { read: async () => {}, find: () => ({ secret, at: [Date.now()] }) };
  await start(t, { ...none, seals }, [], call, 5, undefined, undefined, undefined, undefined, memos).starting;
  await until(() => ran.other === 30);
  await sleep(1000);
  assert(ran.loud >= 5 && ran.loud <= 14, `${ran.loud} megabytes`);
});

test("Stellar is asked for secrets only once somebody who was there would have opened theirs", async (t) => {
  t.after(() => mock.restoreAll());
  let looks = 0;
  mock.method(FlybyRandom.v0_1.sealed, "view", async ({ args: { tag } }: any) => {
    looks++;
    if (tag === 3n) return { value: null };
    throw new Error("No answer");
  });
  for (const name of ["RandomRequestEvent", "RandomSealEvent", "RandomOpenEvent", "RandomTakenEvent"] as const) mock.method(random_engine.v0_1[name], "decode", (e: any) => (e.random.name === name ? e.random : null));
  const said = (name: string, tag: bigint, more = {}) => ({ blockHeight: 60n, event: { topics: [], data: new Uint8Array(), random: { name, topics: { app: address(7) }, fields: { tag, ...more } } } });
  const ask = (tag: bigint) => [said("RandomRequestEvent", tag, { count: 1n, seed: address(0) }), said("RandomSealEvent", tag, { hashes: [address(1), address(2)] })];
  const events = [...ask(1n), ...ask(2n), said("RandomOpenEvent", 2n, { value: null }), ...ask(3n), said("RandomOpenEvent", 3n, { value: address(1) }), ...ask(4n), said("RandomTakenEvent", 4n)];
  const { starting, saves } = start(t, none, events);
  await starting;
  // The third has its number, and only a look says whether its app does.
  await until(() => saves.at(-1)?.seals?.length === 3);
  assert.deepEqual(saves.at(-1)!.seals, ["1", "2", "3"].map((tag) => ({ app, tag })));
  await sleep(5500);
  assert.equal(looks, 0);
  await until(() => saves.at(-1)?.seals?.length === 2);
  assert.deepEqual(saves.at(-1)!.seals, ["1", "2"].map((tag) => ({ app, tag })));
  assert(looks > 0);
});

test("a request whose last secret comes in after it was looked at is looked at again", { timeout: 90_000 }, async (t) => {
  t.after(() => mock.restoreAll());
  const sealed = (secret: Uint8Array | null) => ({ value: { answer: { at: BigInt(Date.now()) }, hashes: [address(1)], secrets: [secret] } });
  const calls = answered(() => address(1), () => {});
  const GONE = { value: null };
  // The first is opened by its player, so its app has the number. The last secret of the second is put in by somebody else.
  const now: Record<string, object> = { 1: sealed(null), 2: sealed(null), 3: sealed(null) };
  const looks: string[] = [];
  let land = () => {};
  const landed = new Promise<void>((done) => (land = done));
  t.after(() => land());
  mock.method(FlybyRandom.v0_1.sealed, "view", async ({ args: { tag } }: any) => {
    const then = now[tag]!;
    looks.push(String(tag));
    // This answer is from before the opening, and gets here after it.
    if (tag === 3n && then !== GONE) await landed;
    return then;
  });
  mock.method(random_engine.v0_1.RandomOpenEvent, "decode", (e: any) => e.random);
  for (const name of ["RandomRequestEvent", "RandomSealEvent"] as const) mock.method(random_engine.v0_1[name], "decode", () => null);
  const events: object[] = [];
  let tip = 60n;
  const client = {
    getEvents: async ({ start }: any) => ({ events: events.filter((e: any) => e.blockHeight >= start.anchor.blockHeight), latestIndexedBlockHeight: tip, nextCursor: null }),
  } as unknown as Client;
  const { starting, saves } = start(t, { ...none, seals: ["1", "2", "3"].map((tag) => ({ app, tag })) }, [], async ({ invocation }: any) => (await invocation(), {}), 5, undefined, client);
  await until(() => looks.length === 3);
  Object.assign(now, { 1: GONE, 2: sealed(address(4)), 3: GONE });
  events.push(...[1n, 2n, 3n].map((tag) => ({ blockHeight: 61n, event: { topics: [], data: new Uint8Array(), random: { name: "RandomOpenEvent", topics: { app: address(7) }, fields: { tag, value: address(1) } } } })));
  tip = 61n;
  await sleep(500);
  land();
  await starting;
  await until(() => saves.at(-1)?.seals?.length === 0);
  assert.deepEqual(calls, ["open 7 2"]);
  assert.deepEqual(looks.sort(), ["1", "1", "2", "2", "3", "3"]);
});

test("a request that is asked again or answered during a look is not forgotten, and its secret on Stellar is taken in", { timeout: 60_000 }, async (t) => {
  t.after(() => mock.restoreAll());
  for (const name of ["RandomRequestEvent", "RandomSealEvent", "RandomEvent"] as const) mock.method(random_engine.v0_1[name], "decode", (e: any) => (e.random.name === name ? e.random : null));
  const calls = answered(() => address(1), () => {});
  let looks = 0, land = () => {};
  const landed = new Promise<void>((done) => (land = done));
  t.after(() => land());
  const both = new Set<bigint>();
  // The first had landed. The second is not answered yet, and is by the time that this gets here.
  const waits = (answer: object | null) => ({ value: { answer, hashes: [address(1)], secrets: [null] }, stateBlockHeight: 60n });
  mock.method(FlybyRandom.v0_1.sealed, "view", async ({ args: { tag } }: any) => {
    if (looks === 2) return waits({ at: BigInt(Date.now()) });
    both.add(tag);
    await sleep(100);
    // They are due a moment apart. A look at one alone fails, so that the next one is at both.
    if (both.size < 2) {
      both.clear();
      throw new Error("Only one is due");
    }
    looks++;
    await landed;
    return tag === 1n ? { value: null } : waits(null);
  });
  const said = (blockHeight: bigint, name: string, tag: bigint, more = {}) => ({ blockHeight, event: { topics: [], data: new Uint8Array(), random: { name, topics: { app: address(7) }, fields: { tag, ...more } } } });
  const ask = (block: bigint, tag: bigint) => [said(block, "RandomRequestEvent", tag, { count: 1n, seed: address(0) }), said(block, "RandomSealEvent", tag, { hashes: [address(1)] })];
  const events = [...ask(60n, 1n), ...ask(60n, 2n)];
  let tip = 60n;
  const client = {
    getEvents: async ({ start }: any) => ({ events: events.filter((e) => e.blockHeight >= start.anchor.blockHeight), latestIndexedBlockHeight: tip, nextCursor: null }),
  } as unknown as Client;
  const memos = { read: async () => {}, find: () => ({ secret: address(9), at: [Date.now()] }) };
  // No answer of ours goes out, as another one ends the wait here.
  const call = async ({ invocation }: any) => { if (typeof invocation !== "function" || events.length < 7) throw new Error("It expired"); await invocation(); return {}; };
  const { starting, saves } = start(t, none, [], call, 5, undefined, client, undefined, undefined, memos);
  await starting;
  await until(() => looks === 2);
  events.push(...ask(61n, 1n), said(61n, "RandomEvent", 2n));
  tip = 61n;
  await until(() => saves.at(-1)?.block === "61");
  land();
  await until(() => saves.at(-1)?.seals?.length === 0);
  assert.deepEqual(calls.filter((call) => !call.startsWith("fulfil")).sort(), ["open 7 1", "open 7 2", "put 7 1", "put 7 2"]);
});

test("a session whose random contract is not made for our key is not opened", async (t) => {
  t.after(() => mock.restoreAll());
  // As an older version left it.
  const owed = { block: "50", tasks: [], requests: [{ app, tag: "9", round: "3" } as any] };
  for (const theirs of [null, 6]) await assert.rejects(start(t, owed, [], undefined, theirs).starting, /random contract/);
  // One from before the sealed values has our key and knows no validators.
  const { starting } = start(t, owed);
  mock.method(FlybyRandom.v0_1.validators, "view", async () => { throw new Error("No such method"); });
  await assert.rejects(starting, /another version of this code opened it/);
  // And one from between the two may have some that wait for a secret, of which it says nothing.
  await assert.rejects(start(t, { ...owed, seals: undefined }).starting, /another version of this code opened it/);
});

test("anyone can check a random value, and a wrong one is caught", async (t) => {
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
  assert.equal(await checkRandom(asked, good, asked.fields.key), true);
  // A key made for this very request, to get the value it wanted.
  const late = randomProver(other);
  const swapped = { ...asked, fields: { ...asked.fields, key: await late.key } };
  assert.equal(await checkRandom(swapped, await answer(late, request), asked.fields.key), false);
  // With zeros for a key, zeros for a proof give the same value whatever the seed.
  const zero = new Uint8Array(32) as FixedBytes<32>;
  const sha = (name: string, ...parts: Uint8Array[]) => createHash("sha256").update(name).update(Buffer.concat(parts)).digest();
  const numbers = Buffer.alloc(16);
  numbers.writeBigUInt64BE(258n);
  numbers.writeBigUInt64BE(4n, 8);
  for (let n = 0; n < 256; n++) {
    const point = sha("flyby_random/ask", app, numbers, seed, Uint8Array.of(n));
    point[0]! &= 0xfe;
    point[31]! &= 0x7f;
    const challenge = new Uint8Array(sha("flyby_random/pro", zero, point, zero, zero, zero).subarray(0, 16)) as FixedBytes<16>;
    const value = new Uint8Array(sha("flyby_random/val", zero)) as FixedBytes<32>;
    const forged = { topics: { app }, fields: { tag: 258n, count: 4n, proof: { point: zero, challenge, response: zero }, value } };
    assert.equal(await checkRandom({ ...asked, fields: { ...asked.fields, key: zero } }, forged, zero), false);
  }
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
  ]) assert.equal(await checkRandom(asked, wrong, asked.fields.key), false);
  // As in a page that is served without HTTPS.
  mock.method(crypto.subtle, "digest", () => { throw new TypeError("Not here"); });
  t.after(() => mock.restoreAll());
  await assert.rejects(checkRandom(asked, good, asked.fields.key), /Not here/);
});
