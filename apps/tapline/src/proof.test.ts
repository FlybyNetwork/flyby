import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { type Flyby, NETWORKS } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { nativeToScVal, StrKey } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";
import { check, hashOf } from "./proof.ts";

const HOME = StrKey.encodeContract(Buffer.alloc(32, 7));
const feed = new Uint8Array(32).fill(9) as ContractAddress;
const HEIGHT = 1_000_000_000n;
const COLUMN = 340_000_000;
const START = COLUMN * 5;
const ROW = 6000;
const FAR = 5990n * HEIGHT;
const flyby = { client: {}, status: { network: NETWORKS.local } } as unknown as Flyby;

/** A feed that has these prices, and the usual one for any other second. */
function feeding(t: TestContext, prices: Record<number, [bigint, bigint] | null> = {}) {
  t.mock.method(FlybyFeed.v0_1.range, "view", async ({ args: { from } }: { args: { from: bigint } }) => {
    const bar = prices[Number(from) - START];
    return { value: bar === null ? null : { low: bar?.[0] ?? FAR, high: bar?.[1] ?? FAR, complete: true } };
  });
}
const bars = (from: number, until: number, prices: Record<number, [bigint, bigint] | null> = {}) =>
  Array.from({ length: until - from }, (_, i) => {
    const bar = prices[from + i];
    return bar === null ? { low: 0n, high: 0n } : { low: bar?.[0] ?? FAR, high: bar?.[1] ?? FAR };
  });
/** Seconds are counted from the column's start. */
const accepted = async (tx: string, from: number, until: number, prices = {}) => ({
  txHash: tx, ledger: NEWEST,
  value: nativeToScVal({ from: BigInt(START + from), until: BigInt(START + until), prices: Buffer.from(await hashOf(bars(from, until, prices)), "hex") }),
});
const NEWEST = 200_000;
const OLDEST = 80_000;
interface Chain {
  /** Between two ledgers. */
  seconds?: number;
  /** Every how many ledgers something happens on Stellar at all. */
  busy?: number;
}
/** Stellar that long after the bet's last second. It gives the market's events one page after another. */
const look = (pages: { txHash: string; ledger?: number }[][], after = 60, { seconds = 5, busy = 1 }: Chain = {}) => {
  const now = START + 5 + after;
  const closes = (ledger: number) => now - (NEWEST - ledger) * seconds;
  const asked: number[] = [];
  let [page, start] = [0, 0];
  const server = {
    getHealth: async () => ({ latestLedger: NEWEST, oldestLedger: OLDEST, latestLedgerCloseTime: String(now) }),
    getEvents: async ({ filters, startLedger, limit }: { filters: object[]; startLedger?: number; limit: number }) => {
      if (startLedger !== undefined && (startLedger < OLDEST + 2 || startLedger > NEWEST)) throw new Error("startLedger must be within the ledger range");
      if (!filters.length) {
        asked.push(startLedger!);
        assert.equal(limit, 1);
        const ledger = Math.ceil(startLedger! / busy) * busy;
        return { events: ledger > NEWEST ? [] : [{ ledger, ledgerClosedAt: new Date(closes(ledger) * 1000).toISOString() }], cursor: "", latestLedger: NEWEST };
      }
      start = startLedger ?? start;
      const events = (pages[page++] ?? []).filter(({ ledger = NEWEST }) => ledger >= start);
      return { events, cursor: `${(BigInt(page === pages.length ? NEWEST : NEWEST - 100 + page) << 32n).toString()}-1`, latestLedger: NEWEST };
    },
  } as unknown as NonNullable<Parameters<typeof check>[3]>;
  return Object.assign(check(flyby, { feed, home: HOME }, { column: COLUMN, row: ROW, height: Number(HEIGHT) }, server), { asked, closes, start: () => start });
};

test("the hash is of each second's lowest and highest price, eight bytes each", async () => {
  const bytes = Buffer.alloc(32);
  [1n, 2n, 0n, 2n ** 63n].forEach((n, i) => bytes.writeBigUInt64BE(n, i * 8));
  assert.equal(await hashOf([{ low: 1n, high: 2n }, { low: 0n, high: 2n ** 63n }]), createHash("sha256").update(bytes).digest("hex"));
});

test("a touched square leads to the transaction that has its prices", async (t) => {
  const prices = { 3: [FAR, BigInt(ROW) * HEIGHT] as [bigint, bigint], 4: null };
  feeding(t, prices);
  const found = await look([[await accepted("early", -90, -30)], [], [await accepted("mine", -30, 40, prices), await accepted("later", 40, 100)]]);
  assert.equal(found.end, "won");
  assert.deepEqual(found.commits.map(({ tx, isSame }) => [tx, isSame]), [["mine", true]]);
  assert.deepEqual([found.isWhole, found.isSoon], [true, false]);
  assert.equal(found.bars[4]!.high, 0n);
});

test("a price that was changed after the commit is found out, in either of the two that a column can be in", async (t) => {
  const commits = [await accepted("first", -30, 2), await accepted("second", 2, 60)];
  feeding(t, { 3: [FAR, FAR + 1n] });
  const found = await look([commits]);
  assert.equal(found.end, "lost");
  assert.deepEqual(found.commits.map(({ tx, isSame }) => [tx, isSame]), [["first", true], ["second", false]]);
  assert.equal(found.isWhole, true);
});

test("prices that Stellar has none or half of are not called checked", async (t) => {
  feeding(t);
  const none = await look([[], []]);
  assert.deepEqual([none.commits.length, none.isWhole, none.isSoon], [0, false, true]);
  const half = await look([[await accepted("half", -30, 2)]], 3600);
  assert.deepEqual([half.commits.length, half.isWhole, half.isSoon], [1, false, false]);
});

test("prices that one report missed are looked for in the next ones, as far as those can reach back", async (t) => {
  feeding(t);
  // The report before was refused, and the record was handed back a moment after the next.
  const [after, release, late] = [await accepted("after", 40, 100), await accepted("release", -19, 101), await accepted("late", 101, 126)];
  const found = await look([[after], [release, late]], 3600);
  assert.deepEqual([found.isWhole, found.commits.map(({ tx }) => tx)], [true, ["release"]]);
  const none = await look([[after, late, release]], 3600);
  assert.equal(none.isWhole, false, "none after that can have them");
});

test("the player's own clock changes nothing, an hour late or early", async (t) => {
  feeding(t);
  const clock = t.mock.method(Date, "now");
  for (const off of [-3600, 0, 3600]) {
    clock.mock.mockImplementation(() => (START + 65 + off) * 1000);
    const half = look([[await accepted("half", -30, 2)]]);
    assert.deepEqual([(await half).commits.length, (await half).isSoon], [1, true], `${off} seconds off`);
    assert.ok(half.closes(half.start()) < START - 30);
    assert.equal((await look([[], []], 3600)).isSoon, false);
  }
});

test("the search begins before the bet, however often ledgers close and however little happens in them", async (t) => {
  feeding(t);
  for (const seconds of [0.5, 1, 5, 6]) for (const busy of [1, 300]) for (const after of [70, 200, 600, 3600, 40_000]) {
    const name = `${seconds} s, each ${busy}, ${after} s ago`;
    // Told a minute after the bet, and later prices each minute from then on.
    const ledgerAt = (second: number) => NEWEST - Math.floor((after - second) / seconds);
    const found = look([[{ ...(await accepted("mine", -30, 40)), ledger: ledgerAt(60) }, { ...(await accepted("later", 40, 100)), ledger: ledgerAt(65) }]], after, { seconds, busy });
    assert.deepEqual([(await found).commits.map(({ tx }) => tx), (await found).isWhole], [["mine"], true], name);
    assert.ok(found.asked.length <= 8, `${name}: ${found.asked.length} reads`);
    if (busy === 1) assert.ok(found.asked.length <= 3 && START - found.closes(found.start()) < 60 + 0.3 * after + 300, `${name}: not far too early`);
  }
});

test("prices that the session has let go of are not called changed", async (t) => {
  const WEEK = 604_800;
  const verdict = async (after: number, gone: Record<number, null>) => {
    feeding(t, gone);
    const { end, commits } = await look([[await accepted("mine", -30, 40)]], after);
    return [end, commits[0]!.isSame, commits[0]!.isOld];
  };
  const first = { [-30]: null, [-29]: null };
  assert.deepEqual(await verdict(WEEK - 30, first), ["lost", false, true], "two seconds of the transaction's, none of the bet's");
  assert.deepEqual(await verdict(WEEK - 30, {}), ["lost", true, false]);
  assert.deepEqual(await verdict(WEEK, { ...first, 0: null, 1: null }), [undefined, false, true], "some of the bet's");
  assert.deepEqual(await verdict(WEEK - 3600, first), ["lost", false, false], "too early for that");
});

test("a bet from near the end of what Stellar keeps is still looked for", async (t) => {
  feeding(t);
  const found = await look([[await accepted("mine", -30, 40)]], 7 * 86_400);
  assert.equal(found.isWhole, true);
});

test("a session without the bet's prices gives no verdict, unless Stellar has the hash of none", async (t) => {
  const none = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [i - 100, null]));
  feeding(t, none);
  for (const pages of [[[], []], [[await accepted("other", -30, 40)]]]) assert.equal((await look(pages, 3600)).end, undefined);
  assert.equal((await look([[await accepted("none", -30, 40, none)]])).end, "back");
});
