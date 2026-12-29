import assert from "node:assert/strict";
import { test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { ago, betsOf, readKept, rowsOf } from "./kept.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n) as never);
const flyby = { status: { hub: contract(3), operator: 7, network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" } } } as never;
const bet = { id: 9n, ends: 1_798_500_000_000n, up: true, stake: 5n * TOKEN, start: 4_857_278_000_000n, end: 4_857_395_000_000n, paid: 10n * TOKEN };
const market = { bets: 1_029n, won: 512n, lost: 410n, held: 1040n * TOKEN + 9n, owed: 40n * TOKEN, latest: [bet], checked: { bets: 1_020n, price: 0n, at: 0n } };
const home = (now: object | undefined) => ({ market: async () => ({ result: now, simulation: { latestLedger: 1000 } }) }) as never;

test("the page tells the market as Stellar has it, also without word of the commit", async (t) => {
  t.mock.method(console, "warn", () => {});
  const events = [{ ledger: 990, txHash: "aa", ledgerClosedAt: "2026-12-27T20:00:00Z" }];
  const kept = await readKept(flyby, contract(4), home(market), { getEvents: async () => ({ events }) } as never);
  assert.deepEqual([kept.market?.bets, kept.commit?.tx], [1_029n, "aa"]);
  const silent = { getEvents: async () => { throw new Error("busy"); } } as never;
  assert.deepEqual(await readKept(flyby, contract(4), home(market), silent), { market, commit: undefined });
  assert.deepEqual(await readKept(flyby, contract(4), home(undefined), silent), { market: undefined, commit: undefined });
});

test("it shows the counts, the money, and every bet that is kept with both prices", () => {
  assert.deepEqual(rowsOf(market as never), ["1,029, 512 won and 410 lost", "1,040 / 40 XLM", "1,020 of 1,029 bets"]);
  const latest = [bet, { ...bet, up: false, paid: 0n }, { ...bet, end: bet.start, paid: bet.stake }, { ...bet, end: 0n, paid: bet.stake }];
  assert.deepEqual(betsOf({ ...market, latest } as never).map((text) => text.slice(text.indexOf(" ") + 1)), [
    "5 on up, $48,572.78 to $48,573.95, won", "5 on down, $48,572.78 to $48,573.95, lost", "5 on up, $48,572.78 to $48,572.78, returned", "5 on up, $48,572.78, returned",
  ]);
});

test("the time since a save is told in one unit", () => {
  assert.deepEqual([-2, 41, 90, 600, 7200].map((s) => ago(s * 1000)), ["0 s ago", "41 s ago", "2 min ago", "10 min ago", "2 h ago"]);
});
