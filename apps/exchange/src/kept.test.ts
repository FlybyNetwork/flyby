import assert from "node:assert/strict";
import { test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { agoOf, readKept, rowsOf } from "./kept.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n) as never);
const flyby = { status: { hub: contract(3), operator: 7, network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" } } } as never;
const market = {
  at: 1_000n, from: 940n, trades: 1_253n, last_at: 990n, last: 1_143_000n, high: 0n, low: 0n, volume: 0n, bid: 0n, ask: 0n,
  base_held: 40_012_9999999n, base_owed: 40_000_0000000n, quote_held: 1_0000000n, quote_owed: 0n,
};
const home = (now: object | undefined) => ({ market: async () => ({ result: { unwrap: () => now }, simulation: { latestLedger: 1000 } }) }) as never;

test("the page tells the market as Stellar has it, also without word of the commit", async (t) => {
  t.mock.method(console, "warn", () => {});
  const events = [{ ledger: 990, txHash: "aa", ledgerClosedAt: "2026-12-27T20:00:00Z" }];
  const kept = await readKept(flyby, contract(4), home(market), { getEvents: async () => ({ events }) } as never);
  assert.deepEqual([kept.market?.trades, kept.commit?.tx], [1_253n, "aa"]);
  const silent = { getEvents: async () => { throw new Error("busy"); } } as never;
  assert.deepEqual(await readKept(flyby, contract(4), home(market), silent), { market, commit: undefined });
  assert.deepEqual(await readKept(flyby, contract(4), home(undefined), silent), { market: undefined, commit: undefined });
});

test("the commit is the one that brought the market as it was read, not one that came just after", async () => {
  const at = (ledger: number, txHash: string) => ({ ledger, txHash, ledgerClosedAt: "2026-12-27T20:00:00Z" });
  const server = { getEvents: async () => ({ events: [at(980, "aa"), at(1000, "bb"), at(1001, "cc")] }) } as never;
  assert.equal((await readKept(flyby, contract(4), home(market), server)).commit?.tx, "bb");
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
