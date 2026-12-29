import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { HOUR, type Income } from "../src/income.ts";
import { DOLLAR } from "../src/market.ts";
import { Tapline, tapline } from "../src/tapline.ts";
import { startIncome } from "./income.ts";

const NOON = Date.UTC(2026, 11, 28, 12);
const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;

/** A session whose market says what `sums` has, and a clock that stands still until it is moved. */
function setUp(t: { after: (done: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "income-"));
  mkdirSync(join(dir, "served"));
  const sums = { taps: 0n, staked: 0n, paid: 0n, held: 40_000n * DOLLAR, owed: 0n, since: BigInt(NOON / 1000) };
  const its = { sums, isDown: false, isDeaf: false, warnings: [] as string[], file: join(dir, "notes.json"), stream: undefined as unknown as { connected: () => void; heard: () => void; take: (events: unknown[]) => void } };
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOON + 1000 });
  const view = mock.method(Tapline.v0_1.totals, "view", (async () => {
    if (its.isDown) throw new Error("no answer");
    return { value: { ...sums }, stateBlockHeight: 1n };
  }) as never);
  t.after(() => {
    mock.timers.reset();
    view.mock.restore();
    rmSync(dir, { recursive: true });
  });
  const start = (app = 1) => startIncome({ client: {}, follow: (stream: typeof its.stream) => ((its.stream = stream), !its.isDeaf && stream.connected(), () => {}) } as never, {
    file: its.file, markets: [{ name: "btc", app: address(app) }], pages: [dir, join(dir, "served"), join(dir, "not there")],
    report: ({ kind, why }) => kind === "warning" && its.warnings.push(String(why)),
  });
  const pass = async (ms: number) => {
    mock.timers.tick(ms - 1);
    // As the stream does twice a second.
    if (!its.isDeaf) its.stream.heard();
    mock.timers.tick(1);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  /** Taps of $1 on a column of its own each. They are settled at once, unless they stay `open`. */
  const play = (taps: number, payout: number, won: number, open = false) => {
    const column = BigInt(Math.floor(Date.now() / 5000)), { TapEvent, SettleEvent } = tapline.v0_1;
    const event = (n: number) => ({ topics: { player: address(3) }, fields: { row: 1n, column: column + BigInt(n), stake: DOLLAR, payout: BigInt(payout) * DOLLAR } });
    const mocked = [mock.method(TapEvent, "decode", (({ data: [kind, n] }: { data: number[] }) => (kind ? undefined : event(n!))) as never), mock.method(SettleEvent, "decode", (({ data: [kind, n] }: { data: number[] }) => (kind ? event(n!) : undefined)) as never)];
    const send = (kind: number) => its.stream.take(Array.from({ length: taps }, (_, n) => ({ topics: [], data: [kind, n] })));
    const settle = () => {
      if (!its.isDeaf) send(1);
      Object.assign(sums, { taps: sums.taps + BigInt(taps), staked: sums.staked + BigInt(taps) * DOLLAR, paid: sums.paid + BigInt(won * payout) * DOLLAR });
    };
    if (!its.isDeaf) send(0);
    if (!open) settle();
    for (const one of mocked) one.mock.restore();
  };
  const notes = () => (JSON.parse(readFileSync(its.file, "utf8")) as Income).notes;
  return { its, dir, start, pass, play, notes };
}

test("a note comes at the start and at each full hour, and goes on after a restart", async (t) => {
  const { its, start, pass, play, notes } = setUp(t);
  const first = await start();
  assert.deepEqual(notes().map(({ at }) => at), [NOON + 1000]);
  play(10, 2, 4);
  await pass(HOUR - 1000);
  assert.deepEqual(notes().map(({ at, boards }) => [at, boards.btc!.staked, boards.btc!.paid]), [[NOON + 1000, "0", "0"], [NOON + HOUR, "100000000", "80000000"]]);
  first.stop();
  await pass(600_000);
  const again = await start();
  assert.equal(notes().length, 2, "a restart within the hour adds none");
  await pass(HOUR - 600_000);
  assert.deepEqual(notes().map(({ at }) => at).slice(2), [NOON + 2 * HOUR]);
  assert.equal(notes()[2]!.boards.btc!.risk.whole, false, "taps may have come while it was away");
  again.stop();
  await pass(5 * HOUR + 60_000);
  assert.equal(notes().length, 3, "nothing is noted while it is stopped");
  (await start()).stop();
  assert.deepEqual(notes().map(({ at }) => at).slice(3), [NOON + 7 * HOUR + 60_000], "and nothing is filled in");
});

test("a page that was built before the first note gets the notes all the same, and none of another market", async (t) => {
  const { its, dir, start, pass, notes } = setUp(t);
  its.isDown = true;
  const served = () => (JSON.parse(readFileSync(join(dir, "served/income.json"), "utf8")) as Income);
  writeFileSync(join(dir, "served/income.json"), JSON.stringify({ apps: { btc: "another" }, notes: [{}, {}] }));
  const income = await start();
  assert.deepEqual([notes(), served().notes], [[], []]);
  rmSync(join(dir, "served/income.json"));
  its.isDown = false;
  await pass(60_000);
  assert.deepEqual(notes().map(({ at }) => at), [NOON + 61_000]);
  assert.deepEqual(served().notes, notes());
  income.stop();
});

test("a note that can't be saved is made again, with all its taps", async (t) => {
  const { its, start, pass, play, notes } = setUp(t);
  const income = await start();
  await pass(2 * HOUR - 1000);
  play(1000, 2, 700);
  mkdirSync(`${its.file}.new`);
  await pass(HOUR);
  assert.deepEqual([notes().length, its.warnings], [2, []]);
  rmSync(`${its.file}.new`, { recursive: true });
  await pass(60_000);
  assert.equal(notes().at(-1)!.boards.btc!.risk.swing, 1000);
  assert.match(its.warnings[0]!, /^The pool lost \$400\.00 in 1\.0 hours, .* fair odds cost it/);
  income.stop();
});

test("a win of a tap that wasn't heard is no word against the odds", async (t) => {
  const unsure = /^The pool lost \$\d+\.00 in 1\.0 hours, on \$1\.00 of stakes: it may be chance, as not every tap of that time was heard here$/;
  await t.test("placed before a restart that crosses an hour", async (t) => {
    const { its, start, pass, play } = setUp(t);
    (await start()).stop();
    await pass(HOUR + 5000);
    const income = await start();
    its.isDeaf = true;
    play(1, 50, 1);
    its.isDeaf = false;
    await pass(HOUR - 6000);
    assert.equal(its.warnings.length, 1);
    assert.match(its.warnings[0]!, unsure);
    income.stop();
  });
  await t.test("while the stream was down at the full hour, and in the hour after", async (t) => {
    const { its, start, pass, play } = setUp(t);
    const income = await start();
    await pass(2 * HOUR - 1000);
    its.isDeaf = true;
    play(1, 50, 1);
    await pass(HOUR);
    its.isDeaf = false;
    its.stream.connected();
    its.isDeaf = true;
    play(1, 50, 1);
    its.isDeaf = false;
    await pass(HOUR);
    assert.equal(its.warnings.length, 2);
    for (const why of its.warnings) assert.match(why, unsure);
    income.stop();
  });
  await t.test("and one that stays open over a note counts where it is settled", async (t) => {
    const { its, start, pass, play, notes } = setUp(t);
    const income = await start();
    await pass(3 * HOUR - 6000);
    play(1, 50, 0, true);
    await pass(5000);
    Object.assign(its.sums, { taps: 1n, staked: DOLLAR, paid: 50n * DOLLAR });
    await pass(HOUR);
    assert.deepEqual(notes().slice(-2).map(({ boards }) => boards.btc!.risk), [{ swing: 49, most: 49, whole: true }, { swing: 49, most: 49, whole: true }]);
    assert.deepEqual(its.warnings, []);
    income.stop();
  });
});

test("another market starts its own notes, and the old ones stay", async (t) => {
  const { its, dir, start, pass, play, notes } = setUp(t);
  const income = await start(1);
  play(10, 2, 9);
  await pass(HOUR);
  income.stop();
  (await start(2)).stop();
  assert.equal(notes().length, 1);
  const [old] = readdirSync(dir).filter((name) => name.endsWith(".ended"));
  assert.equal((JSON.parse(readFileSync(join(dir, old!), "utf8")) as Income).notes.length, 2);
  assert.ok(existsSync(its.file));
});

test("a loss beyond chance is warned of, the day's once, and luck isn't", async (t) => {
  const { its, start, pass, play } = setUp(t);
  const income = await start();
  await pass(HOUR - 1000);
  play(1000, 2, 550);
  await pass(HOUR);
  assert.deepEqual(its.warnings, [], "$100 lost on 1,000 even bets");
  play(1000, 2, 600);
  await pass(HOUR);
  assert.equal(its.warnings.length, 1);
  assert.match(its.warnings[0]!, /^The pool lost \$200\.00 in 1\.0 hours, on \$1000\.00 of stakes: fair odds cost it over \$1\d\d\.\d\d once in 10,000 times at most$/);
  // Now $100 each hour, which is luck by itself.
  for (let i = 0; i < 70; i++) {
    play(1000, 2, 550);
    await pass(HOUR);
  }
  const later = its.warnings.slice(1);
  assert.ok(later.length === 3 || later.length === 4, its.warnings.join("\n"));
  for (const why of later) assert.match(why, /in 24\.0 hours/);
  income.stop();
});
