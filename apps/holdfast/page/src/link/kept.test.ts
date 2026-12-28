import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toBase58 } from "@thruputchain/client";
import { ASK_MS, GIVE_UP_MS, landed, readKept } from "./kept.ts";

const key = (n: number) => new Uint8Array(32).fill(n);
const stellar = vi.hoisted(() => ({ rows: [] as { player: Uint8Array; score: number }[], asked: 0, commit: undefined as { tx: string; ledger: number; at: Date } | undefined }));
vi.mock("@flyby/sdk", () => ({ readOptions: () => ({}) }));
vi.mock("@flyby/sdk/bindings/stellar/standings/index.js", () => ({
  Client: class {
    async standings() {
      stellar.asked++;
      return { result: { unwrap: () => stellar.rows }, simulation: { latestLedger: 1000 } };
    }
  },
}));
vi.mock("../../../../commits.ts", () => ({
  newestCommit: async (_: unknown, home: string, ledger: number, __: unknown, back: number) => {
    expect([home, ledger, back]).toEqual(["C", 1000, 9000]);
    if (!stellar.commit) throw new Error("busy");
    return stellar.commit;
  },
}));
const flyby = { status: { network: {} } } as never;
const ended = Date.parse("2026-12-28T12:00:00Z");
const commit = (tx: string, seconds: number) => ({ tx, ledger: 990, at: new Date(ended + seconds * 1000) });
beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(stellar, { rows: [], asked: 0, commit: undefined });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("has the winners also without word of the commit", async () => {
  stellar.rows = [{ player: key(1), score: 4 }];
  const best = [{ name: toBase58(key(1)), wins: 4 }];
  const read = async () => {
    const { best, commit } = await readKept(flyby, "C");
    return { best, commit: await commit };
  };
  expect(await read()).toEqual({ best, commit: undefined });
  stellar.commit = commit("aa", 3);
  expect(await read()).toEqual({ best, commit: stellar.commit });
});

it("a win's transaction is told once the table has the win, and is never that of the round before", async () => {
  let tx: string | undefined | null = null;
  void landed(flyby, "C", { name: toBase58(key(1)), wins: 4, ended }, () => false).then((one) => (tx = one));
  stellar.rows = [{ player: key(1), score: 3 }];
  stellar.commit = commit("before", -60);
  await vi.advanceTimersByTimeAsync(2 * ASK_MS);
  expect(tx).toBe(null);
  // The table is newer than what the server behind the commits knows.
  stellar.rows = [{ player: key(1), score: 4 }];
  await vi.advanceTimersByTimeAsync(ASK_MS);
  expect(tx).toBe(null);
  // A ledger's time can be from just before the round's end.
  stellar.commit = commit("its own", -2);
  await vi.advanceTimersByTimeAsync(ASK_MS);
  expect(tx).toBe("its own");
});

it("a win is looked for no longer than a minute, and not once nobody waits for it", async () => {
  let done = 0;
  const win = { name: "a", wins: 1, ended };
  void landed(flyby, "C", win, () => false).then(() => done++);
  await vi.advanceTimersByTimeAsync(GIVE_UP_MS + ASK_MS);
  expect([done, stellar.asked]).toEqual([1, GIVE_UP_MS / ASK_MS]);
  void landed(flyby, "C", win, () => true).then(() => done++);
  await vi.advanceTimersByTimeAsync(ASK_MS);
  expect([done, stellar.asked]).toEqual([2, GIVE_UP_MS / ASK_MS]);
});
