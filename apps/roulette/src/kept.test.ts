import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { type rpc, StrKey } from "@stellar/stellar-sdk";
import { readKept } from "./kept.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n) as never);
const HOME = contract(4);
const flyby = { status: { hub: contract(3), operator: 7, network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" } } } as never;
const table = (last: object | undefined) => ({ last: async () => ({ result: { unwrap: () => last }, simulation: { latestLedger: 1000 } }) }) as never;
const commit = (ledger: number, txHash: string) => ({ ledger, txHash, ledgerClosedAt: "2026-12-27T20:00:00Z" });

test("it tells the numbers with the ledger they were seen in, and the newest commit of this table alone", async () => {
  const getEvents = mock.fn(async (_: unknown) => ({ events: [commit(990, "aa"), commit(996, "bb")] }));
  const kept = await readKept(flyby, HOME, table({ numbers: [17, 0], round: 9n, digest: new Uint8Array(32).fill(171) }), { getEvents } as unknown as rpc.Server);
  assert.deepEqual([kept.ledger, kept.numbers, kept.round, kept.commit?.tx, kept.commit?.ledger], [1000, [17, 0], 9, "bb", 996]);
  assert.equal(kept.digest, "ab".repeat(32));
  const { filters, startLedger } = getEvents.mock.calls[0]!.arguments[0] as { filters: { contractIds: string[]; topics: string[][] }[]; startLedger: number };
  assert.equal(startLedger, 820);
  assert.deepEqual(filters[0]!.contractIds, [contract(3)]);
  assert.equal(filters[0]!.topics[0]!.length, 3);
});

test("the numbers are there also without a commit, or without an answer about it", async (t) => {
  t.mock.method(console, "warn", () => {});
  const none = { getEvents: async () => ({ events: [] }) } as unknown as rpc.Server;
  assert.equal((await readKept(flyby, HOME, table({ numbers: [5], round: 1n, digest: new Uint8Array(32) }), none)).commit, undefined);
  const silent = { getEvents: async () => { throw new Error("busy"); } } as unknown as rpc.Server;
  assert.deepEqual((await readKept(flyby, HOME, table({ numbers: [5], round: 1n, digest: new Uint8Array(32) }), silent)).numbers, [5]);
  assert.deepEqual((await readKept(flyby, HOME, table(undefined), none)).numbers, []);
});
