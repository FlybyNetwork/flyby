// A session that was off for longer than Stellar's servers keep events, with a pretend hub and port. Needs nothing running.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { StrKey } from "@stellar/stellar-sdk";
import { toEngine } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { type Missed, Unknown, whatCame } from "../src/absence.ts";
import { type Progress, startBridge } from "../src/bridge.ts";
import { realClock } from "../src/clock.ts";
import { Payments } from "../src/payments.ts";

const app = StrKey.encodeContract(Buffer.alloc(32, 7));
const xlm = StrKey.encodeContract(Buffer.alloc(32, 8));
const key = (n: number) => new Uint8Array([n]);
const [player, game, state, more] = [2, 3, 4, 5].map((n) => new Uint8Array(32).fill(n)) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
const old = async () => { throw new Error("HostError: Error(WasmVm, MissingValue)"); };

/** The engine has taken in arrivals 1 to 5, of which 1 to 4 are records that it holds, and 6 to 9 came while it was off. */
function world(t: TestContext) {
  t.after(() => mock.restoreAll());
  let next = 6n;
  const held = new Set([1n, 2n, 3n, 4n]);
  mock.method(FlybyPort.v0_1.nextArrival, "view", async () => ({ value: next }));
  mock.method(FlybyPort.v0_1.delegation, "view", async ({ args: { delegation } }: any) =>
    ({ value: held.has(delegation) ? { engine_app: game, app: toEngine(app), key: key(Number(delegation)), commits: 1n } : null }));
  const records = new Map<number, object>([
    [1, { delegation: 1n, operator: 1, state }],
    [2, { delegation: 2n, operator: 1, state, rollback_from: 50 }],
    // 3 was taken back, and its key came again as 7. 4 has the number of another operator's.
    [3, { delegation: 7n, operator: 1, state, rollback_from: 60 }],
    [4, { delegation: 4n, operator: 2, state }],
  ]);
  const record = (n: number) => ({ tag: "Record", values: [app, key(n), game, createHash("sha256").update(state).digest(), more] });
  const kept = new Map<bigint, object>([
    [6n, { tag: "Deposit", values: [xlm, player, 9n] }],
    [7n, record(3)],
    // Came and was taken back, all in our absence.
    [8n, record(8)],
    [9n, { tag: "Deposit", values: [xlm, player, 1n] }],
    [5n, { tag: "Deposit", values: [xlm, player, 2n] }],
  ]);
  const at = { ledger: 100, arrivals: 9n };
  const says = (result: unknown) => ({ result, simulation: { latestLedger: at.ledger } });
  const hub = {
    operator: async () => says({ unwrap: () => ({ arrivals: at.arrivals }) }),
    record: async ({ key }: any) => says(records.get(key[0])),
    newest: async () => says({ number: at.arrivals }),
    // Two for an answer, though it was asked for more.
    arrivals: async ({ from }: any) => says([from.number, from.number - 1n].flatMap((number) =>
      (kept.has(number) ? { number, brought: kept.get(number), before: { number: number - 1n } } : []))),
  };
  const look = (progress: Partial<Progress> = {}, more: object = {}) =>
    whatCame({ hub: hub as never, operator: 1, client: {} as never, port: new Uint8Array(32) as never, progress: { offers: [], delegated: next - 1n, ...progress }, ...more });
  const takeIn = (isHeld = false) => {
    if (isHeld) held.add(next);
    return next++;
  };
  return { hub, at, records, kept, record, held, look, takeIn, next: () => next };
}
const names = (events: Missed[]) => events.map(({ name, data }) => `${name} ${"arrival" in data ? data.arrival : data.delegation}`);

test("what came while a session was off for long is read from the hub", async (t) => {
  const { look, records } = world(t);
  const { events, ledger } = await look();
  assert.equal(ledger, 100);
  assert.deepEqual(names(events), [
    "UndelegationRequested 2", "RolledBack 3", "RolledBack 4",
    "Deposited 5", "Deposited 6", "Delegated 7", "UndelegationRequested 7", "Gone 8", "Deposited 9",
  ]);
  assert.deepEqual(events.findLast((e) => e.name === "Deposited" && e.data.arrival === 6n)!.data, { arrival: 6n, token: xlm, player, amount: 9n });
  assert.deepEqual(events.find((e) => e.name === "Delegated")!.data, { arrival: 7n, app, key: key(3), engine_app: game, state, data: more });
  // Its key was lent again since, first to this operator and then to one that counts the same numbers.
  for (const again of [{ delegation: 9n, operator: 1, state }, { delegation: 8n, operator: 2, state }]) {
    records.set(8, again);
    assert.deepEqual(names((await look()).events).filter((n) => n.endsWith(" 8")), ["Gone 8"]);
  }
});

test("a long look back says now and then that it goes on", async (t) => {
  const { at, kept, look } = world(t);
  at.arrivals = 1000n;
  for (let n = 10n; n <= 1000n; n++) kept.set(n, { tag: "Deposit", values: [xlm, player, n] });
  const said: string[] = [];
  await look({}, { say: (text: string) => said.push(text) });
  assert.deepEqual(said, [200, 400].map((n) => `Still reading what came while this session was off: ${n} questions so far`));
});

test("a record that was still to be offered is taken back too", async (t) => {
  const { look } = world(t);
  const offer = { arrival: 5n, engineApp: game, app, key: key(9), state, data: more };
  assert(names((await look({ offers: [offer] })).events).includes("RolledBack 5"));
});

test("one that the engine counted is not forgotten, though the folder says nothing of it", async (t) => {
  const { look, takeIn } = world(t);
  // The power went after 6 to 8 were counted, and nothing of them was written down. 8 had reached its app.
  for (const isHeld of [false, false, true]) takeIn(isHeld);
  const { events } = await look({ delegated: 5n });
  assert.deepEqual(names(events), [
    "UndelegationRequested 2", "RolledBack 3", "RolledBack 4", "RolledBack 8",
    "Deposited 5", "Deposited 6", "Delegated 7", "UndelegationRequested 7", "Gone 8", "Deposited 9",
  ]);
});

test("many at once come out in order, and a question that fails is asked again by itself", async (t) => {
  const { hub, at, records, kept, record, held, look, takeIn, next } = world(t);
  while (next() <= 60n) {
    const n = Number(takeIn(true));
    records.set(n, { delegation: BigInt(n), operator: 1, state, rollback_from: n % 2 ? 50 : undefined });
  }
  for (let n = 61; n <= 120; n++) {
    kept.set(BigInt(n), n % 3 ? record(n) : { tag: "Deposit", values: [xlm, player, BigInt(n)] });
    if (n % 3) records.set(n, { delegation: BigInt(n), operator: 1, state });
  }
  for (let n = 6; n <= 60; n++) kept.set(BigInt(n), record(n));
  at.arrivals = 120n;
  let asked = 0;
  const ask = hub.record;
  hub.record = async (args: any) => {
    asked++;
    await sleep(Math.random() * 5);
    if (asked % 7 === 0) throw new Error("429");
    return ask(args);
  };
  const again = async <T>(ask: () => Promise<T>): Promise<T> => ask().catch(() => again(ask));
  const { events } = await look({ delegated: 60n }, { patiently: again });
  const of = (event: Missed) => ("arrival" in event.data ? event.data.arrival : event.data.delegation);
  const before = events.slice(0, events.findIndex((e) => e.name === "Delegated"));
  assert.deepEqual(before.map(of), [2n, 3n, 4n, ...Array.from({ length: 27 }, (_, i) => BigInt(7 + 2 * i))]);
  assert.deepEqual(events.slice(before.length).map(of), Array.from({ length: 61 }, (_, i) => BigInt(60 + i)));
  assert(asked < (held.size + 61) * 1.5, `${asked} questions`);
});

test("an older hub can't say what came, so the session needs a server that has it", async (t) => {
  const { hub, at, look } = world(t);
  hub.newest = old as never;
  await assert.rejects(look(), (e: Error) => e instanceof Unknown && /: 4 deposits and records, from number 6 on, nor what apps took back/.test(e.message));
  at.arrivals = 5n;
  await assert.rejects(look(), (e: Error) => e instanceof Unknown && /nobody can tell what did, nor what/.test(e.message));
});

test("a server that is behind the first one says nothing", async (t) => {
  const { hub, look } = world(t);
  hub.record = async () => ({ result: undefined, simulation: { latestLedger: 99 } });
  await assert.rejects(look(), /server is behind/);
});

test("each arrival is taken in once and in order, though it stops in the middle", async (t) => {
  const { look, takeIn, next } = world(t);
  const [credit, defer] = [FlybyPort.v0_1.credit, FlybyPort.v0_1.defer].map((call) => Buffer.from(call.entrypoint)) as [Buffer, Buffer];
  const credited: bigint[] = [];
  let fails = true;
  const wallet = {
    executeAndWait: async ({ invocation }: any) => {
      const called = Buffer.from(invocation.entrypoint);
      if (credit.equals(called)) {
        if (fails && next() === 9n) throw new Error("the engine is away");
        credited.push(next());
      } else if (!defer.equals(called)) return;
      takeIn();
    },
  };
  const dir = mkdtempSync(join(tmpdir(), "flyby-absence-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const asked: object[] = [];
  let saved: Progress = { ledger: 1, cursor: "1-1", block: 1n, bundles: [], offers: [], releases: [], takenBack: [], delegated: 5n };
  const start = async (until: () => boolean) => {
    const missed = await look(saved);
    const payments = new Payments(join(dir, "payments.db"), undefined, realClock);
    const bridge = startBridge({
      clock: realClock,
      stellar: { getEvents: async (query: object) => (asked.push(query), { events: [], cursor: "430000000000-1" }) } as never,
      calls: { operator: 1, hub: { spec: { eventTopicFilter: () => [] }, options: { contractId: "hub" } } } as never,
      client: { getEvents: async () => ({ events: [], latestIndexedBlockHeight: 1n, nextCursor: null }), getChainTip: async () => ({}), getBlockByHeight: async () => null } as never,
      wallet: wallet as never, port: new Uint8Array(32) as never, tokens: [{ stellar: xlm, engine: new Uint8Array(32).fill(3) as never }], progress: saved, missed, payments,
      save: (p: Progress) => (saved = structuredClone(p)), report: () => {},
    });
    for (const end = Date.now() + 5000; !until() && Date.now() < end; ) await sleep(10);
    await bridge.stop();
    payments.close();
  };
  await start(() => next() === 9n);
  assert.deepEqual(asked, [], "it reads on only once all was taken in");
  assert.equal(saved.cursor, "1-1");
  // It was killed before it wrote down the records of the meantime.
  saved = { ...saved, offers: [], delegated: 5n };
  assert(names((await look(saved)).events).includes("Delegated 7"));
  fails = false;
  await start(() => asked.length > 0);
  assert.deepEqual(credited, [6n, 9n]);
  assert.equal(next(), 10n);
  assert.equal((asked as unknown as { startLedger: number }[])[0]!.startLedger, 100);
  assert.equal(saved.cursor, "430000000000-1");
  assert.deepEqual(saved.takenBack, [3n, 4n]);
  assert.equal(saved.delegated, 9n);
});
