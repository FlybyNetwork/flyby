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
import { type BridgeOptions, type Progress, startBridge } from "../src/bridge.ts";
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
  ]);
  const at = { ledger: 100, arrivals: 9n };
  const says = (result: unknown) => ({ result, simulation: { latestLedger: at.ledger } });
  const hub = {
    operator: async () => says({ unwrap: () => ({ arrivals: at.arrivals }) }),
    record: async ({ key }: any) => says(records.get(key[0])),
    arrival: async ({ number }: any) => says(kept.get(number)),
    taken_back: async ({ delegation }: any) => says([3n, 4n, 8n].includes(delegation)),
  };
  const look = (progress: Partial<Progress> = {}) =>
    whatCame({ hub: hub as never, operator: 1, client: {} as never, port: new Uint8Array(32) as never, progress: { offers: [], bundles: [], ...progress } });
  return { hub, at, records, held, look, takeIn: () => next++, next: () => next };
}
const names = (events: Missed[]) => events.map(({ name, data }) => `${name} ${"arrival" in data ? data.arrival : data.delegation}`);

test("what came while a session was off for long is read from the hub", async (t) => {
  const { look, records } = world(t);
  const { events, ledger } = await look();
  assert.equal(ledger, 100);
  assert.deepEqual(names(events), [
    "UndelegationRequested 2", "RolledBack 3", "RolledBack 4",
    "Deposited 6", "Delegated 7", "UndelegationRequested 7", "Gone 8", "Deposited 9",
  ]);
  assert.deepEqual(events.find((e) => e.name === "Deposited")!.data, { arrival: 6n, token: xlm, player, amount: 9n });
  assert.deepEqual(events.find((e) => e.name === "Delegated")!.data, { arrival: 7n, app, key: key(3), engine_app: game, state, data: more });
  // Its key was lent again since, first to this operator and then to one that counts the same numbers.
  for (const again of [{ delegation: 9n, operator: 1, state }, { delegation: 8n, operator: 2, state }]) {
    records.set(8, again);
    assert.deepEqual(names((await look()).events).filter((n) => n.endsWith(" 8")), ["Gone 8"]);
  }
});

test("a record that the session let go of was taken back only if the hub says so", async (t) => {
  const { hub, look } = world(t);
  const commit = (delegation: bigint) => ({ app, commits: [{ key: key(9), delegation, number: 2n, state: Buffer.alloc(8), release: true }], actions: [] });
  const offer = { arrival: 5n, engineApp: game, app, key: key(9), state, data: more };
  const of = async () => names((await look({ bundles: [commit(5n)], offers: [] })).events).filter((n) => n.endsWith(" 5"));
  assert.deepEqual(await of(), []);
  hub.taken_back = async () => ({ result: true, simulation: { latestLedger: 100 } });
  assert.deepEqual(await of(), ["RolledBack 5"]);
  assert(names((await look({ offers: [offer] })).events).includes("RolledBack 5"));
  // An older hub can't tell, and an action must not run for what may never have landed.
  hub.taken_back = old as never;
  assert.deepEqual(await of(), ["RolledBack 5"]);
});

test("with an older hub a session goes on only if nothing came", async (t) => {
  const { hub, at, look } = world(t);
  hub.arrival = old as never;
  await assert.rejects(look(), (e: Error) => e instanceof Unknown && /^4 deposits and records came .* from number 6 on/.test(e.message));
  at.arrivals = 5n;
  assert.deepEqual(names((await look()).events), ["UndelegationRequested 2", "RolledBack 3", "RolledBack 4"]);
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
    const payments = new Payments(join(dir, "payments.db"));
    const bridge = startBridge({
      stellar: { getEvents: async (query: object) => (asked.push(query), { events: [], cursor: "430000000000-1" }) },
      calls: { operator: 1, hub: { spec: { eventTopicFilter: () => [] }, options: { contractId: "hub" } } },
      client: { getEvents: async () => ({ events: [], latestIndexedBlockHeight: 1n, nextCursor: null }), getChainTip: async () => ({}) },
      wallet, port: new Uint8Array(32), tokens: [{ stellar: xlm, engine: new Uint8Array(32).fill(3) }], progress: saved, missed, payments,
      save: (p: Progress) => (saved = structuredClone(p)), report: () => {},
    } as unknown as BridgeOptions);
    for (const end = Date.now() + 5000; !until() && Date.now() < end; ) await sleep(10);
    await bridge.stop();
    payments.close();
  };
  await start(() => next() === 9n);
  assert.deepEqual(asked, [], "it reads on only once all was taken in");
  assert.equal(saved.cursor, "1-1");
  assert.equal(saved.missedFrom, 6n);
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
  assert.equal(saved.delegated, 8n);
  assert.equal(saved.missedFrom, undefined);
});
