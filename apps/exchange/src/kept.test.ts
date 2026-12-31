import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { agoOf, type Kept, readKept, rowsOf } from "./kept.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n) as never);
const flyby = { status: { hub: contract(3), operator: 7, network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" } } } as never;
const market = {
  at: 1_000n, from: 940n, trades: 1_253n, last_at: 990n, last: 1_143_000n, high: 0n, low: 0n, volume: 0n, bid: 0n, ask: 0n,
  base_held: 40_012_9999999n, base_owed: 40_000_0000000n, quote_held: 1_0000000n, quote_owed: 0n,
};
const home = (now: object | undefined, latestLedger = 1000) => ({ market: async () => ({ result: { unwrap: () => now }, simulation: { latestLedger } }) }) as never;

const at = (ledger: number, txHash: string) => ({ ledger, txHash, ledgerClosedAt: "2026-12-27T20:00:00Z" });
/** A server of Stellar that has the ledgers up to `latestLedger`. */
const server = (latestLedger: number, ...events: object[]) => ({ getEvents: async () => ({ events, latestLedger }) }) as never;
const silent = { getEvents: async () => { throw new Error("busy"); } } as never;

test("the page tells the market as Stellar has it, also without word of the commit", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(Date, "now", () => 5);
  const kept = await readKept(flyby, contract(4), undefined, home(market), server(1000, at(990, "aa")));
  assert.deepEqual([kept.market?.trades, kept.commit?.tx, kept.ledger, kept.at], [1_253n, "aa", 1000, 5]);
  assert.deepEqual(await readKept(flyby, contract(4), undefined, home(market), silent), { market, commit: undefined, ledger: 1000, at: 5 });
  assert.deepEqual(await readKept(flyby, contract(4), undefined, home(undefined), silent), { market: undefined, commit: undefined, ledger: 1000, at: 5 });
});

test("the commit is the one that brought the market as it was read, and none if that isn't sure", async () => {
  const tx = async (from: never, shown?: Kept) => (await readKept(flyby, contract(4), shown, home(market), from)).commit?.tx;
  assert.equal(await tx(server(1001, at(980, "aa"), at(1000, "bb"), at(1001, "cc"))), "bb");
  // This server is a ledger behind the one that the market is from, so there may be a newer commit.
  assert.equal(await tx(server(999, at(980, "aa"))), undefined);
  // The one of the save before is not this one's.
  const before = { market: { ...market, at: 940n }, commit: { tx: "aa", ledger: 980, at: new Date() }, ledger: 981, at: 1 };
  assert.equal(await tx(server(999, at(980, "aa")), before), undefined);
});

test("what is shown never gets older, and is one read with its own ledger, time and commit", async () => {
  const shown: Kept = { market, commit: { tx: "aa", ledger: 990, at: new Date() }, ledger: 1000, at: 1 };
  const again = (now: object | undefined, ledger: number) => readKept(flyby, contract(4), shown, home(now, ledger), silent);
  assert.equal(await again({ ...market, at: 999n }, 1001), shown);
  assert.equal(await again(undefined, 1001), shown);
  assert.equal(await again(market, 999), shown);
  // The same save: its commit is known, so nobody is asked for it.
  const now = await again(market, 1003);
  assert.deepEqual([now.market, now.commit, now.ledger, now.at > 1], [market, shown.commit, 1003, true]);
});

test("a price is in dollars for an XLM, and what is held never reads as more than it is", () => {
  assert.deepEqual(rowsOf(market), ["0.11430", "1,253", "40,012 / 40,000", "1 / 0"]);
  assert.equal(rowsOf({ ...market, trades: 0n })[0], "None yet");
  const small = { ...market, base_held: 2_299999n, base_owed: 1n, quote_held: 999_9999999n, quote_owed: 1000_9900000n };
  assert.deepEqual(rowsOf(small).slice(2), ["0.22 / under 0.01", "999.99 / 1,000"]);
});

test("the time since a save is told in one unit", () => {
  assert.deepEqual([-2, 41, 90, 600, 7200].map(agoOf), ["0 s ago", "41 s ago", "2 min ago", "10 min ago", "2 h ago"]);
});
