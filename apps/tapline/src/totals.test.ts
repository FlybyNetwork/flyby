import assert from "node:assert/strict";
import { test } from "node:test";
import { type Flyby, toEngine } from "@flyby/sdk";
import { type ContractAddress, ThruputError } from "@thruputchain/client";
import { CxsWriter } from "@thruputchain/protocol";
import { StrKey } from "@stellar/stellar-sdk";
import { inBrowser } from "../../pretend.ts";
import { Tapline, tapline } from "./tapline.ts";
import { allows, answerOf, homeOf, look, rowsOf } from "./totals.ts";

/** Stellar's time, which this computer's is far from. */
const NOW = 1_798_100_000;
const PROOF = { from: 1n, until: 2n, prices: Buffer.alloc(32), low: 3n, high: 4n, compared: 1_798_000_060n };

/** What a market says once it has settled a tap. */
const SETTLED = (() => {
  const { topics } = tapline.v0_1.SettleEvent.filter({ addresses: [new Uint8Array(32) as ContractAddress], topics: { player: new Uint8Array(32) as ContractAddress } });
  const data = new CxsWriter();
  for (const n of [1000n, 5n]) data.writeUint64(n);
  for (const n of [10n, 30n]) data.writeInt128(n);
  data.writeUint64(5n);
  data.writeBool(true);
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

test("Stellar is asked about what a market says now, in the bytes of a report and after the prices that it has", async (t) => {
  const app = new Uint8Array(32).fill(1) as ContractAddress;
  const old = Buffer.alloc(152);
  old.writeBigUInt64BE(77n, 96);
  let state: Buffer | undefined = old;
  const session = { client: {}, status: {}, record: async () => state && { state } } as unknown as Flyby;
  t.mock.method(Tapline.v0_1.totals, "view", async () => ({ value: { taps: 6n, staked: 200n, paid: 190n, held: -1n, owed: (1n << 64n) + 5n, since: 9n } }));
  let says = async () => ({ result: { isOk: () => false } });
  const asked: { key: Uint8Array; old: Uint8Array; new: Uint8Array }[] = [];
  const ask = () => inBrowser(() => allows(session, "", app, { flyby_check: (args: never) => (asked.push(args), says()) } as never));
  assert.equal(await ask(), false);
  const sent = Buffer.from(asked[0]!.new);
  assert.deepEqual([new TextDecoder().decode(asked[0]!.key), asked[0]!.old, sent.length], ["totals", old, 152]);
  const sum = (i: number) => (sent.readBigInt64BE(i * 16) << 64n) + sent.readBigUInt64BE(i * 16 + 8);
  assert.deepEqual([0, 1, 2, 3, 4].map(sum), [6n, 200n, 190n, -1n, (1n << 64n) + 5n]);
  assert.deepEqual([80, 88, 96].map((at) => sent.readBigUInt64BE(at)), [9n, 77n, 77n]);
  assert(sent.subarray(104).every((byte) => !byte));
  says = async () => { throw new Error("no such function, or no answer"); };
  assert.equal(await ask(), true);
  state = undefined;
  assert.equal(await ask(), true, "it isn't lent");
  assert.equal(asked.length, 2);
});

test("a report that never landed counts as refused if Stellar's contract says so twice", async () => {
  const said = { number: "4", ok: true };
  const answer = async (verdict: object, ...answers: boolean[]) => {
    const got = await answerOf({} as Flyby, "", new Uint8Array(32) as ContractAddress, undefined, async () => verdict, async () => answers.shift()!, 0);
    return [got, answers.length];
  };
  assert.deepEqual(await answer(said, true), [said, 0]);
  assert.deepEqual(await answer(said, false, true), [said, 0]);
  assert.deepEqual(await answer(said, false, false), [{ number: "4", ok: false }, 0]);
  assert.deepEqual(await answer({ number: "4", ok: false }, false), [{ number: "4", ok: false }, 1], "it was told of a refusal and doesn't ask");
});

test("a page shows a board's totals, or says why it has none", async (t) => {
  const app = new Uint8Array(32).fill(1) as ContractAddress;
  const home = StrKey.encodeContract(Buffer.alloc(32, 7));
  let book: unknown = { port: app, home: toEngine(home) };
  t.mock.method(Tapline.v0_1.book, "view", async () => ({ value: book }));
  /** How many seconds ago each tap was settled, the latest first. */
  let ago = [400, 600, 3000];
  let pages = 1, oldest = 1n;
  const session = Promise.resolve({ client: {
    getEvents: async ({ cursor }: { cursor?: string }) => {
      const page = Number(cursor ?? 0);
      const events = ago.map((_, i) => ({ event: SETTLED, blockHeight: BigInt(i) })).slice(page * 200, (page + 1) * 200);
      return { events, nextCursor: page + 1 < pages ? String(page + 1) : null, oldestIndexedBlockHeight: oldest };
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
  // The older one of these two went with its block.
  [pages, settled, ago] = [1, 1236n, [30]];
  assert.equal((await lent()).note, undefined);
  oldest = 2n;
  assert.match((await lent()).note!, /settled 2 more/);
  [oldest, ago] = [1n, [400, 600, 3000]];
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
