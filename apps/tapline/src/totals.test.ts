import assert from "node:assert/strict";
import { test } from "node:test";
import { type Flyby, toEngine } from "@flyby/sdk";
import { type ContractAddress, ThruputError } from "@thruputchain/client";
import { CxsWriter } from "@thruputchain/protocol";
import { StrKey } from "@stellar/stellar-sdk";
import { Tapline, tapline } from "./tapline.ts";
import { homeOf, look, rowsOf } from "./totals.ts";

/** Stellar's time, which this computer's is far from. */
const NOW = 1_798_100_000;
const PROOF = { from: 1n, until: 2n, prices: Buffer.alloc(32), low: 3n, high: 4n, compared: 1_798_000_060n };

/** What a market says once it has settled a tap. */
const SETTLED = (() => {
  const { topics } = tapline.v0_1.SettleEvent.filter({ addresses: [new Uint8Array(32) as ContractAddress], topics: { player: new Uint8Array(32) as ContractAddress } });
  const data = new CxsWriter();
  for (const n of [1000n, 5n]) data.writeUint64(n);
  for (const n of [10n, 30n]) data.writeInt128(n);
  return { topics: [topics!.topic0![0]!, topics!.topic1![0]!], data: data.finish() };
})();

test("a market says itself where its totals are, and one that does not answer is not taken for one without", async (t) => {
  const app = new Uint8Array(32).fill(1) as ContractAddress;
  const home = StrKey.encodeContract(Buffer.alloc(32, 7));
  const answers = [() => ({ port: app, home: toEngine(home) }), () => null, () => { throw Object.assign(new ThruputError("contractViewFailed", "aborted", {} as never)); }, () => { throw new Error("offline"); }];
  t.mock.method(Tapline.v0_1.book, "view", async () => ({ value: answers.shift()!() }));
  const ask = () => homeOf({ client: {} } as Flyby, app);
  assert.deepEqual([await ask(), await ask(), await ask()], [home, undefined, undefined], "none yet, and too old to have any");
  await assert.rejects(ask(), /offline/);
});

test("a page shows a board's totals, or says why it has none", async (t) => {
  const app = new Uint8Array(32).fill(1) as ContractAddress;
  const home = StrKey.encodeContract(Buffer.alloc(32, 7));
  let book: unknown = { port: app, home: toEngine(home) };
  t.mock.method(Tapline.v0_1.book, "view", async () => ({ value: book }));
  /** How many seconds ago each tap was settled, the latest first. */
  let ago = [400, 600, 3000];
  let pages = 1;
  const session = Promise.resolve({ client: {
    getEvents: async ({ cursor }: { cursor?: string }) => {
      const page = Number(cursor ?? 0);
      const events = ago.map((_, i) => ({ event: SETTLED, blockHeight: BigInt(i) })).slice(page * 200, (page + 1) * 200);
      return { events, nextCursor: page + 1 < pages ? String(page + 1) : null };
    },
    getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => ({ blockTimepoint: BigInt(Math.round((NOW - ago[Number(blockHeight)]!) * 1000)) * 1_000_000n }),
  } } as unknown as Flyby);
  const totals = { taps: 1234n, staked: 90_000_000n, paid: 55_700_000n, held: 20_034_300_000n, owed: 0n, since: 1_798_000_000n, ...PROOF };
  let settled = 1234n;
  t.mock.method(Tapline.v0_1.totals, "view", async () => ({ value: { taps: settled } }));
  const lent = () => look(session, app, async () => ({ totals, isRefused: false, isLent: true, now: NOW }));
  assert.deepEqual(await lent(), { home, totals, note: undefined });
  settled = 1236n;
  assert.match((await lent()).note!, /taken over none since, and the session says that it settled 2 more/);
  // After a quiet hour two taps are settled, and the report on them goes out within a minute.
  totals.until = BigInt(NOW - 3600);
  for (const [seconds, isOld] of [[[2, 30], false], [[2, 299], false], [[2, 301], true]] as const) {
    ago = [...seconds, 3700];
    assert.equal(!!(await lent()).note, isOld, `${seconds}`);
  }
  ago = [];
  assert.equal((await lent()).note, undefined, "nothing says that they are old");
  // Busier than this page reads back: the thousand that it sees are all from the last four minutes.
  pages = 6;
  ago = Array.from({ length: 1200 }, (_, i) => i / 5);
  settled = 1234n + 28_800n;
  assert.match((await lent()).note!, /settled 28,800 more/);
  // Two pages are enough for these.
  settled = 1234n + 300n;
  assert.equal((await lent()).note, undefined);
  [pages, settled] = [1, 1236n];
  ago = [400, 600, 3000];
  const clock = t.mock.method(Date, "now");
  for (const off of [-3600, 0, 3600]) {
    clock.mock.mockImplementation(() => (NOW + off) * 1000);
    totals.until = BigInt(NOW - 60);
    assert.equal((await lent()).note, undefined, "the next report is on its way");
    totals.until = BigInt(NOW - 600);
    assert.match((await lent()).note!, /taken over none since/);
  }
  settled = totals.taps;
  const cases: [string, RegExp, Awaited<ReturnType<typeof look>>][] = [
    ["home again", /last totals from before/, await look(session, app, async () => ({ totals, isRefused: false, isLent: false, now: NOW }))],
    ["not lent", /doesn't have the record yet/, await look(session, app, async () => ({ totals: undefined, isRefused: false, isLent: false, now: NOW }))],
    ["not told", /nothing is written yet/, await look(session, app, async () => ({ totals: undefined, isRefused: false, isLent: true, now: NOW }))],
    // The five fields of before, as today's client reads them: by their place.
    ["an older contract", /older one, which this page can't read/, await look(session, app, async () => ({ totals: { from: 5n, held: 4n, owed: 3n, paid: 2n, prices: 1n } as never, isRefused: false, isLent: true, now: NOW }))],
    ["refused", /refused a report of this board's totals\. No new squares/, await look(session, app, async () => ({ totals, isRefused: true, isLent: true, now: NOW }))],
    ["refused from the start", /refused a report of this board's totals and has none yet\. No new squares/, await look(session, app, async () => ({ totals: undefined, isRefused: true, isLent: true, now: NOW }))],
    ["perhaps refused", /^Stellar didn't say whether it refused/, await look(session, app, async () => ({ totals, isRefused: undefined, isLent: true, now: NOW }))],
    ["perhaps refused from the start", /^nothing is written yet, and Stellar didn't say/, await look(session, app, async () => ({ totals: undefined, isRefused: undefined, isLent: true, now: NOW }))],
    ["Stellar is down", /Stellar didn't answer/, await look(session, app, async () => Promise.reject(new Error("offline")))],
    ["no session", /session didn't answer/, await look(Promise.reject(new Error("offline")), app)],
    ["no such board", /doesn't know where that board is/, await look(session, undefined)],
  ];
  for (const [name, says, { note, home: linked }] of cases) {
    assert.match(note!, says, name);
    assert.equal(!!linked, !["no session", "no such board"].includes(name), name);
  }
  book = null;
  assert.match((await look(session, app)).note!, /no contract on Stellar/);
});

test("the totals are shown in dollars, with what came back of every hundred", () => {
  const totals = { taps: 1234n, staked: 90_000_000n, paid: 55_700_000n, held: 20_034_300_000n, owed: 123_400_000n, since: 1_798_000_000n, ...PROOF };
  assert.deepEqual(rowsOf(totals).slice(0, 6), ["1,234", "$9.00", "$5.57", "61.88", "$2,003.43", "$12.34"]);
  assert.equal(rowsOf({ ...totals, taps: 0n, staked: 0n, paid: 0n })[3], "–");
  assert.match(rowsOf(totals)[8]!, /2026/);
  assert.equal(rowsOf({ ...totals, compared: 0n })[8], "–", "no guard had a price yet");
});
