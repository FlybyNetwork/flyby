import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Account, Contract, Keypair, nativeToScVal, type rpc, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { lateCommits } from "../../commits.ts";
import { readKept, readOlder } from "./kept.ts";
import { closes } from "./table.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n) as never);
const HOME = contract(4);
const flyby = { status: { hub: contract(3), operator: 7, network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" } } } as never;
type Last = { numbers: number[]; [more: string]: unknown };
const u32s = (last?: Last) => last && { ...last, numbers: last.numbers.map((n) => nativeToScVal(n, { type: "u32" })) };
const table = (last?: Last, retval = nativeToScVal(u32s(last))) => ({ last: async () => ({ simulationData: { result: { retval } }, simulation: { latestLedger: 1000 } }) }) as never;
const commit = (ledger: number, txHash: string) => ({ ledger, txHash, ledgerClosedAt: "2026-12-27T20:00:00Z" });

test("it tells the numbers with the ledger they were seen in, and the newest commit of this table alone", async () => {
  const getEvents = mock.fn(async (_: unknown) => ({ events: [commit(990, "aa"), commit(996, "bb")] }));
  const kept = await readKept(flyby, HOME, table({ numbers: [17, 0], round: 9n, digest: new Uint8Array(32).fill(171), spins: 2n, staked: 3n, paid: 4n, bank: 5n, owed: 6n }), { getEvents } as unknown as rpc.Server);
  assert.deepEqual([kept.ledger, kept.numbers, kept.round, kept.commit?.tx, kept.commit?.ledger], [1000, [17, 0], 9, "bb", 996]);
  assert.equal(kept.digest, "ab".repeat(32));
  assert.deepEqual([kept.spins, kept.staked, kept.paid, kept.bank, kept.owed], [2n, 3n, 4n, 5n, 6n]);
  const { filters, startLedger } = getEvents.mock.calls[0]!.arguments[0] as { filters: { contractIds: string[]; topics: string[][] }[]; startLedger: number };
  assert.equal(startLedger, 820);
  // A Stellar that has just begun has no ledger before the first.
  await lateCommits((flyby as { status: never }).status, HOME, 100, { getEvents } as unknown as rpc.Server);
  assert.equal((getEvents.mock.calls.at(-1)!.arguments[0] as { startLedger: number }).startLedger, 1);
  assert.deepEqual(filters[0]!.contractIds, [contract(3)]);
  assert.equal(filters[0]!.topics[0]!.length, 3);
});

test("the newest commit is found also behind more than one answer of Stellar's", async () => {
  const all = Array.from({ length: 450 }, (_, i) => commit(900 + Math.floor(i / 5), `tx${i}`));
  const getEvents = async ({ cursor = "0", limit }: { cursor?: string; limit: number }) => ({ events: all.slice(Number(cursor), Number(cursor) + limit), cursor: String(Number(cursor) + limit) });
  const found = await lateCommits((flyby as { status: never }).status, HOME, 1000, { getEvents } as unknown as rpc.Server);
  assert.deepEqual(found.map(({ tx }) => tx), all.map(({ txHash }) => txHash));
});

test("the numbers are there also without a commit, or without an answer about it", async (t) => {
  t.mock.method(console, "warn", () => {});
  const none = { getEvents: async () => ({ events: [] }) } as unknown as rpc.Server;
  assert.equal((await readKept(flyby, HOME, table({ numbers: [5], round: 1n, digest: new Uint8Array(32) }), none)).commit, undefined);
  const silent = { getEvents: async () => { throw new Error("busy"); } } as unknown as rpc.Server;
  assert.deepEqual((await readKept(flyby, HOME, table({ numbers: [5], round: 1n, digest: new Uint8Array(32) }), silent)).numbers, [5]);
  assert.deepEqual((await readKept(flyby, HOME, table(undefined), none)).numbers, []);
});

test("a record from before the table counted what it owes is read without those two amounts", async () => {
  // As the table that was live on 28 December 2026 answered.
  const old = `AAAAEQAAAAEAAAAGAAAADwAAAAZkaWdlc3QAAAAAAA0AAAAg4TX5DXoDKli4z3OQUqyAB8waI2fPy6RGGpeZ0Y7X0aEAAAAPAAAAB251bWJlcnMAAAAAEAAAAAEAAAAUAAAAAwAAABgAAAADAAAAIgAAAAMA
AAAHAAAAAwAAABIAAAADAAAAIAAAAAMAAAAdAAAAAwAAABIAAAADAAAACAAAAAMAAAAMAAAAAwAAABMAAAADAAAAHQAAAAMAAAAhAAAAAwAAAAwAAAADAAAAGwAAAAMAAAAQAAAAAwAAABYAAAADAAAAHAAAAAMAAAAG
AAAAAwAAAAgAAAADAAAAGQAAAA8AAAAEcGFpZAAAAAoAAAAAAAAAAAAAAAALUyuAAAAADwAAAAVyb3VuZAAAAAAAAAUAAAAABfST/QAAAA8AAAAFc3BpbnMAAAAAAAAFAAAAAAAABOEAAAAPAAAABnN0YWtlZAAAAAAA
CgAAAAAAAAAAAAAAAAV7zwA=`.replace(/\n/g, "");
  const none = { getEvents: async () => ({ events: [] }) } as unknown as rpc.Server;
  const kept = await readKept(flyby, HOME, table(undefined, xdr.ScVal.fromXdr(old, "base64")), none);
  assert.deepEqual([kept.round, kept.numbers.length, kept.numbers[0], kept.spins, kept.staked, kept.paid], [99914749, 20, 24, 1249n, 92_000_000n, 190_000_000n]);
  assert.match(kept.digest!, /^e135f90d/);
  assert.deepEqual([kept.bank, kept.owed], [undefined, undefined]);
});

/** A commit as the hub takes it, with one state for each of `rounds`. */
function carrying(...rounds: number[]) {
  const commits = rounds.map((round) => {
    const state = new Uint8Array(100).fill(round % 256, 68);
    new DataView(state.buffer).setBigUint64(8, BigInt(round));
    return { after: 1n, state };
  });
  const call = new Contract(contract(3)).call("commit", nativeToScVal(7), nativeToScVal(HOME), nativeToScVal(commits), nativeToScVal([]), nativeToScVal([]));
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), { fee: "100", networkPassphrase: "Test" }).addOperation(call).setTimeout(0).build();
  return { status: "SUCCESS", envelopeXdr: tx.toEnvelope() };
}

test("an older round is found in the commit that brought it, with as few reads as that takes", async () => {
  const at = (round: number, after = 6000) => new Date(closes(round) + after).toISOString();
  const sent: Record<string, ReturnType<typeof carrying>> = { a: carrying(100), b: carrying(101), c: carrying(102, 103), d: carrying(105) };
  const events = [100, 101, 103, 105].map((round, i) => ({ ledger: 990 + i, txHash: "abcd"[i], ledgerClosedAt: at(round) }));
  const getTransaction = mock.fn(async (tx: string) => sent[tx]);
  /** When the oldest ledger that is looked through closed. */
  let since: number | undefined = closes(90);
  const from = new Set<number>();
  const getEvents = async ({ filters, startLedger }: { filters: object[]; startLedger: number }) => {
    from.add(startLedger);
    return { events: filters.length ? events : since === undefined ? [] : [{ ledgerClosedAt: new Date(since).toISOString() }] };
  };
  const server = { getEvents, getLatestLedger: async () => ({ sequence: 1000 }), getTransaction } as never;
  const find = async (round: number) => {
    getTransaction.mock.resetCalls();
    const found = await readOlder(flyby, HOME, round, server);
    return [typeof found === "object" ? [found.commit.tx, found.commit.ledger, found.round, found.digest.slice(0, 4)] : found, getTransaction.mock.callCount()];
  };
  assert.deepEqual(await find(101), [["b", 991, 101, "6565"], 1]);
  assert.deepEqual(await find(103), [["c", 992, 103, "6767"], 1]);
  assert.deepEqual(await find(102), [["c", 992, 102, "6666"], 1]);
  assert.deepEqual(await find(104), ["none", 1]);
  // The first commit there is has a newer round. Whether there was another before it depends on how far back the ledgers go.
  assert.deepEqual(await find(99), ["none", 1]);
  since = closes(99);
  assert.deepEqual(await find(99), ["old", 1]);
  // Its own commit can seem to be up to ten seconds older than the round.
  since = closes(99) - 10_000;
  assert.deepEqual(await find(99), ["old", 1]);
  since = closes(99) - 10_001;
  assert.deepEqual(await find(99), ["none", 1]);
  since = undefined;
  assert.deepEqual(await find(99), ["old", 1]);
  assert.deepEqual([...from], [820], "the commits and the time are of the same ledgers");
  // Nobody played since, and there were no more commits.
  since = closes(90);
  assert.deepEqual(await find(106), [undefined, 0]);
  since = closes(107);
  assert.deepEqual(await find(106), ["old", 0]);
  events.length = 0;
  assert.deepEqual(await find(101), ["old", 0]);
  since = closes(90);
  assert.deepEqual(await find(101), [undefined, 0]);
  events.push({ ledger: 991, txHash: "b", ledgerClosedAt: at(101) });
  sent.b = { status: "NOT_FOUND" } as never;
  await assert.rejects(readOlder(flyby, HOME, 101, server), /does not know the commit b/);
});
