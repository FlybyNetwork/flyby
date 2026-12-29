import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
  const sums = { taps: 0n, staked: 0n, paid: 0n, held: 40_000n * DOLLAR, owed: 0n, since: BigInt(NOON / 1000) };
  const its = { sums, isDown: false, warnings: [] as string[], published: undefined as Income | undefined, file: join(dir, "income.json"), stream: undefined as unknown as { connected: () => void; take: (events: unknown[]) => void } };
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
  const start = (app = 1) => startIncome({ client: {}, follow: (stream: typeof its.stream) => ((its.stream = stream), stream.connected(), () => {}) } as never, {
    file: its.file, markets: [{ name: "btc", app: address(app) }], publish: (income) => (its.published = structuredClone(income)),
    report: ({ kind, why }) => kind === "warning" && its.warnings.push(String(why)),
  });
  const pass = async (ms: number) => {
    mock.timers.tick(ms);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  /** Taps that are made and settled, of $1 each on a column of its own. */
  const play = (taps: number, payout: number, won: number) => {
    const column = BigInt(Math.floor(Date.now() / 5000));
    const { TapEvent } = tapline.v0_1;
    const decode = mock.method(TapEvent, "decode", (() => ({ topics: { player: address(3) }, fields: { row: 1n, column: column + BigInt(i++), stake: DOLLAR, payout: BigInt(payout) * DOLLAR } })) as never);
    let i = 0;
    its.stream.take(Array.from({ length: taps }, () => ({ topics: [], data: new Uint8Array() })));
    decode.mock.restore();
    Object.assign(sums, { taps: sums.taps + BigInt(taps), staked: sums.staked + BigInt(taps) * DOLLAR, paid: sums.paid + BigInt(won * payout) * DOLLAR });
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
  assert.deepEqual(its.published!.notes, notes(), "but the page has them");
  await pass(HOUR - 600_000);
  assert.deepEqual(notes().map(({ at }) => at).slice(2), [NOON + 2 * HOUR]);
  assert.equal(notes()[2]!.boards.btc!.risk.whole, false, "taps may have come while it was away");
  again.stop();
  await pass(5 * HOUR + 60_000);
  assert.equal(notes().length, 3, "nothing is noted while it is stopped");
  (await start()).stop();
  assert.deepEqual(notes().map(({ at }) => at).slice(3), [NOON + 7 * HOUR + 60_000], "and nothing is filled in");
});

test("a market that doesn't answer is asked again after a minute", async (t) => {
  const { its, start, pass, notes } = setUp(t);
  its.isDown = true;
  const income = await start();
  assert.equal(notes().length, 0);
  its.isDown = false;
  await pass(60_000);
  assert.deepEqual(notes().map(({ at }) => at), [NOON + 61_000]);
  income.stop();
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
  // Now $50 each hour, which is luck by itself.
  for (let i = 0; i < 30; i++) {
    play(1000, 2, 550);
    await pass(HOUR);
  }
  assert.equal(its.warnings.length, 2, its.warnings.join("\n"));
  assert.match(its.warnings[1]!, /in 2\d\.\d hours/);
  income.stop();
});
