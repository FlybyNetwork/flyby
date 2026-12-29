// Secrets that players put on Stellar, against a pretended Stellar, and what a member makes of one that the session refused.
// Needs nothing running.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mock, test } from "node:test";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { toBase58 } from "@thruputchain/client";
import { checkTaken } from "../src/member.ts";
import { Memos } from "../src/memos.ts";
import { bothClocks } from "./clocks.ts";
import { ledger, serverOf } from "./ledgers.ts";

const hashOf = (secret: Uint8Array) => new Uint8Array(createHash("sha256").update(secret).digest());
const secret = (n: number) => new Uint8Array(32).fill(n);
const START = Date.UTC(2026, 11, 1), GAP = 5000;
const at = (sequence: number) => START + sequence * GAP;
const OWNER = Keypair.random().publicKey();

/** Stellar with a ledger every five seconds, and payments with memos in some. It has forgotten all before `oldest`. */
function stellar(newest: number, payments: [ledger: number, memo?: Uint8Array | string, to?: string][], page = 3) {
  const all = Array.from({ length: newest }, (_, i) => ledger(i + 1, at(i + 1)));
  const state = { newest, oldest: 1, asked: [] as (number | string)[], owner: OWNER, looks: 0 };
  const place = (sequence: number, nth: number) => `${(BigInt(sequence) << 32n) - (nth ? 0n : 1n)}-${nth}`;
  const range = () => ({ code: -32600, message: `startLedger must be within the ledger range: ${state.oldest} - ${state.newest}` });
  const server = {
    getHealth: async () => ({ oldestLedger: state.oldest }),
    getLatestLedger: () => serverOf(all.slice(0, state.newest)).getLatestLedger(),
    getLedgers: async (how: { startLedger: number; pagination: { limit: number } }) => {
      if (how.startLedger < state.oldest) throw range();
      return serverOf(all.slice(0, state.newest)).getLedgers(how);
    },
    getEvents: async ({ startLedger, cursor, filters }: { startLedger?: number; cursor?: string; filters: { topics: string[][] }[] }) => {
      state.asked.push(startLedger ?? cursor!);
      const [position, nth] = cursor?.split("-") ?? [];
      const from = cursor ? { ledger: Number((BigInt(position!) + 1n) >> 32n), nth: Number(nth) } : { ledger: startLedger!, nth: 0 };
      if (from.ledger < state.oldest) throw range();
      const isAsked = (to = OWNER) => filters[0]!.topics.some(([, , its]) => its === new Address(to).toScVal().toXdr("base64"));
      const events = payments.map(([sequence, memo, to], i) => ({ sequence, memo, to, nth: i + 1 })).filter(({ sequence, nth, to }) => isAsked(to) && sequence <= state.newest && (from.nth ? nth > from.nth : sequence >= from.ledger)).slice(0, page);
      const last = events.at(-1);
      return {
        latestLedger: state.newest, latestLedgerCloseTime: String(at(state.newest) / 1000), cursor: events.length === page ? place(last!.sequence, last!.nth) : place(state.newest + 1, 0),
        events: events.map(({ sequence, memo }) => ({
          ledgerClosedAt: new Date(at(sequence)).toISOString(),
          value: memo === undefined ? nativeToScVal(1n, { type: "i128" }) : xdr.ScVal.scvMap([
            new xdr.ScMapEntry({ key: nativeToScVal("amount", { type: "symbol" }), val: nativeToScVal(1n, { type: "i128" }) }),
            new xdr.ScMapEntry({ key: nativeToScVal("to_muxed_id", { type: "symbol" }), val: typeof memo === "string" ? nativeToScVal(memo) : nativeToScVal(memo) }),
          ]),
        })),
      };
    },
  };
  const memos = new Memos(server as never, "Test", async () => (state.looks++, state.owner));
  return { memos, state };
}

test("a secret is found by its hash over pages, among other payments, and what comes later is read on", async () => {
  const payments: [number, (Uint8Array | string)?][] = [[100, secret(1)], [500, secret(2)], [500], [501, "for lunch"], [502, new Uint8Array(8)], [600, secret(3)], [600, secret(2)], [1002, secret(4)]];
  const { memos, state } = stellar(1000, payments);
  await memos.read(at(400));
  assert.deepEqual([1, 2, 3, 4].map((n) => memos.find(hashOf(secret(n)))?.at), [undefined, [at(500), at(600)], [at(600)], undefined]);
  assert.deepEqual(memos.find(hashOf(secret(2)))!.secret, secret(2));
  const { length } = state.asked;
  state.newest = 1003;
  await memos.read(at(450));
  assert.equal(state.asked.length, length + 1, "it goes on from where it was");
  assert.deepEqual(memos.find(hashOf(secret(4)))?.at, [at(1002)]);
  assert.deepEqual(memos.find(hashOf(secret(2)))?.at, [at(500), at(600)], "none is counted twice");
  await memos.read(at(50));
  assert.deepEqual([1, 2, 4].map((n) => memos.find(hashOf(secret(n)))?.at.length), [1, 2, 1]);
});

test("a time that Stellar has forgotten doesn't keep it from the rest", async (t) => {
  let now = at(1000);
  t.mock.method(performance, "now", () => now);
  const { memos, state } = stellar(3000, [[100, secret(1)], [500, secret(2)], [2900, secret(3)]]);
  [state.newest, state.oldest] = [1000, 300];
  await memos.read(at(50));
  assert.deepEqual([1, 2].map((n) => memos.find(hashOf(secret(n)))?.at.length), [undefined, 1]);
  assert.equal(memos.since, at(310));
  // Nobody asked for so long that the place where it was is gone too.
  [state.newest, state.oldest, now] = [3000, 2000, at(3000)];
  await memos.read(at(60));
  assert.deepEqual(memos.find(hashOf(secret(3)))?.at, [at(2900)]);
});

test("a secret counts whether it went to the account that the operator has now or to the one before", async (t) => {
  let now = at(1000);
  t.mock.method(performance, "now", () => now);
  const other = Keypair.random().publicKey();
  const { memos, state } = stellar(2000, [[500, secret(1)], [990, secret(2), other], [1005, secret(3)], [1010, secret(4), other]]);
  state.newest = 1000;
  await memos.read(at(400));
  assert.deepEqual([1, 2].map((n) => memos.find(hashOf(secret(n)))?.at.length), [1, undefined]);
  await memos.read(at(400));
  assert.equal(state.looks, 1, "it isn't asked each time");
  // Handed over, while one was still on its way to the old one.
  [state.owner, state.newest, now] = [other, 1020, at(1020)];
  await memos.read(at(400));
  assert.deepEqual([1, 2, 3, 4].map((n) => memos.find(hashOf(secret(n)))?.at.length), [1, 1, 1, 1]);
});

test("a new owner is asked for, and nothing is read twice, though the computer's clock is set meanwhile", async (t) => {
  let now = at(1000);
  t.mock.method(Date, "now", () => now);
  const set = bothClocks(t);
  const DAY = 86_400_000;
  const other = Keypair.random().publicKey();
  const { memos, state } = stellar(2000, [[500, secret(1)], [1015, secret(2), other]]);
  state.newest = 1000;
  set(DAY);
  await memos.read(at(400));
  set(-DAY);
  [state.owner, state.newest, now] = [other, 1020, at(1020)];
  await memos.read(at(1010));
  assert.deepEqual(memos.find(hashOf(secret(2)))?.at, [at(1015)]);
  set(-DAY);
  now += 10_000;
  await memos.read(at(1010));
  const { length } = state.asked;
  await memos.read(at(1012));
  assert.equal(state.asked.length, length + 1);
  assert.equal(typeof state.asked.at(-1), "string", "it goes on from where it was");
});

test("a read ends when it is told to, though Stellar closes no ledger", async () => {
  const { memos } = stellar(100, [[50, secret(1)]]);
  await assert.rejects(memos.read(at(101), AbortSignal.timeout(50)), /timeout/);
  await memos.read(at(40));
  assert.deepEqual(memos.find(hashOf(secret(1)))?.at, [at(50)]);
});

test("a member finds a draw that ended without a secret which was on Stellar in time, and at no other", async (t) => {
  t.after(() => mock.restoreAll());
  mock.method(flyby_engine.v0_1.RandomTakenEvent, "decode", (e: any) => e.taken);
  const MIN = 60_000, answered = START, ended = START + 60 * MIN;
  const run = async ({ answer = answered as number | null, given = [null] as (Uint8Array | null)[], puts = [answered + MIN], end = ended, since = -Infinity }) => {
    const hashes = given.map((_, i) => hashOf(secret(i + 1)));
    const taken = { topics: { app: secret(7) }, fields: { sealed: { hashes, secrets: given, answer: answer === null ? null : { at: BigInt(answer) } } } };
    const read: number[] = [];
    const memos = { since, read: async (since: number) => void read.push(since), find: (hash: Uint8Array) => (Buffer.from(hash).equals(hashes.at(-1)!) && puts.length ? { secret: secret(given.length), at: puts } : undefined) };
    const why = await checkTaken([{ blockHeight: 9n, event: { taken } }] as never, memos, async () => end);
    assert.deepEqual(why.refused.map(({ app }) => toBase58(app)), why.refused.length ? [toBase58(secret(7) as never)] : []);
    return { why: why.refused[0]?.why ?? "", unchecked: why.unchecked, read };
  };
  assert.match((await run({})).why, /^Block 9 ends a draw .* without a player's secret, which was on Stellar since 2026-12-01T00:01:00/);
  assert.match((await run({ given: [secret(1), null] })).why, /without a player's secret/);
  assert.match((await run({ puts: [answered - MIN, answered + 30 * MIN] })).why, /T00:30:00/);
  for (const fair of [
    { answer: null }, { given: [secret(1)] }, { puts: [] }, { given: [null, secret(2)] },
    // Before the operator's part nobody could open it, and in the last half hour the session may not have seen it yet.
    { puts: [answered - 1] }, { puts: [answered + 30 * MIN + 1] },
  ]) assert.equal((await run(fair)).why, "", JSON.stringify(fair));
  // Of what Stellar has forgotten it says so, unless the secret is still there.
  const gone = await run({ puts: [], since: answered + 1 });
  assert.match(`${gone.why}|${gone.unchecked}`, /^\|Block 9 .* doesn't remember/);
  assert.deepEqual((await run({ since: answered + 1 })).unchecked, []);
  assert.deepEqual((await run({ puts: [], since: answered })).unchecked, []);
  // An app that gives up at once costs no look at Stellar.
  assert.deepEqual((await run({ end: answered + 29 * MIN })).read, []);
  assert.deepEqual((await run({})).read, [answered]);
});
