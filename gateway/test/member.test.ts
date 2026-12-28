import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { NETWORKS, openHub } from "@flyby/sdk";
import { heardUpTo } from "../src/bridge.ts";
import { Journal } from "../src/journal.ts";
import { blocksIn, whole, Arrivals, checkOrder, checkRests, runAgain, Seen } from "../src/member.ts";
import { bundleMessage, cashOutMessage } from "../src/stellar.ts";

const COUNT = 250;
const place = (n: number) => `${1n << 32n}-${n}`;

test("a member finds arrivals on every page, after a restart, and when its place is too old", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-arrivals-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { signal } = new AbortController();
  const asked: (string | number)[] = [];
  let forgotten = false;
  // All in one ledger; a full page's cursor is its last event.
  const stellar = {
    getHealth: async () => ({ oldestLedger: asked.length > 3 ? 5 : 1 }),
    getEvents: async ({ cursor, startLedger, limit }: { cursor?: string; startLedger?: number; limit: number }) => {
      asked.push(cursor ?? startLedger!);
      if (cursor && forgotten) {
        forgotten = false;
        throw { code: -32600, message: "startLedger must be within the ledger range: 5 - 9" };
      }
      const from = Number(cursor?.split("-")[1] ?? 0);
      const events = Array.from({ length: Math.min(limit, COUNT - from) }, (_, i) => ({ topic: [], value: BigInt(from + i + 1) }));
      return { events, cursor: place(from + events.length) };
    },
  };
  const hub = {
    options: { contractId: "hub" },
    spec: { eventTopicFilter: () => [] },
    parseEvent: (_: unknown, arrival: bigint) => ({ name: "Deposited", data: { arrival } }),
  };
  const start = (file = "seen.db") => new Arrivals(new Seen(join(root, file)), hub as never, 1, stellar as never, () => {});
  const find = async (arrivals: Arrivals, n: number) =>
    assert.equal(((await arrivals.find(BigInt(n), signal)).data as { arrival: bigint }).arrival, BigInt(n));

  const first = start();
  await find(first, 1);
  await find(first, 101);
  assert.deepEqual(asked, [11, place(100)]);
  const second = start();
  await find(second, 100);
  await find(second, COUNT);
  assert.deepEqual(asked.slice(2), [place(200)]);

  const third = start("other.db");
  await find(third, 1);
  forgotten = true;
  await find(third, COUNT);
  assert.deepEqual(asked.slice(3), [11, place(100), 15, place(100), place(200)]);
});

test("a Stellar server that is a ledger behind has not forgotten anything", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-behind-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let [newest, oldest] = [100, 1];
  const at = (ledger: number) => `${(BigInt(ledger) << 32n) - 1n}-0000000000`;
  const stellar = {
    getHealth: async () => ({ oldestLedger: oldest }),
    getEvents: async ({ cursor, startLedger }: { cursor?: string; startLedger?: number }) => {
      const from = cursor ? heardUpTo(cursor) + 1 : startLedger!;
      if (from > newest || from < oldest) throw { code: -32600, message: `startLedger must be within the ledger range: ${oldest} - ${newest}` };
      const events = [[20, "Delegated", 7n], [150, "Delegated", 8n], [320, "Delegated", 10n]] as const;
      return { events: events.filter(([l]) => l >= from && l <= newest).map(([, name, value]) => ({ topic: name, value })), cursor: at(newest + 1) };
    },
  };
  const hub = {
    options: { contractId: "hub" },
    spec: { eventTopicFilter: () => [] },
    parseEvent: (name: string, delegation: bigint) => ({ name, data: { arrival: delegation } }),
  };
  const seen = new Seen(join(root, "seen.db"));
  const arrivals = new Arrivals(seen, hub as never, 1, stellar as never, () => {});
  const { signal } = new AbortController();
  await arrivals.hear(100, signal);
  newest = 98;
  // The operator asks again later.
  await assert.rejects(arrivals.hear(200, signal), ({ message }: { message: string }) => /within the ledger range/.test(message));
  newest = 200;
  await arrivals.hear(200, signal);
  assert.equal(seen.takenBack(7n), false);
  assert.equal(seen.takenBack(8n), false);
  // Away for so long that what happened meanwhile is gone: nobody knows of the ones before, but all is known of those after.
  [newest, oldest] = [400, 300];
  await arrivals.hear(400, signal);
  assert.deepEqual([7n, 8n, 9n, 10n].map((d) => seen.takenBack(d)), [true, true, true, false]);
});

test("a call our own engine had no room for is not held against the operator", async (t) => {
  let kind = "";
  const engine = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const answers = JSON.parse(body).map(({ id, method }: any) =>
      ({ jsonrpc: "2.0", id, ...(method === "sendTransaction" ? { error: { code: -1, message: kind, data: { kind } } } : { result: {} }) }));
    response.end(JSON.stringify(answers));
  }).listen(0, "127.0.0.1");
  await once(engine, "listening");
  t.after(() => void engine.close());
  const client = { getBlockByHeight: async () => ({ txsHash: "other", eventsHash: "other" }) };
  const block = { height: 2, time: "1", txsHash: "a", eventsHash: "b", storageHash: "c", calls: ["0x00"] };
  let again: (() => Promise<typeof block | undefined>) | undefined;
  const run = () => runAgain(client as never, `http://127.0.0.1:${(engine.address() as AddressInfo).port}`, [block], 1, again);
  for (kind of ["overloaded", "backendTimeout", "backendUnavailable", "something new"]) await assert.rejects(run, /Our engine did not take a call by block 2/);
  for (kind of ["transactionInvalid", "transactionRejected"]) await assert.rejects(run, { message: /comes out differently: the calls .* are not the ones in its own hash/, doubt: "garbled" });
  block.txsHash = "other";
  await assert.rejects(run, { message: /comes out differently: its calls make something else/, doubt: "engine" });
  // Asked for once more, it's the operator's word only if it comes the same.
  again = async () => ({ ...block, storageHash: "d" });
  await assert.rejects(run, { message: /its calls make something else/, doubt: "engine" });
  for (const change of [{ eventsHash: "other" }, { time: "2" }, { calls: [] }]) {
    again = async () => ({ ...block, ...change });
    await assert.rejects(run, { message: /Block 2 .* gave another one when it was asked again/, doubt: "garbled" });
  }
  again = async () => undefined;
  await assert.rejects(run, { doubt: "garbled" });
});

test("blocks that skip one or go back in time are named", () => {
  const block = (height: number, ms: number) => ({ height, time: `${ms}000000`, txsHash: "", eventsHash: "", storageHash: "", calls: [] });
  checkOrder([block(5, 100), block(6, 100), block(7, 101)], 4, 100);
  assert.throws(() => checkOrder([block(5, 100), block(7, 101)], 4), /Block 6 is missing/);
  assert.throws(() => checkOrder([block(5, 100), block(6, 98)], 4), /Block 6 can't be run: .* 2 ms before/);
  assert.throws(() => checkOrder([block(5, 100)], 4, 101), /Block 5 can't be run/);
});

test("a witness rests when Stellar's server says it asks too often, and a member goes on", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-often-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let asked = 0;
  const stellar = { getHealth: async () => {
    asked++;
    throw new Error("Request failed with status code 429");
  } };
  const hub = { options: { contractId: "hub" }, spec: { eventTopicFilter: () => [] } };
  const seen = new Seen(join(root, "seen.db"));
  const find = async (restMs?: number) => {
    const arrivals = new Arrivals(seen, hub as never, 1, stellar as never, () => {}, restMs);
    await assert.rejects(arrivals.find(1n, AbortSignal.timeout(1500)));
    if (restMs === undefined) assert.match(arrivals.waits!, /arrival 1, and the Stellar server didn't say whether it has it: .*429/);
  };
  await find(10_000);
  assert.equal(asked, 1);
  await find();
  assert.equal(asked, 3);
});

test("a member says so when Stellar has forgotten an arrival it never saw", { timeout: 20_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-missed-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // It was off after the fifth, and the next three are gone.
  let left = [1, 2, 3, 4, 5];
  const stellar = {
    getHealth: async () => ({ oldestLedger: 2 }),
    getEvents: async ({ cursor }: { cursor?: string }) => {
      if (cursor === "5" && left[0] === 9) throw { code: -32600, message: "startLedger must be within the ledger range: 5 - 9" };
      const events = left.filter((n) => n > Number(cursor ?? 0)).map((n) => ({ topic: [], value: BigInt(n) }));
      return { events, cursor: String(events.at(-1)?.value ?? cursor) };
    },
  };
  const hub = {
    options: { contractId: "hub" },
    spec: { eventTopicFilter: () => [] },
    parseEvent: (_: unknown, arrival: bigint) => ({ name: "Deposited", data: { arrival } }),
  };
  const arrivals = new Arrivals(new Seen(join(root, "seen.db")), hub as never, 1, stellar as never, () => {});
  const { signal } = new AbortController();
  await arrivals.find(5n, signal);
  const found = arrivals.find(12n, signal);
  await sleep(10);
  assert.match(arrivals.waits!, /arrival 12, and it was not looked up on Stellar yet|arrival 12, and Stellar does not show it/);
  left = [9, 10, 11, 12];
  await found;
  assert.equal(arrivals.waits, undefined);
  await arrivals.find(12n, signal);
  await assert.rejects(arrivals.find(7n, signal), /Stellar has forgotten/);
});

test("a block made while others are read is not handed out without the one before it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-gap-"));
  const engine = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const answers = JSON.parse(body).map(({ id, method, params }: any) => {
      const height = Number(params.blockHeight);
      const head = [9, 10, 12, 13].includes(height) ? { blockHeight: params.blockHeight } : null;
      const answers = { getBlockByHeight: head, getChainTip: { blockHeight: "13" }, getTransactionsByBlock: { transactions: [] } };
      return { jsonrpc: "2.0", id, result: answers[method as keyof typeof answers] };
    });
    response.end(JSON.stringify(answers));
  }).listen(0, "127.0.0.1");
  await new Promise((done) => engine.once("listening", done));
  const journal = new Journal(join(root, "journal.db"), `http://127.0.0.1:${(engine.address() as AddressInfo).port}`);
  t.after(async () => {
    await journal.close();
    engine.close();
    rmSync(root, { recursive: true, force: true });
  });
  assert.deepEqual((await journal.blocks(9, 10)).map(({ height }) => height), [9]);
});

test("what is signed is for the operator that is watched, whatever else a claim says", () => {
  const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
  const hub = openHub(NETWORKS.local, contract(1));
  const out = { token: contract(2), player: new Uint8Array(32), to: Keypair.random().publicKey(), total: 5n, amount: 5n };
  const bundle = { app: contract(3), commits: [], actions: [] };
  const more = { operator: 1, domain: "x", network: "x", hub: contract(4) };
  assert.notDeepEqual(cashOutMessage(hub, 2, out), cashOutMessage(hub, 1, out));
  assert.deepEqual(cashOutMessage(hub, 2, { ...out, ...more }), cashOutMessage(hub, 2, out));
  assert.deepEqual(bundleMessage(hub, 2, { ...bundle, ...more }), bundleMessage(hub, 2, bundle));
});

test("a block that was seen cannot come back as another one", (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-past-"));
  const seen = new Seen(join(root, "seen.db"));
  t.after(() => {
    seen.close();
    rmSync(root, { recursive: true, force: true });
  });
  const block = (height: number, more = {}) =>
    ({ height, time: String(height), txsHash: "none", eventsHash: "none", storageHash: "", calls: [], ...more });
  const blocks = [2, 3, 4, 5].map((height) => block(height));
  const past = seen.keep(blocks, seen.past(1));
  seen.add(4, { bundles: [], exits: [] });
  assert.equal(seen.past(5), past);
  assert.throws(() => seen.past(6), /not known/);

  // The engine begins again: the same ones may come, up to where we signed.
  seen.forget();
  assert.throws(() => seen.past(5), /not known/);
  assert.equal(seen.keep(blocks.slice(0, 3), ""), seen.past(4));
  for (const change of [{ time: "9" }, { eventsHash: "other" }, { txsHash: "other" }]) {
    assert.throws(() => seen.keep([block(2, change), ...blocks.slice(1)], ""), { message: /was another one before/, doubt: "garbled" });
  }
  seen.keep([block(5, { eventsHash: "right this time" })], seen.past(4));
  assert.throws(() => seen.keep([block(5)], seen.past(4)), { message: /was another one before/, doubt: "garbled" });
});

test("a folder from before all totals were kept can't tell when something was said", (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-older-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "seen.db");
  const out = { token: "T", player: Buffer.alloc(32), to: "G", total: 5n, amount: 5n };
  const older = new Seen(file);
  older.add(2, { bundles: [], exits: [out as never] });
  older.close();
  const db = new DatabaseSync(file);
  db.exec("DROP TABLE made");
  db.close();
  const seen = new Seen(file);
  t.after(() => seen.close());
  seen.add(3, { bundles: [], exits: [{ ...out, total: 9n } as never] });
  assert(seen.supports({ out } as never));
  assert.throws(() => seen.saidIn({ out } as never), /older version/);
});

test("a member that begins again far behind can be stopped on the way", (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-behind-"));
  const seen = new Seen(join(root, "seen.db"));
  t.after(() => {
    seen.close();
    rmSync(root, { recursive: true, force: true });
  });
  const blocks = (from: number, to: number, eventsHash = "none") => Array.from({ length: to - from + 1 }, (_, i) =>
    ({ height: from + i, time: String(from + i), txsHash: "none", eventsHash, storageHash: "", calls: [] }));
  let past = seen.keep(blocks(2, 15_000), "");
  seen.add(15_000, { bundles: [], exits: [] });
  past = seen.keep(blocks(15_001, 25_000), past);
  seen.add(25_000, { bundles: [], exits: [] });
  assert.equal(seen.past(25_000), past);

  seen.forget();
  const early = seen.keep(blocks(2, 300), "");
  assert.equal(seen.past(300), early);
  // What came out wrong on the way is no more held against the right one than at the end.
  seen.forget();
  assert.throws(() => seen.past(300), /not known/);
  assert.equal(seen.keep(blocks(2, 25_000), ""), past);
  assert.throws(() => seen.keep(blocks(2, 25_000, "other"), ""), /was another one before/);
});

test("an action is signed only while the commit it rests on is on Stellar or goes with it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-rest-"));
  const seen = new Seen(join(root, "seen.db"));
  t.after(() => {
    seen.close();
    rmSync(root, { recursive: true, force: true });
  });
  const app = StrKey.encodeContract(Buffer.alloc(32, 3));
  const key = Buffer.from([1]);
  const commit = { key, delegation: 7n, after: 0n, number: 2n, state: Buffer.alloc(8), release: false };
  const action = { delegation: 7n, number: 40n, contract: app, data: Buffer.alloc(1) };
  seen.add(5, { bundles: [{ app, commits: [commit], actions: [action] }], exits: [] });
  let record: { delegation: bigint; commits: bigint; operator: number } | undefined;
  const hub = { record: async () => ({ result: record, simulation: { latestLedger: 9 } }) } as never;
  let heard = 0;
  /** What Stellar tells by the time it is asked. */
  let news: { name: string; data: { delegation: bigint } }[] = [];
  const hear = async (ledger: number) => {
    heard = ledger;
    seen.arrived(news as never, "1");
  };
  const ask = (commits: object[]) => checkRests(1, { app, commits, actions: [action] } as never, seen, hub, hear);

  await ask([commit]);
  await ask([{ ...commit, number: 3n }]);
  record = { delegation: 7n, commits: 1n, operator: 1 };
  await assert.rejects(ask([{ ...commit, delegation: 8n }]), /is not on Stellar/);
  await assert.rejects(ask([]), /is not on Stellar/);
  await assert.rejects(ask([{ ...commit, number: 1n }]), /is not on Stellar/);
  record = { delegation: 7n, commits: 2n, operator: 1 };
  await ask([]);
  // It went home with its last commit, and may even be here again.
  for (record of [undefined, { delegation: 12n, commits: 9n, operator: 1 }]) await ask([]);
  assert.equal(heard, 9);
  news = [{ name: "RolledBack", data: { delegation: 7n } }];
  await assert.rejects(ask([]), /was taken back/);
  // Another operator may give it the same number, which says nothing about ours.
  record = { delegation: 7n, commits: 9n, operator: 2 };
  await assert.rejects(ask([]), /was taken back/);
  // Its app sent it with no commit, and an honest operator drops such a one.
  const alone = { app, commits: [commit], actions: [{ ...action, number: 99n }] };
  await assert.rejects(checkRests(1, alone as never, seen, hub, hear), /rests on no commit/);
});

test("nothing that a session says instead of blocks gets past the door", async () => {
  const block = { height: 5, time: "1798000000000000000", txsHash: "a", eventsHash: "b", storageHash: "c", calls: ["0x00"] };
  assert.deepEqual(blocksIn([block]), [block]);
  assert.deepEqual(blocksIn([]), []);
  await assert.rejects(whole([{ ...block, more: 1 }], async () => [{ ...block, calls: [], more: 1 }]), /does not give all of block/);
  for (const bad of [
    null, {}, "x", [null], [{}], [{ ...block, height: "5" }], [{ ...block, height: 5.5 }], [{ ...block, time: "soon" }], [{ ...block, time: undefined }],
    [{ ...block, time: "9".repeat(9999) }], [{ ...block, calls: {} }], [{ ...block, calls: [7] }], [block, { ...block, storageHash: 1 }],
  ]) assert.throws(() => blocksIn(bad), /does not answer with blocks/);
});
