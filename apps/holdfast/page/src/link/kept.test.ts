import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeToScVal } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { ASK_MS, BACK, GIVE_UP_MS } from "./kept.ts";

const key = (n: number) => new Uint8Array(32).fill(n);
type Row = [n: number, wins: number];
type Record = { state: Uint8Array; delegation: bigint; commits: bigint };
interface Event { tx: string; delegation: bigint; number: bigint; ledger: number }
const stellar = vi.hoisted(() => ({ record: undefined as unknown, rows: [] as { player: Uint8Array; score: number }[], events: undefined as unknown, reads: 0, asks: [] as object[], onAsk: () => {} }));
vi.mock("@flyby/sdk", () => ({
  readOptions: () => ({}),
  openHub: () => ({
    record: async ({ app, key }: { app: string; key: Uint8Array }) => {
      expect([app, new TextDecoder().decode(key)]).toEqual(["C", "room"]);
      stellar.reads++;
      return { result: stellar.record };
    },
    spec: { eventTopicFilter: () => [] },
  }),
  openRpc: () => ({
    getHealth: async () => ({ oldestLedger: 1000, latestLedger: 50_000 }),
    getEvents: async (ask: { startLedger?: number; cursor?: string; limit: number }) => {
      stellar.asks.push(ask);
      stellar.onAsk();
      if (!stellar.events) throw new Error("busy");
      const all = stellar.events as Event[];
      const from = ask.cursor ? Number(ask.cursor) : all.filter(({ ledger }) => ledger < ask.startLedger!).length;
      // One question goes no further than this many ledgers.
      const events = all.slice(from, from + ask.limit).filter(({ ledger }) => !ask.startLedger || ledger < ask.startLedger + 10_000).map(({ tx, ledger: _, ...value }) => ({
        txHash: tx,
        value: nativeToScVal(value, { type: { delegation: ["symbol", "u64"], number: ["symbol", "u64"] } }),
      }));
      return { events, cursor: `${from + events.length}` };
    },
  }),
}));
vi.mock("@flyby/sdk/bindings/stellar/standings/index.js", () => ({
  Client: class {
    standings = async () => ({ result: { unwrap: () => stellar.rows } });
  },
}));
const flyby = { status: { network: {}, hub: "H", operator: 1 } } as never;
/** The hub's record after commit `number`, somewhere in a longer buffer as an answer's bytes can be. */
const record = (number: number, ...rows: Row[]): Record => {
  const state = new Uint8Array(rows.length * 36 + 5).subarray(5);
  rows.forEach(([n, wins], i) => {
    state.set(key(n), i * 36);
    new DataView(state.buffer).setUint32(5 + i * 36 + 32, wins);
  });
  return { state, delegation: 7n, commits: BigInt(number) };
};
const event = (tx: string, number: number, delegation = 7n, ledger = 49_990): Event => ({ tx, delegation, number: BigInt(number), ledger });
const read = async () => {
  const { best, tx } = await readKept(flyby, "C");
  return { best, tx: await tx() };
};
const row = (n: number, wins: number) => ({ name: toBase58(key(n)), wins });
let landed: typeof import("./kept.ts").landed, readKept: typeof import("./kept.ts").readKept;
beforeEach(async () => {
  // Each has a page of its own, as one remembers what it found.
  vi.resetModules();
  ({ landed, readKept } = await import("./kept.ts"));
  vi.useFakeTimers();
  Object.assign(stellar, { record: undefined, rows: [], events: undefined, reads: 0, asks: [], onAsk: () => {} });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("has the winners also without word of the commit, and before the first one", async () => {
  stellar.record = record(3, [1, 300], [2, 1]);
  const best = [row(1, 300), row(2, 1)];
  expect(await read()).toEqual({ best, tx: undefined });
  stellar.events = [event("aa", 3)];
  expect(await read()).toEqual({ best, tx: "aa" });
  stellar.record = record(0);
  expect(await read()).toEqual({ best: [], tx: undefined });
});

it("has the winners of a contract that no session has, from the contract", async () => {
  stellar.rows = [{ player: key(1), score: 4 }];
  stellar.events = [event("aa", 3)];
  expect(await read()).toEqual({ best: [row(1, 4)], tx: undefined });
});

it("the transaction is the one that brought these very rows", async () => {
  stellar.record = record(3, [1, 4]);
  // One of an earlier session, and a win that lands between the two questions.
  stellar.events = [event("earlier", 3, 6n), event("own", 3)];
  stellar.onAsk = () => {
    stellar.record = record(4, [1, 5]);
    stellar.events = [event("earlier", 3, 6n), event("own", 3), event("next", 4)];
  };
  expect(await read()).toEqual({ best: [row(1, 4)], tx: "own" });
  // A server that is behind does not know it yet.
  stellar.onAsk = () => (stellar.events = [event("own", 3)]);
  expect(await read()).toEqual({ best: [row(1, 5)], tx: undefined });
});

it("finds the commit behind more events than one answer holds", async () => {
  stellar.record = record(2500, [1, 4]);
  stellar.events = Array.from({ length: 2500 }, (_, n) => event(`tx ${n + 1}`, n + 1));
  expect((await read()).tx).toBe("tx 2500");
  expect(stellar.asks).toMatchObject([{ startLedger: 50_000 - BACK }, { cursor: "1000" }, { cursor: "2000" }]);
  // With a cursor Stellar takes no ledger.
  expect(stellar.asks[1]).not.toHaveProperty("startLedger");
});

it("finds a commit from days ago, and looks no further back than Stellar's server does", async () => {
  stellar.record = record(3, [1, 4]);
  stellar.events = [event("own", 3, 7n, 50_000 - 3 * BACK - 1)];
  expect((await read()).tx).toBe("own");
  expect(stellar.asks).toHaveLength(4);
  stellar.asks = [];
  stellar.events = [];
  stellar.record = record(4, [1, 5]);
  expect((await read()).tx).toBe(undefined);
  expect(stellar.asks.at(-1)).toMatchObject({ startLedger: 1000 });
  expect(stellar.asks).toHaveLength(Math.ceil(49_000 / BACK));
  // Whoever waits for a new one is not kept by all the old ones.
  stellar.asks = [];
  expect(await (await readKept(flyby, "C")).tx(true)).toBe(undefined);
  expect(stellar.asks).toHaveLength(1);
});

it("goes on with the search where an error or a late answer left it, and then asks only for what is new", async () => {
  stellar.record = record(77, [1, 4]);
  stellar.events = [event("old", 77, 7n, 50_000 - 3 * BACK - 1)];
  const all = stellar.events;
  stellar.onAsk = () => {
    if (stellar.asks.length === 3) stellar.events = undefined;
  };
  expect((await read()).tx).toBe(undefined);
  expect(stellar.asks).toHaveLength(3);
  Object.assign(stellar, { events: all, asks: [], onAsk: () => {} });
  expect((await read()).tx).toBe("old");
  // What came since, the window that failed, and the one that has it.
  const from = stellar.asks.map((ask) => (ask as { startLedger: number }).startLedger);
  expect(from).toEqual([50_000, 50_000 - 3 * BACK, 50_000 - 4 * BACK]);
  stellar.asks = [];
  expect((await read()).tx).toBe("old");
  expect(stellar.asks).toHaveLength(0);
});

it("finds a commit that the server had yet to hear of, without looking through everything again", async () => {
  stellar.record = record(78, [1, 4]);
  stellar.events = [];
  expect((await read()).tx).toBe(undefined);
  stellar.asks = [];
  stellar.events = [event("late", 78, 7n, 50_001)];
  expect((await read()).tx).toBe("late");
  expect(stellar.asks).toHaveLength(1);
});

it("a win's transaction is told once the table has the win, and is never that of the round before", async () => {
  let tx: string | undefined | null = null;
  void landed(flyby, "C", { name: toBase58(key(1)), wins: 4 }, () => false).then((one) => (tx = one));
  stellar.record = record(1, [1, 3]);
  stellar.events = [event("before", 1)];
  await vi.advanceTimersByTimeAsync(2 * ASK_MS);
  expect(tx).toBe(null);
  // The table is newer than what the server behind the commits knows.
  stellar.record = record(2, [1, 4]);
  await vi.advanceTimersByTimeAsync(ASK_MS);
  expect(tx).toBe(null);
  stellar.events = [event("before", 1), event("its own", 2)];
  await vi.advanceTimersByTimeAsync(ASK_MS);
  expect(tx).toBe("its own");
});

it("a win is looked for no longer than a minute, and not once nobody waits for it", async () => {
  let done = 0;
  const win = { name: "a", wins: 1 };
  void landed(flyby, "C", win, () => false).then(() => done++);
  await vi.advanceTimersByTimeAsync(GIVE_UP_MS + ASK_MS);
  expect([done, stellar.reads]).toEqual([1, GIVE_UP_MS / ASK_MS]);
  void landed(flyby, "C", win, () => true).then(() => done++);
  await vi.advanceTimersByTimeAsync(ASK_MS);
  expect([done, stellar.reads]).toEqual([2, GIVE_UP_MS / ASK_MS]);
});
