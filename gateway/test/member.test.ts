import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { mock, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { contract, Keypair, StrKey } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { connect, isAtWork, NETWORKS, openHub } from "@flyby/sdk";
import { heardUpTo } from "../src/bridge.ts";
import { ASKED_BY, askCouncil, type Claim, hashOf, refusedLately, type Sent } from "../src/council.ts";
import { Journal } from "../src/journal.ts";
import { Contradiction, blocksIn, whole, Arrivals, checkClock, checkNumber, checkOrder, checkRests, countAlong, keptState, keyIn, Marks, runAgain, Seen, startMember, takeKey, unsignedIn } from "../src/member.ts";
import { checkForRecent } from "../src/node.ts";
import { bundleMessage, cashOutMessage } from "../src/stellar.ts";
import { fromText, save } from "../src/text.ts";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_port.ts";
import { watchLog } from "./disk.ts";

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

test("a state that was signed on Stellar is compared once our engine has come to it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-states-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const signed = [3n, 6n, 9n];
  const stellar = {
    getHealth: async () => ({ oldestLedger: 1 }),
    getEvents: async () => ({ events: signed.map((value) => ({ topic: [], value })), cursor: `${(50n << 32n) - 1n}-0000000000` }),
  };
  const hub = {
    options: { contractId: "hub" },
    spec: { eventTopicFilter: () => [] },
    parseEvent: (_: unknown, block: bigint) => ({ name: "ResultsPosted", data: { block, state: Buffer.alloc(32, Number(block)) } }),
  };
  const heard = async (name: string) => {
    const arrivals = new Arrivals(new Seen(join(root, name)), hub as never, 1, stellar as never, () => {});
    await arrivals.hear(49, AbortSignal.timeout(5000));
    return arrivals;
  };
  const stateOf = async (block: number) => Buffer.alloc(32, block).toString("hex");
  const other = async () => "00".repeat(32);
  const late = await heard("late.db");
  // What was signed before the state it began with says nothing of ours.
  assert.equal(await late.isSigned(4, 5, other), false);
  assert.equal(await late.isSigned(4, 8, stateOf), true);
  assert.equal(await late.isSigned(4, 8, other), false);
  // Of a block that our own engine let go meanwhile nothing can be compared, and that is no reason to stop.
  const client = { getBlockByHeight: async () => null } as never;
  await assert.rejects(late.isSigned(4, 9, (block) => keptState(client, block, () => 9)), /does not have block 9/);
  assert.equal(await late.isSigned(4, 9, (block) => keptState(client, block, () => 10)), false);
  assert.equal(await late.isSigned(4, 9, other), false);
  // A witness compares them elsewhere, and would never drop them here.
  const kept = new Seen(join(root, "witness.db"));
  await new Arrivals(kept, hub as never, 1, stellar as never, () => {}, undefined, true).hear(49, AbortSignal.timeout(5000));
  assert.deepEqual(kept.states, []);
  // One that starts again before its engine is that far still knows them.
  await heard("again.db");
  signed.length = 0;
  const again = await heard("again.db");
  await assert.rejects(again.isSigned(7, 9, other), /another state after block 9 than the one that was signed on Stellar/);
});

test("a member that began with a later state has nothing against what may be from before it, and one from the first block has", (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-before-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = { token: "xlm", player: new Uint8Array(32), to: "G", total: 30n, amount: 10n };
  const bundle = (number: bigint) => ({ app: "app", actions: [], commits: [{ delegation: 7n, number, state: Buffer.alloc(8, 1) }] });
  const claims = [{ out }, { bundle: bundle(4n) }] as never[];
  const [whole, late] = ["whole.db", "late.db"].map((name) => new Seen(join(root, name))) as [Seen, Seen];
  late.begin(900, 1, "00");
  for (const claim of claims) {
    assert(whole.notMade(claim) instanceof Contradiction);
    assert(!(late.notMade(claim) instanceof Contradiction));
    assert.match(String(late.notMade(claim)), /began with the state of block 900/);
    assert.equal(late.supports(claim), false, "it isn't signed either");
  }
  // Once it has seen that player and that record, only smaller numbers can be from before.
  late.add(901, { bundles: [bundle(4n)], exits: [out] } as never);
  assert(late.notMade({ out: { ...out, total: 40n } } as never) instanceof Contradiction);
  assert(late.notMade({ bundle: bundle(5n) } as never) instanceof Contradiction);
  assert(!(late.notMade({ out: { ...out, total: 20n } } as never) instanceof Contradiction));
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

test("what our engine made of a step is asked for in one go, and compared", async (t) => {
  const hash = (of: string) => toBase58(createHash("sha256").update(of).digest());
  const [network, none] = [hash("network"), "1".repeat(32)];
  const block = (height: number) => ({ height, time: String(height), txsHash: hash(`calls ${height}`), eventsHash: hash(`events ${height}`), storageHash: hash(`state ${height}`), calls: [] });
  /** What our engine says of block 3, unless it's right. */
  let says: object | null | undefined, late = 0;
  const asked: string[][] = [];
  const answer = (method: string, height: number) => {
    if (method === "getVersionInfo") return { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getBlockByHeight", "faucet_requestAirdrop"] };
    if (method === "getNetworkInfo") return { networkHash: network };
    if (method !== "getBlockByHeight" || (height === 3 && late-- > 0)) return null;
    const { txsHash, eventsHash, storageHash } = block(height);
    return { blockHash: none, protocol: 1, networkHash: network, configHash: none, proposer: none, blockTimepoint: String(height), blockHeight: String(height), txsHash, eventsHash, storageHash,
      prevBlockHash: none, proposalTxsHash: none, upgrades: [], ...(height === 3 && says) };
  };
  const engine = createServer(async (request, response) => {
    const body = JSON.parse(await text(request)), questions = [body].flat();
    if (!/^get(Ver|Net|Ser)/.test(questions[0].method)) asked.push(questions.map(({ method, params }: any) => (params.blockHeight ? `block ${params.blockHeight}` : method)));
    const answers = questions.map(({ id, method, params }: any) =>
      says && "code" in says && params.blockHeight === "3" ? { jsonrpc: "2.0", id, error: says } : { jsonrpc: "2.0", id, result: answer(method, Number(params.blockHeight)) });
    response.end(JSON.stringify(Array.isArray(body) ? answers : answers[0]));
  }).listen(0, "127.0.0.1");
  await once(engine, "listening");
  t.after(() => void engine.close());
  const url = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;
  const client = await connect(url);
  let right = 0;
  const run = () => runAgain(client, url, [2, 3, 4].map(block), 1, undefined, () => void right++);
  await run();
  assert.equal(right, 3);
  assert.deepEqual(asked.splice(0), [Array(3).fill("dev_produceBlock"), ["block 2", "block 3", "block 4"]]);
  // One that isn't there to be read yet is asked for again.
  late = 2;
  await run();
  assert.deepEqual(asked.slice(2), [["block 3"], ["block 3"]]);
  for (const [wrong, why] of [[{ eventsHash: none }, /its calls make/], [{ txsHash: none }, /the calls that/], [{ storageHash: none }, /with another state/], [{ blockTimepoint: "9" }, /with another time/]] as const) {
    [says, right] = [wrong, 0];
    await assert.rejects(run, why);
    assert.equal(right, 1);
  }
  // An answer that is none says nothing about the session, nor about what the engine holds.
  for (const wrong of [{ blockTimepoint: "0x3" }, { blockTimepoint: 3 }, { txsHash: "calls 3" }, { eventsHash: none.slice(1) }, { storageHash: null }, { blockHeight: "4" }, { networkHash: none }]) {
    [says, right] = [wrong, 0];
    await assert.rejects(run, { name: "ThruputError", code: "rpcValueInvalid" });
    assert.equal(right, 1);
  }
  [says, right] = [{ code: -32050, message: "no answer" }, 0];
  await assert.rejects(run, { name: "ThruputError" });
  assert.equal(right, 1);
});

test("a call our own engine had no room for is not held against the operator", async (t) => {
  let kind = "", busy = Infinity, isStuck = false;
  const taken: string[] = [];
  const engine = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const answers = JSON.parse(body).map(({ id, method, params }: any) =>
      ({ jsonrpc: "2.0", id, ...(method === "getBlockByHeight" ? { result: null } : (method === "sendTransaction" ? busy-- > 0 : isStuck) || !taken.push(params.signedTransaction ?? method) ? { error: { code: -1, message: kind, data: { kind } } } : { result: {} }) }));
    response.end(JSON.stringify(answers));
  }).listen(0, "127.0.0.1");
  await once(engine, "listening");
  t.after(() => void engine.close());
  const network = { networkHash: Buffer.alloc(32) };
  const client = { network, getBlockByHeight: async () => ({ blockTimepoint: "1", txsHash: "other", eventsHash: "other", storageHash: "other" }) };
  const block = { height: 2, time: "1", txsHash: "a", eventsHash: "b", storageHash: "c", calls: ["0x00"] };
  let again: (() => Promise<typeof block | undefined>) | undefined;
  const url = () => `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;
  const run = () => runAgain(client as never, url(), [block], 1, again);
  for (kind of ["overloaded", "backendTimeout", "backendUnavailable", "something new"]) await assert.rejects(run, /Our engine did not take a call by block 2/);
  assert.deepEqual(taken, [], "the block isn't made without its calls");
  // One that it had made before this start, or made at another time than it was told, says nothing about the operator.
  const isUnfit = (why: RegExp) => (e: Error) => why.test(e.message) && e.constructor.name === "Unfit" && !("doubt" in e);
  await assert.rejects(runAgain(client as never, url(), [block], 2), isUnfit(/Block 2 came out differently before we were stopped/));
  await assert.rejects(runAgain(client as never, url(), [{ ...block, time: "2" }], 2), isUnfit(/Our engine has block 2 with another time/));
  // One that had room again a moment later makes the same block.
  busy = 2;
  let right = 0;
  const its = { ...block, calls: ["0x01", "0x02", "0x03"] }, alike = { network, getBlockByHeight: async () => ({ ...block, blockTimepoint: "1" }) } as never;
  await runAgain(alike, url(), [its], 1, undefined, () => void right++);
  assert.deepEqual(taken.splice(0), ["0x03", "0x01", "0x02", "dev_produceBlock"]);
  // The states are compared only if that is asked for, and one that it had already isn't among those that are right.
  await runAgain(alike, url(), [its], 2, undefined, () => void right++);
  assert.equal(right, 1);
  await runAgain(alike, url(), [{ ...its, storageHash: "d" }], 2);
  await assert.rejects(runAgain(alike, url(), [{ ...its, storageHash: "d" }], 2, undefined, () => {}), isUnfit(/Block 2 came out differently before we were stopped/));
  // Nor is a block that it failed to make, whose calls are then in the next one.
  [kind, isStuck, busy] = ["backendTimeout", true, 0];
  for (const calls of [["0x01"], []]) {
    await assert.rejects(runAgain(client as never, url(), [block, { ...block, height: 3, calls }], 1), (e: Error) => /did not make a block/.test(e.message) && e.constructor.name === "Broken");
  }
  [isStuck, busy] = [false, Infinity];
  busy = Infinity;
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
  const block = (height: number, ms: number) => ({ height, time: `${ms}000000`, txsHash: HASH, eventsHash: HASH, storageHash: HASH, calls: [] });
  const HASH = "1".repeat(32);
  checkOrder([block(5, 100), block(6, 100), block(7, 101)], 4, 100_000_000n);
  assert.throws(() => checkOrder([block(5, 100), block(7, 101)], 4), /Block 6 is missing/);
  assert.throws(() => checkOrder([block(5, 100), block(6, 98)], 4), /Block 6 can't be run: .* 2 ms before/);
  assert.throws(() => checkOrder([block(5, 100)], 4, 100_000_100n), /Block 5 can't be run: .* 1 ms before/);
  // What an engine would not read says something about the session, and nothing about ours.
  const most = String(2n ** 64n - 1n);
  checkOrder([{ ...block(5, 100), calls: ["0x", "0x09af"] }, { ...block(6, 100), time: most }], 4);
  for (const time of ["0100000000", "00", String(2n ** 64n)]) assert.throws(() => checkOrder([{ ...block(5, 100), time }], 4), { message: `Block 5 can't be run: no engine writes a time as ${time}`, doubt: "garbled" });
  for (const field of ["txsHash", "eventsHash", "storageHash"]) for (const hash of ["", "0OIl", "1".repeat(31), "1".repeat(33), `${HASH} `]) {
    assert.throws(() => checkOrder([{ ...block(5, 100), [field]: hash }], 4), { message: "Block 5 can't be run: one of its hashes is none", doubt: "garbled" });
  }
  for (const call of ["", "zz", "00", "0x0", "0xAB", "0Xab", "0xzz", " 0x00", "0x00\n", "0x00 0", "\ud800"]) {
    assert.throws(() => checkOrder([{ ...block(5, 100), calls: ["0x00", call] }], 4), { message: "Block 5 can't be run: no engine reads one of its calls", doubt: "garbled" });
  }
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
    // One from before hubs kept it.
    newest: async (_: object): Promise<{ result: unknown }> => { throw new Error("HostError: Error(WasmVm, MissingValue)"); },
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

  // One that keeps it says it all, also when the first server asked doesn't have it yet.
  const [app, key, game, player] = [new Uint8Array(1), 2, 3, 4].map((n) => new Uint8Array(32).fill(Number(n)));
  const state = randomBytes(100);
  let behind = 2;
  hub.newest = async () => {
    if (behind-- > 1) throw new Error("Stellar is away");
    return { result: behind === 0 ? { number: 6n } : { number: 8n } };
  };
  const record8 = { tag: "Record", values: ["C1", key, game, createHash("sha256").update(state).digest(), app] };
  const notes = [{ number: 8n, brought: record8, before: { number: 7n } }, { number: 7n, brought: { tag: "Deposit", values: ["xlm", player, 9n] }, before: { number: 6n } }, { number: 6n }];
  Object.assign(hub, { arrivals: async ({ from }: any) => ({ result: notes.filter((n) => n.number <= from.number) }) });
  assert.deepEqual(await arrivals.find(7n, signal), { name: "Deposited", data: { arrival: 7n, token: "xlm", player, amount: 9n } });
  const record = await arrivals.find(8n, signal);
  assert.equal(record.name, "Delegated");
  assert.equal(record.stateHash, createHash("sha256").update(state).digest("hex"));
});

/** A member's view of a hub with this many deposits, all of which Stellar has forgotten, on a server that fails now and then. */
function forgotten(t: TestContext, newest: number, answer: (from: number, most: number) => unknown, later?: bigint) {
  const root = mkdtempSync(join(tmpdir(), "flyby-forgotten-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const place = (n: number) => (n ? { number: BigInt(n) } : null);
  const hub = {
    options: { contractId: "hub" },
    spec: { eventTopicFilter: () => [] },
    newest: async () => ({ result: place(newest) }),
    arrivals: async ({ from, most }: { from: { number: bigint }; most: number }) => {
      const first = Number(from.number);
      await answer(first, most);
      const notes = Array.from({ length: Math.min(most, first) }, (_, i) => first - i);
      return { result: notes.map((n) => ({ number: BigInt(n), brought: { tag: "Deposit", values: ["xlm", new Uint8Array(32), BigInt(n)] }, before: place(n - 1) })) };
    },
  };
  const stellar = { getHealth: async () => ({ oldestLedger: 9 }), getEvents: async () => ({ events: [], cursor: "5" }) };
  const seen = new Seen(join(root, "seen.db"));
  if (later) seen.arrived([{ name: "Deposited", data: { arrival: later } }] as never, "5");
  return new Arrivals(seen, hub as never, 1, stellar as never, () => {}, 0);
}

test("a new member of a session with thousands of old deposits gets through all of them, whatever calls fail", { timeout: 60_000 }, async (t) => {
  let asked = 0;
  const arrivals = forgotten(t, 5000, () => {
    if (++asked % 20 === 0) throw new Error("Request failed with status code 429");
  });
  const { signal } = new AbortController();
  for (const n of [1n, 2n, 4999n]) assert.equal((await arrivals.find(n, signal)).data.amount, n);
  assert(asked < 600, `it asked ${asked} times`);
});

test("a member whose Stellar server fails, or doesn't show what a block takes in, says so before long and not at once", { timeout: 20_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-silent-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let isDown = true;
  const answer = <T>(value: T) => async () => {
    if (isDown) throw new Error("Request failed with status code 503");
    return value;
  };
  const hub = { options: { contractId: "hub" }, spec: { eventTopicFilter: () => [] }, newest: answer({ result: { number: 0n, ledger: 0 } }) };
  const stellar = { getHealth: answer({ oldestLedger: 9 }), getEvents: answer({ events: [], cursor: "5" }) };
  const arrivals = new Arrivals(new Seen(join(root, "seen.db")), hub as never, 1, stellar as never, () => {});
  let later = 0;
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + later);
  const stop = new AbortController();
  t.after(() => stop.abort());
  const until = async (is: () => boolean) => { while (!is()) await sleep(10); };
  const reading = arrivals.keepUp(stop.signal).catch(() => {});
  await sleep(100);
  assert.equal(arrivals.holds, undefined);
  later += 25_000;
  assert.match(arrivals.holds!, /^Its Stellar server doesn't answer: .*503/);
  isDown = false;
  const finding = arrivals.find(3n, stop.signal).catch(() => {});
  await until(() => !arrivals.holds);
  assert(arrivals.waits);
  later += 25_000;
  assert.match(arrivals.holds!, /takes in arrival 3/);
  stop.abort();
  await Promise.all([reading, finding]);
});

test("one failed question to Stellar holds nothing up once the next goes well", { timeout: 60_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-once-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let isDown = false;
  const getEvents = async () => {
    if (isDown) throw new Error("Request failed with status code 503");
    return { events: [], cursor: "5" };
  };
  const hub = { options: { contractId: "hub" }, spec: { eventTopicFilter: () => [] } };
  const arrivals = new Arrivals(new Seen(join(root, "seen.db")), hub as never, 1, { getHealth: async () => ({ oldestLedger: 9 }), getEvents } as never, () => {});
  const stop = new AbortController();
  t.after(() => stop.abort());
  const reading = arrivals.keepUp(stop.signal).catch(() => {});
  await sleep(100);
  isDown = true;
  await assert.rejects(arrivals.hear(1e9, stop.signal), /503/);
  isDown = false;
  await sleep(11_000);
  const now = Date.now;
  t.mock.method(Date, "now", () => now() + 25_000);
  assert.equal(arrivals.holds, undefined);
  stop.abort();
  await reading;
});

test("a member says so when Stellar's server doesn't read what is in its archive", { timeout: 60_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pass = setInterval(() => t.mock.timers.tick(1000), 1);
  t.after(() => clearInterval(pass));
  // Only the older ones are there, so a newer one is found all the same.
  const arrivals = forgotten(t, 30, (from, most) => {
    if (from - most < 20) throw new contract.AssembledTransaction.Errors.ExpiredState("You need to restore some contract state");
  });
  const { signal } = new AbortController();
  assert.equal((await arrivals.find(25n, signal)).data.amount, 25n);
  await assert.rejects(arrivals.find(20n, signal), /arrival 20 is in its archive.*--rpc/);
});

test("a hub that takes longer than a try is heard all the same", { timeout: 60_000 }, async (t) => {
  const { signal } = new AbortController();
  const slow = forgotten(t, 30, async () => {
    await sleep(1500);
    throw new contract.AssembledTransaction.Errors.ExpiredState("You need to restore some contract state");
  }, 31n);
  await assert.rejects(slow.find(20n, signal), /arrival 20 is in its archive.*--rpc/);
});

test("an arrival is found by its event while the hub can't be read", { timeout: 60_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pass = setInterval(() => t.mock.timers.tick(1000), 1);
  t.after(() => clearInterval(pass));
  const root = mkdtempSync(join(tmpdir(), "flyby-late-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let [asked, read] = [0, 0];
  const hub = {
    options: { contractId: "hub" }, spec: { eventTopicFilter: () => [] },
    parseEvent: (_: unknown, arrival: bigint) => ({ name: "Deposited", data: { arrival } }),
    newest: async () => { asked++; throw new Error("Request failed with status code 503"); },
  };
  const stellar = {
    getHealth: async () => ({ oldestLedger: 2 }),
    getEvents: async () => (++read < 9 ? { events: [], cursor: "1" } : { events: [{ topic: [], value: 3n }], cursor: "3" }),
  };
  const { signal } = new AbortController();
  assert.equal((await new Arrivals(new Seen(join(root, "seen.db")), hub as never, 1, stellar as never, () => {}).find(3n, signal)).data.arrival, 3n);
  assert(asked);
  const before = asked;
  for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
  assert(asked <= before + 1, "it goes on asking the hub for what it has");
});

test("a witness doesn't take a clock that is minutes late", () => {
  checkClock(7n, 1_000_000, 3n, 1_300_000);
  assert.throws(() => checkClock(7n, 1_000_000, 3n, 1_421_000), /Block 7 says it was made 7 minutes before arrival 3 was on Stellar/);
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
  seen.goFrom(1);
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

  seen.goFrom(1);
  const early = seen.keep(blocks(2, 300), "");
  assert.equal(seen.past(300), early);
  // What came out wrong on the way is no more held against the right one than at the end.
  seen.goFrom(1);
  assert.throws(() => seen.past(300), /not known/);
  // The next start goes on from what this engine got right, though the memory is far ahead, and what came after may have been garbled.
  assert.equal(seen.compared, 1);
  const right = seen.keep(blocks(2, 200), "");
  seen.keep(blocks(201, 300, "garbled"), right);
  seen.goFrom(200);
  assert.deepEqual([seen.compared, seen.past(200), seen.past(25_000)], [200, right, past]);
  assert.equal(seen.keep(blocks(201, 25_000), right), past);
  assert.throws(() => seen.keep(blocks(2, 25_000, "other"), ""), /was another one before/);
});

test("a folder that an older version went on with goes on from there", (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-back-")), file = join(root, "seen.db");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const blocks = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) =>
    ({ height: from + i, time: String(from + i), txsHash: "none", eventsHash: "none", storageHash: "", calls: [] }));
  const seen = new Seen(file);
  let past = seen.keep(blocks(2, 200), "");
  seen.add(200, { bundles: [], exits: [] });
  seen.compared = 200;
  // That one writes down only how far it is, and keeps the last 10,000 blocks.
  for (let from = 201; from <= 12_000; from += 100) {
    past = seen.keep(blocks(from, from + 99), past);
    seen.add(from + 99, { bundles: [], exits: [] });
  }
  seen.close();
  const again = new Seen(file);
  t.after(() => again.close());
  const from = Math.min(12_000, again.compared);
  again.goFrom(from);
  assert.deepEqual([from, again.past(from)], [12_000, past]);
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
  const back = { result: true, ledger: 9 };
  const hub = {
    record: async () => ({ result: record, simulation: { latestLedger: 9 } }),
    taken_back: async () => ({ result: back.result, simulation: { latestLedger: back.ledger } }),
  } as never;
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

  // Its event may be gone, and then the hub's own word counts, unless it's from before the record was gone.
  record = undefined;
  seen.missed();
  seen.add(6, { bundles: [{ app, commits: [{ ...commit, delegation: 15n }], actions: [{ ...action, delegation: 15n, number: 45n }] }], exits: [] });
  const long = () => checkRests(1, { app, commits: [], actions: [{ ...action, delegation: 15n, number: 45n }] } as never, seen, hub, hear);
  await assert.rejects(long(), /was taken back/);
  Object.assign(back, { result: false, ledger: 8 });
  await assert.rejects(long(), /server is behind/);
  back.ledger = 9;
  await long();

  // A server that hasn't come to the ledger that brought the record doesn't know it yet, which isn't the same as gone.
  seen.arrived([{ name: "Delegated", data: { arrival: 20n } }] as never, String((12n << 32n) - 1n));
  assert.equal(heardUpTo(seen.cursor), 11);
  seen.add(6, { bundles: [{ app, commits: [{ ...commit, delegation: 20n }], actions: [{ ...action, delegation: 20n, number: 50n }] }], exits: [] });
  await assert.rejects(checkRests(1, { app, commits: [], actions: [{ ...action, delegation: 20n, number: 50n }] } as never, seen, hub, hear), /server is behind/);
});

test("many actions of a few records are looked up once a record, and at once", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-many-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const seen = new Seen(join(root, "seen.db"));
  const app = StrKey.encodeContract(Buffer.alloc(32, 3));
  const RECORDS = 25;
  const actions = Array.from({ length: 200 }, (_, i) => ({ delegation: BigInt(i % RECORDS), number: BigInt(i), contract: app, data: Buffer.alloc(1) }));
  // Eight actions of each record, each with a commit of its own.
  for (const [i, a] of actions.entries()) {
    const commit = { key: Buffer.from([i % RECORDS]), delegation: a.delegation, number: BigInt(Math.floor(i / RECORDS) + 1), state: Buffer.alloc(8), release: false };
    seen.add(i + 2, { bundles: [{ app, commits: [commit], actions: [a] }], exits: [] });
  }
  let [asked, now, most, commits] = [0, 0, 0, 8n];
  const hub = { record: async ({ key }: { key: Buffer }) => {
    asked++;
    most = Math.max(most, ++now);
    await sleep(5);
    now--;
    return { result: { delegation: BigInt(key[0]!), commits, operator: 1 }, simulation: { latestLedger: 9 } };
  } } as never;
  const check = () => checkRests(1, { app, commits: [], actions } as never, seen, hub, async () => {});
  await check();
  assert.equal(asked, RECORDS);
  assert(most > 1 && most <= 10, `${most} at once`);
  // The last commit counts, not the first.
  commits = 7n;
  await assert.rejects(check(), /Commit 8 of \d+ is not on Stellar/);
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

test("what a member didn't sign is kept: the first, the newest, and how many there was no room for", (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-asked-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let seen = new Seen(join(root, "seen.db"));
  const question = (i: number, block?: number) => ({ header: `signed ${i}`, body: `question ${i}`, block });
  const ask = (i: number, state?: "open" | "refused" | "unknown", block?: number) => {
    seen.ask(question(i, block));
    return state && seen.end(question(i, block), state, `why ${i}`);
  };
  ask(0);
  assert.deepEqual([unsignedIn(root)[0]!.is, seen.unsigned.open], ["open", undefined], "it's only being checked");
  ask(0, "open");
  assert.equal(seen.unsigned.open, 1);
  // Asked again it is one, and what was refused stays so.
  assert.deepEqual([ask(0, "refused"), ask(0, "refused"), ask(0, "open"), ask(0, "unknown")], [true, false, false, false]);
  seen.signed("question 0");
  const { refused, ...others } = seen.unsigned;
  assert.deepEqual([refused!.why, others], ["why 0", { open: undefined, left: undefined }]);
  ask(1, "open", 50);
  ask(2, "open");
  assert.equal(seen.firstOpen, 50);
  assert.deepEqual(seen.open(49, []), []);
  assert.deepEqual(seen.open(50, []).map(({ body }) => body), ["question 1"]);
  assert.deepEqual(seen.open(0, seen.undecided()).map(({ body }) => body), ["question 2", "question 1"]);
  seen.signed("question 1");
  ask(2, "unknown");
  assert.deepEqual([seen.open(1e9, [hashOf("question 1"), hashOf("question 2")]), seen.firstOpen, seen.unsigned.open, seen.unsigned.left], [[], Infinity, undefined, 1]);
  // It may be told after all when it's asked once more.
  ask(2);
  assert.deepEqual(seen.undecided(), [hashOf("question 2")]);
  assert.equal(seen.open(0, seen.undecided()).length, 1);
  ask(2, "unknown");
  for (let i = 3; i < 1010; i++) ask(i, "unknown");
  seen.close();
  seen = new Seen(join(root, "seen.db"));
  const kept = unsignedIn(root);
  assert.deepEqual([kept.length, kept[0]!.why, kept[0]!.header, kept[1]!.is, kept.at(-1)!.body], [1001, "why 0", "signed 0", "unknown", "question 1009"]);
  assert.equal(seen.unsigned.left, 1008);
  // Large ones have less room.
  for (let i = 0; i < 70; i++) seen.ask({ header: "x", body: `${i} `.padEnd(1_000_000, "x") });
  const large = unsignedIn(root);
  assert(large.reduce((sum, { body }) => sum + body.length, 0) <= 64_000_100);
  assert.deepEqual([large[0]!.body, large[1]!.body, large.at(-1)!.body.slice(0, 3)], ["question 0", "question 2", "69 "]);
  // What was refused is not pushed out by any of these, only by more of its kind, and never the first and the newest.
  assert.equal(seen.unsigned.refused!.why, "why 0");
  for (let i = 2000; i < 2150; i++) ask(i, "refused");
  const refusals = unsignedIn(root).filter(({ is }) => is === "refused");
  assert.deepEqual([refusals.length, refusals[0]!.body, refusals.at(-1)!.body], [100, "question 0", "question 2149"]);
  assert.equal(seen.unsigned.refused!.why, "why 2149");
  seen.close();
});

test("a request that is refused long after it was asked is news then", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-later-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const seen = new Seen(join(root, "seen.db"));
  const { now } = Date, asked = now() - 90_000_000;
  const clock = t.mock.method(Date, "now", () => asked);
  for (let i = 0; i < 60; i++) seen.ask({ header: "h", body: `early ${i}` });
  clock.mock.restore();
  for (let i = 0; i < 150; i++) seen.end({ header: "h", body: `late ${i}` }, "refused", "Wrong");
  await sleep(5);
  seen.end({ header: "h", body: "early 30" }, "refused", "No such cash-out");
  const { refused } = seen.unsigned;
  assert.equal(refused!.why, "No such cash-out");
  assert(refusedLately({ refused } as never));
  const kept = unsignedIn(root).find(({ body }) => body === "early 30")!;
  assert.equal(kept.at, new Date(asked).toISOString());
  assert(now() - Date.parse(kept.refusedAt!) < 60_000);
  // One that keeps coming stays news, and keeps the time of the first.
  t.mock.method(Date, "now", () => now() + 90_000_000);
  assert(!refusedLately({ refused } as never));
  seen.ask({ header: "h", body: "early 30" });
  assert(refusedLately({ refused: seen.unsigned.refused } as never));
  assert.equal(unsignedIn(root).find(({ body }) => body === "early 30")!.at, kept.at);
  // If it's right by now, that is no news.
  seen.signed("early 30");
  assert(!refusedLately({ refused: seen.unsigned.refused } as never));
  // A stop can come before anybody has an answer.
  assert.deepEqual([seen.undecided(), seen.unsigned.open], [[], undefined]);
  seen.ask({ header: "h", body: "last" });
  assert.deepEqual(seen.undecided(), []);
  seen.close();
  const next = new Seen(join(root, "seen.db"));
  assert(next.undecided().includes(hashOf("last")));
  next.close();
});

test("a member counts what players won along with the blocks, and stays some minutes behind", async () => {
  const marks = new Marks();
  assert.equal(marks.before(1e9), 1);
  for (let block = 1; block <= 10_000; block++) marks.add({ block, time: block * 100 });
  assert.equal(marks.before(500), 1);
  const at = marks.before(400_000);
  assert(at <= 4000 && at > 3890, `${at}`);
  assert(marks.before(1e9) > 9890);

  // It takes several goes, as each counts for half a second at the most.
  const stop = new AbortController();
  const said: (string | undefined)[] = [];
  let [counted, fails] = [0n, true];
  const done = countAlong({
    count: async (height) => {
      if (fails) return fails = false, Promise.reject(new Error("The engine is busy"));
      return counted = counted + 3000n < height ? counted + 3000n : height;
    },
    upTo: () => 10_000, tell: (text) => said.push(text), signal: stop.signal,
  });
  while (counted < 10_000n) await sleep(20);
  await sleep(50);
  stop.abort();
  await assert.rejects(done, /aborted/);
  assert.match(String(said[1]), /still counts what players won, and has come to block 3,000 of 10,000/);
  assert.equal(said.at(-1), undefined);
});

/** A member whose session does not answer. */
const waits = (dir: string) => startMember({
  session: "http://127.0.0.1:9/", dir, host: "127.0.0.1", port: 0, stellar: NETWORKS.local, report: () => {}, onExit: () => {},
});

test("a member keeps requests in a table to which a later version added a column", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-requests-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "seen.db");
  new Seen(file).close();
  const db = new DatabaseSync(file);
  db.exec("ALTER TABLE asked ADD COLUMN later TEXT");
  db.close();
  const seen = new Seen(file);
  t.after(() => seen.close());
  seen.ask({ header: "signed", body: "one", block: 6 });
  seen.ask({ header: "signed", body: "two" });
  seen.end({ header: "signed", body: "two" }, "refused", "Wrong");
  assert.partialDeepStrictEqual(unsignedIn(dir), [{ is: "open", body: "one" }, { is: "refused", why: "Wrong", body: "two" }]);
  assert.equal(seen.firstOpen, 6);
});

test("a member and a witness start with the requests that an older version kept", async (t) => {
  const first = "hash TEXT PRIMARY KEY, time INTEGER NOT NULL, height INTEGER NOT NULL, block INTEGER, why TEXT, header TEXT NOT NULL, body TEXT NOT NULL";
  const second = first.replace("why TEXT", "state TEXT NOT NULL, why TEXT");
  const rows = [["open", null], ["refused", "Wrong"], ["unknown", ""], ["refused", "False"]] as const;
  // What it refused last: the one that was asked first, the one that was asked last, and the first once more, for a reason that isn't in its row.
  for (const last of ["Wrong", "False", "Wrong again"]) for (const columns of [first, second]) for (const isWitness of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), "flyby-requests-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const start = () => startMember({
      session: "http://127.0.0.1:9/", dir, host: "127.0.0.1", port: 0, stellar: NETWORKS.local, isWitness, report: () => {}, onExit: () => {},
    });
    const { key, stop } = await start();
    await stop();
    const db = new DatabaseSync(join(dir, "seen.db"));
    db.exec("DROP TABLE asked");
    db.prepare("INSERT INTO note VALUES ('refused', ?)").run(JSON.stringify({ why: last, time: 5000 }));
    const before = await start();
    assert.deepEqual(before.report().refused, { why: last, time: 5000 }, "from before it kept requests");
    await before.stop();
    db.exec(`DROP TABLE asked; CREATE TABLE asked (${columns})`);
    for (const [i, [state, why]] of rows.entries()) {
      db.prepare(`INSERT INTO asked VALUES (${[...columns.matchAll(/,/g), 0].map(() => "?")})`)
        .run(hashOf(`${i}`), 1000 + i, 5, 4, ...(columns === second ? [state] : []), why, "signed", `${i}`);
    }
    db.close();
    const at = (ms: number) => new Date(ms).toISOString();
    const kept = [["unknown", "This member was updated before it could tell"], ["refused", "Wrong"], ["unknown", ""], ["refused", "False"]] as const;
    const shown = kept.map(([is, why], i) => ({ at: at(1000 + i), ...(is === "refused" && { refusedAt: at(why === last ? 5000 : 1000 + i) }), is, why, height: 5, header: "signed", body: `${i}` }));
    assert.deepEqual(unsignedIn(dir), shown, "also before it's brought up to date");
    assert.equal(await keyIn(dir), key);
    for (let i = 0; i < 2; i++) {
      const member = await start();
      assert.equal(member.key, key);
      const { open, left, refused } = member.report();
      assert.deepEqual([open, left, refused], [undefined, 2, { why: last, time: 5000 }]);
      await member.stop();
      assert.deepEqual(unsignedIn(dir), shown);
    }
    const seen = new Seen(join(dir, "seen.db"));
    seen.ask({ header: "signed", body: "new", block: 6 });
    assert.deepEqual([seen.firstOpen, unsignedIn(dir).at(-1)!.body], [6, "new"]);
    seen.end({ header: "signed", body: "new", block: 6 }, "refused", "New");
    assert.equal(seen.unsigned.refused!.why, "New");
    seen.close();
  }
});

test("a note that is older than the request it's about doesn't change when that was refused, and a long reason is cut", (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-note-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "seen.db"), long = "R".repeat(1500);
  new Seen(file).close();
  const db = new DatabaseSync(file);
  db.exec(`DROP TABLE asked; CREATE TABLE asked (hash TEXT PRIMARY KEY, time INTEGER NOT NULL, height INTEGER NOT NULL, block INTEGER, state TEXT NOT NULL, why TEXT, header TEXT NOT NULL, body TEXT NOT NULL);
    INSERT INTO asked VALUES ('1', 5000, 5, NULL, 'refused', 'Other', 'h', 'other'), ('2', 9000, 5, NULL, 'refused', '${long}', 'h', 'r');
    INSERT INTO note VALUES ('refused', '{"why":"${long.slice(0, 1000)}","time":1000}')`);
  db.close();
  const seen = new Seen(file);
  t.after(() => seen.close());
  assert.deepEqual(seen.unsigned.refused, { why: long.slice(0, 1000), time: 9000 });
});

test("what a member found wrong is said after a new start too, also on a full disk, and without the key of its Stellar server", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-differs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const rpcUrl = "https://rpc.example/v1/SECRET";
  const last = { at: Date.parse("2026-12-29T08:15:00Z"), block: 1234, why: `Block 1200 comes out differently, says ${rpcUrl}`, doubt: "engine" };
  const start = (isPast: boolean) => {
    save(join(root, "differs.json"), { first: last, last, isPast });
    return startMember({ session: "http://127.0.0.1:9/", dir: root, host: "127.0.0.1", port: 0, stellar: { ...NETWORKS.local, rpcUrl }, report: () => {}, onExit: () => {} });
  };
  const member = await start(false);
  const { why, state } = member.report();
  assert.equal(why, "It found something wrong at 2026-12-29 08:15 UTC: Block 1200 comes out differently, says https://rpc.example. It signs again once it has come past block 1,234");
  assert(!isAtWork({ ...member.report(), state: "watching", signs: true, hub: "h", operator: 1 }, 1, { hub: "h", operator: 1 }), state);
  const stopping = member.stop("Its disk is nearly full");
  assert.match(member.report().why!, /Block 1200 comes out differently.* Its disk is nearly full$/);
  await stopping;
  const later = await start(true);
  assert.deepEqual([later.report().why, later.report().from], [undefined, undefined]);
  await later.stop();
  const seen = new Seen(join(root, "seen.db"));
  seen.begin(900, 1, "00");
  seen.close();
  save(join(root, "session.json"), { hub: "h", operator: 1, port: "p" });
  const recent = await start(true);
  assert.equal(recent.report().from, 900);
  await recent.stop();
});

test("without an engine that can begin at a recent state a member says so at once", async (t) => {
  if (await checkForRecent().then(() => true, () => false)) return t.skip("This engine can");
  const dir = join(tmpdir(), "flyby-no-recent");
  await assert.rejects(startMember({
    session: "http://127.0.0.1:9/", dir, host: "127.0.0.1", port: 0, recent: true, stellar: NETWORKS.local, report: () => {}, onExit: () => {},
  }), /begin at a recent state.*leave out --recent/);
  assert(!existsSync(dir));
});

test("a member asks for the engine that its folder needs, also if this start doesn't say so", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-least-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const least = (name: string, more = {}) => new Promise<number>((done, fail) => void startMember({
    session: "http://127.0.0.1:9/", dir: join(root, name), host: "127.0.0.1", port: 0, stellar: NETWORKS.local, report: () => {}, onExit: () => {}, ...more,
    install: async (_, least) => done(least),
  }).then((member) => t.after(() => member.stop()), fail));
  for (const [name, file] of [["trimmed", "events/keep-from"], ["begun", "begin-at-state"]] as const) {
    mkdirSync(join(root, name, "engine/chain/events"), { recursive: true });
    writeFileSync(join(root, name, "engine/chain", file), "");
  }
  assert.deepEqual([await least("new"), await least("recent", { recent: true }), await least("keeps", { keepHours: 72 }), await least("trimmed"), await least("begun")], [0, 3, 3, 3, 3]);
});

test("a key signs only for the folder that remembers what it signed", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-key-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [dir, other] = [join(root, "one"), join(root, "two")];
  const key = async (dir: string) => {
    const member = await waits(dir);
    await member.stop();
    return member.key;
  };
  const first = await key(dir);
  // Stopped before there was a session, it goes on.
  assert.equal(await key(dir), first);
  // A session can name a key that was made before there was a session.
  const early = await keyIn(join(root, "early"));
  assert.equal(await keyIn(join(root, "early")), early);
  assert.equal(await key(join(root, "early")), early);
  cpSync(join(dir, "key.json"), join(other, "key.json"));
  // More than once, as a start that is refused must leave nothing that lets the next one in.
  for (let i = 0; i < 2; i++) await assert.rejects(key(other), /what it signed is not.*a new key/);
  writeFileSync(join(other, "seen.db"), "");
  await assert.rejects(key(other), /what it signed is not/);
  rmSync(join(other, "key.json"));
  assert.notEqual(await key(other), first);
  // Nor in a folder that has begun with a key of its own.
  const own = join(other, "key.json");
  cpSync(own, join(root, "own.json"));
  cpSync(join(dir, "key.json"), own);
  for (let i = 0; i < 2; i++) await assert.rejects(key(other), /another key than this folder began with.*can't sign/);
  // Also after a stop before its own was written.
  rmSync(own);
  cpSync(join(dir, "key.json"), own);
  await assert.rejects(key(other), /another key than this folder began with/);
  cpSync(join(root, "own.json"), own);
  await key(other);
  // Once the hub had its own, an operator may have replaced it, and either is known from then on.
  const seen = new Seen(join(other, "seen.db"));
  seen.signer = seen.keys[0]!;
  seen.close();
  const next = Keypair.random();
  save(own, { signer: Buffer.from(next.rawSecretKey()).toString("hex") });
  assert.equal(await key(other), next.publicKey());
  // A memory of a session goes with no other, whatever its key.
  const used = new Seen(join(other, "seen.db"));
  assert.equal(used.keys.length, 2);
  used.add(50, { bundles: [], exits: [] });
  used.close();
  for (const file of [undefined, own]) {
    if (file) rmSync(file);
    await assert.rejects(key(other), /remembers a session, and .*session\.json.* is missing/);
  }
  assert(!existsSync(own));
  // Not even before its first block, once it has joined.
  const [a, b] = [{ hub: "H", operator: 5, port: "P1" }, { hub: "H", operator: 5, port: "P2" }];
  const last = join(root, "three");
  const its = await key(last);
  save(join(last, "session.json"), a);
  assert.equal(await key(last), its);
  // Its key is given only for that session.
  let there: object = a;
  const session = createServer((_, response) => response.end(JSON.stringify(there))).listen(0, "127.0.0.1");
  await once(session, "listening");
  t.after(() => session.close());
  const url = `http://127.0.0.1:${(session.address() as AddressInfo).port}/`;
  await assert.rejects(keyIn(last), /watches operator 5 of hub H with port P1, and its key .* can't sign for another session.*an empty folder/);
  assert.equal(await keyIn(last, url), its);
  there = b;
  await assert.rejects(keyIn(last, url), /empty folder\. At http.* is operator 5 of hub H with port P2/);
  await assert.rejects(keyIn(last, "http://127.0.0.1:9/"), /one that can't be read/);
  assert.equal(await key(last), its);
  for (const other of [b, { ...a, operator: 6 }, { ...a, hub: "I" }]) {
    save(join(last, "session.json"), other);
    await assert.rejects(key(last), /remembers operator 5 of hub H with port P1, and .* names /);
  }
  rmSync(join(last, "session.json"));
  await assert.rejects(key(last), /session\.json.* is missing/);
  // What can't be read isn't gone.
  const [whole, aside] = [join(dir, "seen.db"), join(root, "seen.db")];
  cpSync(whole, aside);
  writeFileSync(whole, "x".repeat(5000));
  await assert.rejects(key(dir), (e: Error) => /can't be read.*give nothing up/.test(e.message) && !/can't sign any more/.test(e.message));
  cpSync(aside, whole);
  assert.equal(await key(dir), first);
  // Nothing says what a damaged key file has in it.
  const text = readFileSync(join(dir, "key.json"), "utf8");
  for (const damaged of [text.replace(/[0-9a-f]{64}/, (seed) => `${seed}"${seed}`), text.slice(0, 30), "", "{}", text.replace(/[0-9a-f]{4}"/, '"')]) {
    writeFileSync(join(dir, "key.json"), damaged);
    await assert.rejects(key(dir), (e: Error) => /key\.json is not complete.*put it back from a copy$/.test(e.message) && !e.cause);
    assert.equal(readFileSync(join(dir, "key.json"), "utf8"), damaged);
  }
  writeFileSync(join(dir, "key.json"), text);
  assert.equal(await key(dir), first);
  // The hub knows the old key, so another one would never count.
  save(join(dir, "session.json"), {});
  rmSync(join(dir, "key.json"));
  await assert.rejects(key(dir), /key\.json is missing/);
  assert(!existsSync(join(dir, "key.json")));
});

test("a member that kept its session without the network's hash asks for it, and takes no other session's", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-hash-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await (await waits(dir)).stop();
  const file = join(dir, "session.json");
  const old = { hub: "HUB", operator: 1, account: "A", port: "P", tasks: "T", random: "R", keys: "K", tokens: [] };
  let says: object = {}, asked = 0;
  const server = createServer((request, response) => void response.end(request.url === "/status" ? (asked++, JSON.stringify({ ...old, network: NETWORKS.local, ...says })) : "[]")).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => (server.closeAllConnections(), server.close()));
  save(file, old);
  for (const [answer, hash] of [[{}, undefined], [{ hub: "OTHER", networkHash: "2" }, undefined], [{ networkHash: "1" }, "1"], [{ networkHash: "3" }, "1"]] as const) {
    [says, asked] = [answer, 0];
    const member = await startMember({ session: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, dir, host: "127.0.0.1", port: 0, stellar: NETWORKS.local, report: () => {}, onExit: () => {} });
    for (let i = 0; !asked && i < 40; i++) await sleep(50);
    await sleep(100);
    await member.stop();
    assert.deepEqual(fromText(readFileSync(file, "utf8")), { ...old, ...(hash && { networkHash: hash }) }, JSON.stringify(answer));
  }
});

test("a member that kept no hash goes on while its session is silent, and gets the hash later", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-silent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await (await waits(dir)).stop();
  const file = join(dir, "session.json");
  const old = { hub: StrKey.encodeContract(Buffer.alloc(32, 1)), operator: 1, account: "A", port: "P", tasks: "T", random: "R", keys: "K", tokens: [] };
  let isSilent = true, reads = 0;
  const server = createServer((request, response) => {
    if (request.url !== "/status") return reads++, void response.writeHead(500).end();
    if (!isSilent) response.end(JSON.stringify({ ...old, network: NETWORKS.local, networkHash: "1" }));
    else request.socket.destroy();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => (server.closeAllConnections(), server.close()));
  save(file, old);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const member = await startMember({ session: url, dir, host: "127.0.0.1", port: 0, stellar: { ...NETWORKS.local, rpcUrl: `${url}stellar` }, report: () => {}, onExit: () => {} });
  t.after(() => member.stop());
  const until = async (is: () => boolean) => {
    for (let i = 0; !is() && i < 100; i++) await sleep(50);
    assert(is());
  };
  await until(() => reads > 0);
  assert.deepEqual(fromText(readFileSync(file, "utf8")), old);
  isSilent = false;
  await until(() => (fromText(readFileSync(file, "utf8")) as { networkHash?: string }).networkHash === "1");
});

test("a new key signs once the hub has it and no longer has the one before", () => {
  const seen: { signer: string } = { signer: "" };
  assert.throws(() => takeKey(seen, "A", ["operator", "B"]), /does not have A/);
  assert.equal(seen.signer, "");
  takeKey(seen, "A", ["operator", "A", "B"]);
  takeKey(seen, "A", ["operator", "A", "B"]);
  assert.throws(() => takeKey(seen, "C", ["operator", "A", "B"]), /does not have C/);
  assert.throws(() => takeKey(seen, "C", ["operator", "A", "C"]), /still has A/);
  assert.equal(seen.signer, "A");
  takeKey(seen, "C", ["operator", "C", "B"]);
  assert.equal(seen.signer, "C");
});

/** A signature that some libraries take and Stellar does not: its point is off by one of order eight. */
async function loose(seed: Uint8Array, message: Uint8Array) {
  const { Point } = await import(createRequire(import.meta.resolve("@thruputchain/client")).resolve("@noble/ed25519"));
  const L = 2n ** 252n + 27742317777372353535851937790883648493n;
  const number = (bytes: Uint8Array) => BigInt(`0x${Buffer.from(bytes).reverse().toString("hex")}`);
  const sha512 = (...parts: Uint8Array[]) => createHash("sha512").update(Buffer.concat(parts)).digest();
  const half = sha512(seed).subarray(0, 32);
  half[0]! &= 248;
  half[31] = (half[31]! & 127) | 64;
  const a = number(half) % L;
  const r = number(randomBytes(32)) % L;
  const eighth = Point.fromHex("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a");
  const R = Buffer.from(Point.BASE.multiply(r).add(eighth).toBytes());
  const s = (r + (number(sha512(R, Point.BASE.multiply(a).toBytes(), message)) % L) * a) % L;
  return Buffer.concat([R, Buffer.from(s.toString(16).padStart(64, "0"), "hex").reverse()]);
}

test("one bad member can neither spoil the others' signatures nor pass on what it is asked", async (t) => {
  const [operator, bad, ...good] = Array.from({ length: 5 }, () => Keypair.random()) as [Keypair, Keypair, ...Keypair[]];
  const message = Buffer.from("a commit");
  const forged = await loose(bad.rawSecretKey(), message);
  assert(bad.verify(message, forged), "nobody would take it");
  let planted: unknown = forged.toString("base64");
  const asked: string[] = [];
  const all = [bad, ...good];
  const server = createServer(async (request, response) => {
    const i = Number(request.url!.split("/")[1]);
    asked[i] = String(request.headers[ASKED_BY]);
    // The bad one is the first to answer.
    if (i) await sleep(100);
    response.end(JSON.stringify({ signature: i ? Buffer.from(all[i]!.sign(message)).toString("base64") : planted }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const members = all.map((key, i) => ({ url: `${at}${i}/`, key: key.publicKey() }));
  const claim: Claim = { out: { token: "t", player: new Uint8Array(32) as never, to: "G", total: 1n, amount: 1n } };
  assert.deepEqual((await askCouncil({ threshold: 4, members }, operator, claim, message)).map((s) => s.signer), [2, 3, 4]);
  await assert.rejects(askCouncil({ threshold: 5, members }, operator, claim, message), /Only 4 of 5 signatures; .*\/0\/: signed something else/);
  assert.equal(new Set(asked).size, 4, "each is asked by name");
  // What isn't text of the right length is not even decoded.
  for (const odd of [{ length: 50_000_000 }, { length: 88 }, 7, [1, 2], "x", "x".repeat(10_000)]) {
    planted = odd;
    const began = performance.now();
    assert.deepEqual((await askCouncil({ threshold: 4, members }, operator, claim, message)).map((s) => s.signer), [2, 3, 4]);
    await assert.rejects(askCouncil({ threshold: 5, members }, operator, claim, message), /\/0\/: gives no signature/);
    assert(performance.now() - began < 3000, JSON.stringify(odd).slice(0, 50));
  }
});

test("a member signs for nothing but what its engine said, in every part", (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-parts-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const seen = new Seen(join(root, "seen.db"));
  const bytes = (n: number) => Buffer.alloc(32, n);
  const commit = { key: bytes(1), delegation: 7n, number: 2n, state: bytes(2), release: false };
  const action = { number: 3n, delegation: 7n, contract: "C1", data: bytes(3) };
  const out = { token: "T", player: bytes(4), to: "G", total: 5n, amount: 5n };
  seen.add(2, { bundles: [{ app: "A", commits: [commit], actions: [action] }], exits: [out] } as never);
  const takes = (claim: object) => {
    try {
      return seen.supports(claim as Sent);
    } catch {
      return false;
    }
  };
  const began = performance.now();
  for (const player of [{ length: 50_000_000 }, "4", 4, undefined]) assert(!takes({ out: { ...out, player } }));
  assert.throws(() => fromText(`{"total":{"$n":"${"9".repeat(900_000)}"}}`), /Not a number of ours/);
  assert(performance.now() - began < 2000);
  const bundle = (more: object = {}, c: object = {}, a: object = {}) => ({ bundle: { app: "A", commits: [{ ...commit, ...c }], actions: [{ ...action, ...a }], ...more } });
  assert(takes({ out }) && takes(bundle()));
  for (const wrong of [{ token: "U" }, { player: bytes(9) }, { to: "H" }, { total: 6n }]) assert(!takes({ out: { ...out, ...wrong } }), Object.keys(wrong)[0]);
  assert(!takes(bundle({ app: "B" })));
  for (const wrong of [{ key: bytes(9) }, { delegation: 8n }, { number: 1n }, { state: bytes(9) }, { release: true }]) assert(!takes(bundle({}, wrong)), Object.keys(wrong)[0]);
  for (const wrong of [{ number: 4n }, { contract: "C2" }, { data: bytes(9) }]) assert(!takes(bundle({}, {}, wrong)), Object.keys(wrong)[0]);
});

test("a contract in which a secret was refused gets no more signatures, also after a restart, and nobody else loses theirs", (t) => {
  t.after(() => mock.restoreAll());
  const root = mkdtempSync(join(tmpdir(), "flyby-refused-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mock.method(flyby_engine.v0_1.ReceiveEvent, "decode", (e: any) => e.received ?? null);
  const [bad, good] = [3, 4].map((n) => new Uint8Array(32).fill(n) as never);
  const came = (arrival: bigint, engine_app: unknown) => ({ event: { received: { topics: { arrival }, fields: { engine_app } } }, blockHeight: 1n });
  let seen = new Seen(join(root, "seen.db"));
  seen.held([came(7n, bad), came(8n, bad), came(9n, good), { event: {}, blockHeight: 1n }] as never);
  // Action 1 rests on a commit of record 7, and so on.
  const said = [7n, 8n, 9n].map((delegation) => ({ delegation, number: 1n, key: Buffer.alloc(1), state: Buffer.alloc(1), release: false }));
  seen.add(2, { bundles: [{ app: "A", commits: said, actions: [7n, 8n, 9n].map((delegation) => ({ delegation, number: delegation - 6n, contract: "C", data: Buffer.alloc(1) })) }], exits: [] } as never);
  const bundle = (commits: bigint[], actions: bigint[] = []) => ({ app: "A", commits: commits.map((delegation) => ({ delegation })), actions: actions.map((delegation) => ({ number: delegation - 6n })) }) as never;
  assert.equal(seen.refusal(bundle([7n, 9n], [8n])), undefined);
  assert.equal(seen.refusals(), undefined);
  seen.refuse(bad!, "It left a secret out");
  seen.refuse(bad!, "And another");
  seen = new Seen(join(root, "seen.db"));
  for (const its of [bundle([7n]), bundle([9n, 8n]), bundle([], [7n])]) assert.equal(seen.refusal(its), "It left a secret out");
  assert.equal(seen.refusals(), "Signs nothing more of 1 of the session's contracts. It left a secret out");
  // Another contract's records, also of the same app on Stellar.
  assert.equal(seen.refusal(bundle([9n], [9n])), undefined);
});

test("a refused contract gets no signature for a record that a folder has from an older version either", (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-older-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "seen.db");
  const [bad, good] = [3, 4].map((n) => new Uint8Array(32).fill(n) as never);
  const older = new Seen(file);
  older.arrived([[7n, bad], [9n, good]].map(([arrival, engine_app]) => ({ name: "Delegated", data: { arrival, engine_app } })) as never, "1");
  older.close();
  // It didn't keep to which contract a record went.
  const db = new DatabaseSync(file);
  db.exec("DROP TABLE held");
  db.close();
  const seen = new Seen(file);
  const bundle = (delegation: bigint) => ({ app: "A", commits: [{ delegation }], actions: [] }) as never;
  assert.equal(seen.refusal(bundle(8n)), undefined);
  seen.refuse(bad!, "It left a secret out");
  assert.equal(seen.refusal(bundle(7n)), "It left a secret out");
  assert.equal(seen.refusal(bundle(9n)), undefined);
  // Stellar had forgotten this one when the folder began, so nobody here knows whose it is.
  assert.equal(seen.refusal(bundle(8n)), "It left a secret out");
  // One that began with a later state would stop every other contract's older records so.
  const recent = new Seen(join(root, "recent.db"));
  recent.begin(1000, 1, "ab");
  recent.refuse(bad!, "It left a secret out");
  assert.equal(recent.refusal(bundle(8n)), undefined);
  recent.close();
});

test("a member signs results only for the hub's next number", async () => {
  let number = 4n;
  let asked = 0;
  const hub = { standing: async () => (asked++, { result: { number, closed: false } }) };
  const check = (of: bigint, ms = 0) => checkNumber(hub as never, 1, of, performance.now() + ms);
  await check(5n);
  await assert.rejects(check(4n, 60_000), /the number 4 are on Stellar already/);
  await assert.rejects(check(6n, -1), /The hub takes results 5 next, not 6/);
  // A server that is behind gets the time to catch up.
  asked = 0;
  setTimeout(() => (number = 5n), 200);
  await check(6n, 60_000);
  assert.equal(asked, 2);
});

test("a member waits for the disk before it signs, and only then, so a power cut takes nothing that it signed", (t) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-member-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [file, signer] = [join(root, "seen.db"), Keypair.random()];
  const seen = new Seen(file), disk = watchLog(t, file);
  const block = (height: number, txsHash = "a") => ({ height, time: height, txsHash, eventsHash: "b", transactions: [] }) as never;
  const bundle = (number: number, fill: number) => ({ app: "app", actions: [], commits: [{ delegation: 7n, number: BigInt(number), state: Buffer.alloc(8, fill) }] }) as never;
  let past = "", height = 1;
  const run = (to: number) => {
    const { onDisk } = disk;
    while (height < to) {
      past = seen.keep([block(++height)], past);
      seen.held([]);
      seen.add(height, { bundles: [bundle(height, 1)], exits: [] });
      seen.states = [[height + 1, "00"]];
    }
    assert.equal(disk.onDisk, onDisk, "running blocks waits for no disk");
    assert.ok(disk.log().length > onDisk);
    // On a Mac FULL alone doesn't reach the drive.
    assert.equal(disk.db.prepare("PRAGMA fullfsync").get()!.fullfsync, 1);
  };
  let signs = 0;
  const { sign } = signer;
  signer.sign = function (data) {
    signs++;
    assert.equal(disk.onDisk, disk.log().length, "the disk has all of it when it signs");
    return sign.call(this, data);
  };
  const message = randomBytes(32), question = { header: "h", body: "a commit" };
  run(20);
  assert.ok(signer.verify(message, seen.sign(signer, message)));
  // Asked too early, and again once it's there. The second one changes nothing in its memory.
  seen.ask(question);
  seen.end(question, "open", "Not seen yet");
  run(30);
  seen.ask(question);
  seen.sign(signer, message);
  run(40);
  seen.resultsAt = 40;
  seen.sign(signer, message);
  seen.sign(signer, message);
  assert.equal(signs, 4);
  const signedAt = disk.onDisk;
  run(60);
  const [db, log] = [readFileSync(file), disk.log()];
  t.mock.restoreAll();
  seen.close();

  const heights = new Set<number>();
  // Also in the middle of a page, and with what a disk may leave behind it.
  for (let end = signedAt; end <= log.length; end += 1709) for (const rest of [Buffer.alloc(0), Buffer.alloc(5000, 7)]) {
    const copy = join(root, `${end}-${rest.length}.db`);
    writeFileSync(copy, db);
    writeFileSync(`${copy}-wal`, Buffer.concat([log.subarray(0, end), rest]));
    const back = new Seen(copy);
    heights.add(back.height);
    assert.ok(back.height >= 40, `it knows block ${back.height}, and signed at 40`);
    assert.equal(back.resultsAt, 40);
    // All that it knows belongs to one block, so it can go on from there.
    assert.ok(back.past(back.height));
    assert.equal(back.supports({ bundle: bundle(back.height, 1) }), true);
    assert.equal(back.supports({ bundle: bundle(back.height + 1, 1) }), false);
    assert.throws(() => back.supports({ bundle: bundle(40, 2) }), Contradiction);
    assert.throws(() => back.keep([block(40, "other")], back.past(39)), /was another one before/);
    back.close();
  }
  assert.ok(heights.size > 10, "cuts at many blocks were tried");
});
