import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Account, Contract, Keypair, StrKey, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { NETWORKS, openHub } from "@flyby/sdk";
import { Seen } from "../src/member.ts";
import { commitIn, Differs, OnStellar } from "../src/witness.ts";

const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
const [HUB, APP, TOKEN, FRIEND] = [contract(1), contract(2), contract(3), Keypair.random().publicKey()];
const hub = openHub(NETWORKS.testnet, HUB);
const FROM = Date.parse("2026-12-28T12:00:00Z");
const MINUTE = 60_000;

type Commit = { key: Buffer; delegation: bigint; after: bigint; number: bigint; state: Buffer; release: boolean };
const commit = (number: bigint, count: number): Commit =>
  ({ key: Buffer.from("k"), delegation: 7n, after: number - 1n, number, state: Buffer.from([count]), release: false });
const sent = (commits: Commit[], operator = 1, to = HUB) => new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), { fee: "100", networkPassphrase: NETWORKS.testnet.passphrase })
  .addOperation(new Contract(to).call("commit", ...hub.spec.funcArgsToScVals("commit", { operator, app: APP, commits, actions: [], signatures: [] }))).setTimeout(0).build();

/** What Stellar shows, a page of two events at a time, each in a ledger of its own. */
type Shown = { hash: string; at: number } & ({ tx: Transaction } | { out: bigint });
function shows(events: Shown[], { oldest = FROM - MINUTE, latest = FROM + 60 * MINUTE } = {}) {
  const latestLedger = events.length + 1;
  const place = (ledger: number) => `${(BigInt(ledger) << 32n) + 4096n}-0000000000`;
  return {
    getHealth: async () => ({ oldestLedger: 1 }),
    getEvents: async ({ cursor }: { cursor?: string }) => {
      const from = cursor ? Number(BigInt(cursor.split("-")[0]!) >> 32n) : 0;
      const page = events.slice(from, from + 2);
      return {
        events: page.map((e) => ({ txHash: e.hash, ledgerClosedAt: new Date(e.at).toISOString(), topic: [], value: e })),
        cursor: page.length ? place(from + page.length) : `${(BigInt(latestLedger + 1) << 32n) - 1n}-4294967295`,
        latestLedger, oldestLedgerCloseTime: String(oldest / 1000), latestLedgerCloseTime: String(latest / 1000),
      };
    },
    getTransaction: async (hash: string) => {
      const found = events.find((e) => e.hash === hash)!;
      return { status: "tx" in found ? "SUCCESS" : "NOT_FOUND", envelopeXdr: "tx" in found && found.tx.toEnvelope() };
    },
  };
}
const reader = (stellar: ReturnType<typeof shows>) => new OnStellar({
  options: hub.options, spec: hub.spec,
  parseEvent: (_: unknown, e: Shown) => "out" in e
    ? { name: "CashedOut", data: { token: TOKEN, player: Buffer.alloc(32, 9), to: FRIEND, total: e.out, amount: 1n } }
    : { name: "Committed", data: {} },
} as never, 1, stellar as never, FROM);

function engineSaid(t: { after: (done: () => void) => void }, commits: Commit[], exits: bigint[] = []) {
  const root = mkdtempSync(join(tmpdir(), "flyby-witness-"));
  const seen = new Seen(join(root, "seen.db"));
  t.after(() => {
    seen.close();
    rmSync(root, { recursive: true, force: true });
  });
  const say = (commits: Commit[], exits: bigint[]) => seen.add(seen.height + 1, {
    bundles: commits.map((c) => ({ app: APP, commits: [c], actions: [] })),
    exits: exits.map((total) => ({ token: TOKEN, player: Buffer.alloc(32, 9), to: FRIEND, total, amount: 1n })),
  });
  say(commits, exits);
  return { say, supports: seen.supports.bind(seen) };
}

test("a witness matches what the engine said, over pages and once it gets there", async (t) => {
  const { say, supports } = engineSaid(t, [commit(1n, 5)]);
  const on = reader(shows([
    { hash: "an earlier engine's", at: FROM - 1, tx: sent([commit(1n, 99)]) },
    { hash: "a", at: FROM + MINUTE, tx: sent([commit(1n, 5)]) },
    { hash: "b", at: FROM + 2 * MINUTE, tx: sent([commit(2n, 6), commit(3n, 7)]) },
    { hash: "c", at: FROM + 3 * MINUTE, out: 20n },
    { hash: "later", at: FROM + 11 * MINUTE, tx: sent([commit(4n, 99)]) },
  ]));
  assert.equal(await on.compare(supports, FROM + 2 * MINUTE), FROM + 2 * MINUTE);
  assert.deepEqual([on.commits, on.cashOuts, on.open(FROM + 2 * MINUTE)], [1, 0, 1]);
  say([commit(2n, 6), commit(3n, 7)], [20n]);
  await on.compare(supports, FROM + 10 * MINUTE);
  assert.deepEqual([on.commits, on.cashOuts, on.last?.hash, on.open(FROM + 10 * MINUTE)], [3, 1, "c", 0]);
  await assert.rejects(on.compare(supports, FROM + 12 * MINUTE), Differs);
});

test("a witness names a state, a commit and a cash-out that no block says", async (t) => {
  const { supports } = engineSaid(t, [commit(1n, 5)], [20n]);
  await assert.rejects(reader(shows([{ hash: "false", at: FROM + MINUTE, tx: sent([commit(1n, 6)]) }])).compare(supports, FROM + MINUTE),
    (e) => e instanceof Differs && /Transaction false took commit 1 of record 7, with the state 06/.test(e.message));
  for (const wrong of [{ tx: sent([commit(2n, 6)]) }, { out: 21n }]) {
    const on = reader(shows([{ hash: "made up", at: FROM + MINUTE, ...wrong }]));
    await on.compare(supports, FROM + 1.9 * MINUTE);
    await assert.rejects(on.compare(supports, FROM + 2 * MINUTE), (e) => e instanceof Differs && /made up/.test(e.message));
  }
});

test("a witness doesn't call it different when it can't tell", async (t) => {
  const { supports } = engineSaid(t, []);
  const isTrouble = (why: RegExp) => (e: unknown) => !(e instanceof Differs) && why.test((e as Error).message);
  const end = FROM + 10 * MINUTE;
  assert.equal(await reader(shows([], { latest: end - MINUTE })).compare(supports, end), end - MINUTE);
  await assert.rejects(reader(shows([], { oldest: FROM + MINUTE })).compare(supports, end), isTrouble(/knows nothing from before 2026-12-28 12:01:00 UTC/));
  const lost = shows([{ hash: "a", at: FROM + MINUTE, tx: sent([commit(1n, 5)]) }]);
  const { getTransaction } = lost;
  lost.getTransaction = async () => ({ status: "NOT_FOUND", envelopeXdr: false });
  const on = reader(lost);
  await assert.rejects(on.compare(supports, end), isTrouble(/does not show transaction a/));
  lost.getTransaction = getTransaction;
  await assert.rejects(on.compare(supports, end), Differs);
  // A busy server refuses some of a page. What it gave isn't asked for again.
  const busy = shows([1n, 2n].map((n) => ({ hash: `${n}`, at: FROM + Number(n), tx: sent([commit(n, 5)]) })));
  const asked: string[] = [];
  const { getTransaction: give } = busy;
  busy.getTransaction = async (hash) => {
    if (asked.push(hash) === 2) throw new Error("429");
    return give(hash);
  };
  const again = reader(busy);
  await assert.rejects(again.compare(supports, FROM + MINUTE), isTrouble(/429/));
  await again.compare(supports, FROM + MINUTE);
  assert.deepEqual(asked, ["1", "2", "2"]);
  assert.throws(() => commitIn(sent([], 2), HUB, 1), isTrouble(/another contract/));
  assert.throws(() => commitIn(sent([], 1, contract(5)), HUB, 1), isTrouble(/another contract/));
});
