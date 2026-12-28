import assert from "node:assert/strict";
import { test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { ago, ledgerSeconds, readKept, roundsOf, rowsOf } from "./kept.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n) as never);
const flyby = { status: { hub: contract(3), operator: 7, network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" } } } as never;
const round = { number: 9n, start: 4_857_278_000_000n, end: 4_857_395_000_000n, up: 5n, down: 5n, outcome: 0 };
const market = { played: 1_029n, ups: 512n, downs: 510n, held: 40n * TOKEN + 9n, owed: 40n * TOKEN, rounds: [round] };
const home = (now: object | undefined) => ({ market: async () => ({ result: { unwrap: () => now }, simulation: { latestLedger: 1000 } }) }) as never;

test("the page tells the market as Stellar has it, also without word of the commit", async (t) => {
  t.mock.method(console, "warn", () => {});
  const events = [{ ledger: 990, txHash: "aa", ledgerClosedAt: "2026-12-27T20:00:00Z" }];
  const kept = await readKept(flyby, contract(4), home(market), { getEvents: async () => ({ events }) } as never);
  assert.deepEqual([kept.market?.played, kept.commit?.tx], [1_029n, "aa"]);
  const silent = { getEvents: async () => { throw new Error("busy"); } } as never;
  assert.deepEqual(await readKept(flyby, contract(4), home(market), silent), { market, commit: undefined });
  assert.deepEqual(await readKept(flyby, contract(4), home(undefined), silent), { market: undefined, commit: undefined });
});

test("it shows the counts, the money, and every round that is kept with both prices", () => {
  assert.deepEqual(rowsOf(market as never), ["1,029, 512 up and 510 down", "40 / 40 XLM"]);
  const rounds = [round, { ...round, number: 8n, start: 0n, outcome: 2 }];
  assert.deepEqual(roundsOf({ ...market, rounds } as never, (n) => `round ${n}`), ["round 9: up, $48,572.78 to $48,573.95", "round 8: given back"]);
});

test("a ledger's time is measured, and not told if it cannot be", async () => {
  const answers = (latestLedger: number, latestLedgerCloseTime: unknown) => ({ getTransaction: async () => ({ latestLedger, oldestLedger: 100, latestLedgerCloseTime, oldestLedgerCloseTime: "1000" }) }) as never;
  assert.equal(await ledgerSeconds({} as never, answers(300, "2000")), 5);
  assert.equal(await ledgerSeconds({} as never, answers(100, "1000")), undefined);
  assert.equal(await ledgerSeconds({} as never, answers(300, undefined)), undefined);
});

test("the time since a save is told in one unit", () => {
  assert.deepEqual([-2, 41, 90, 600, 7200].map((s) => ago(s * 1000)), ["0 s ago", "41 s ago", "2 min ago", "10 min ago", "2 h ago"]);
});
