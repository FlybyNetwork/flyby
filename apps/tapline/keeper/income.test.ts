import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { type Board, days, HOUR, type Income } from "../src/income.ts";
import { DOLLAR } from "../src/market.ts";
import { Tapline } from "../src/tapline.ts";
import { fileFor, startIncome } from "./income.ts";

const NOON = Date.UTC(2026, 11, 28, 12);

/** A session whose markets say what `sums` has, and a clock that stands still until it is moved. */
function setUp(t: { after: (done: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "income-"));
  mkdirSync(join(dir, "served"));
  const sums = { taps: 0n, staked: 0n, paid: 0n, held: 1000n * DOLLAR, owed: 0n, since: BigInt(NOON / 1000) };
  /** Boards that don't answer. */
  const down = new Set<Board>();
  const its = { sums, down, warnings: [] as string[], file: join(dir, "notes.json") };
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOON + 1000 });
  const view = mock.method(Tapline.v0_1.totals, "view", (async ({ address }: { address: Uint8Array }) => {
    if (down.has(address[0] === 1 ? "btc" : "xlm")) throw new Error("no answer");
    return { value: { ...sums } };
  }) as never);
  t.after(() => {
    mock.timers.reset();
    view.mock.restore();
    rmSync(dir, { recursive: true });
  });
  const start = (boards = ["btc", "xlm"]) => startIncome({ client: {} } as never, {
    file: its.file, markets: ([["btc", 1], ["xlm", 2]] as const).map(([name, n]) => ({ name, app: new Uint8Array(32).fill(n) as ContractAddress })).filter(({ name }) => boards.includes(name)),
    pages: [dir, join(dir, "served"), join(dir, "not there")],
    report: ({ kind, market, why }) => kind === "warning" && market !== "xlm" && its.warnings.push(String(why)),
  });
  const pass = async (ms: number) => {
    mock.timers.tick(ms);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const play = (staked: number, paid: number) => Object.assign(sums, { taps: sums.taps + 1n, staked: sums.staked + BigInt(staked) * DOLLAR, paid: sums.paid + BigInt(paid) * DOLLAR, held: sums.held + BigInt(staked - paid) * DOLLAR });
  const notes = () => (JSON.parse(readFileSync(its.file, "utf8")) as Income).notes;
  return { its, dir, start, pass, play, notes };
}

test("a note comes at the start and at each full hour, and goes on after a restart", async (t) => {
  const { start, pass, play, notes } = setUp(t);
  const first = await start();
  assert.deepEqual(notes().map(({ at }) => at), [NOON + 1000]);
  play(10, 8);
  await pass(HOUR - 1000);
  assert.deepEqual(notes().map(({ at, boards }) => [at, boards.btc!.staked, boards.btc!.paid]), [[NOON + 1000, "0", "0"], [NOON + HOUR, "100000000", "80000000"]]);
  first.stop();
  await pass(600_000);
  const again = await start();
  assert.equal(notes().length, 2, "a restart within the hour adds none");
  await pass(HOUR - 600_000);
  assert.deepEqual(notes().map(({ at }) => at).slice(2), [NOON + 2 * HOUR]);
  again.stop();
  await pass(5 * HOUR + 60_000);
  assert.equal(notes().length, 3, "nothing is noted while it is stopped");
  (await start()).stop();
  assert.deepEqual(notes().map(({ at }) => at).slice(3), [NOON + 7 * HOUR + 60_000], "and nothing is filled in");
});

test("a page that was built before the first note gets the notes all the same, and none of another session", async (t) => {
  const { its, dir, start, pass, notes } = setUp(t);
  its.down.add("btc").add("xlm");
  const served = () => JSON.parse(readFileSync(join(dir, "served/income.json"), "utf8")) as Income;
  writeFileSync(join(dir, "served/income.json"), JSON.stringify({ notes: [{}, {}] }));
  const income = await start();
  assert.deepEqual([notes(), served()], [[], { boards: ["btc", "xlm"], notes: [] }]);
  rmSync(join(dir, "served/income.json"));
  its.down.clear();
  await pass(60_000);
  assert.deepEqual(notes().map(({ at }) => at), [NOON + 61_000]);
  assert.deepEqual(served().notes, notes());
  income.stop();
});

test("a market that doesn't answer is left out, and asked once more after a minute", async (t) => {
  const { its, start, pass, notes } = setUp(t);
  const income = await start();
  const told = () => notes().slice(1).map(({ at, boards }) => [(at - NOON) / 60_000, ...Object.keys(boards)]);
  its.down.add("xlm");
  await pass(HOUR - 1000);
  its.down.clear();
  await pass(60_000);
  assert.deepEqual(told(), [[60, "btc"], [61, "btc", "xlm"]]);
  its.down.add("xlm");
  await pass(HOUR - 60_000);
  for (let i = 0; i < 59; i++) await pass(60_000);
  assert.deepEqual(told().slice(2), [[120, "btc"], [121, "btc"]]);
  await pass(60_000);
  assert.equal(told().length, 5);
  income.stop();
});

test("a restart asks again for a market that is missing in this hour's note", async (t) => {
  const { its, start, notes } = setUp(t);
  its.down.add("xlm");
  (await start()).stop();
  its.down.clear();
  for (let i = 0; i < 3; i++) (await start()).stop();
  assert.deepEqual(notes().map(({ boards }) => Object.keys(boards).length), [1, 2]);
});

test("but only once an hour, however often it starts", async (t) => {
  const { its, start, notes } = setUp(t);
  its.down.add("xlm");
  for (let i = 0; i < 5; i++) (await start()).stop();
  assert.equal(notes().length, 2);
});

test("the notes go on when the data folder is moved away", async (t) => {
  const { its, dir, start, pass, notes } = setUp(t);
  const folder = join(dir, "data/testnet");
  mkdirSync(folder, { recursive: true });
  its.file = fileFor(folder, 8787);
  (await start()).stop();
  renameSync(folder, `${folder}-old`);
  await pass(HOUR);
  its.sums.since += 3600n;
  (await start()).stop();
  assert.equal(notes().length, 2);
  assert.notEqual(fileFor("data/local", 8787), fileFor("data/testnet/", 8787));
});

test("the page goes by the markets that run or have notes", async (t) => {
  const { dir, start, pass } = setUp(t);
  const told = async (...names: string[]) => {
    (await start(names)).stop();
    await pass(HOUR);
    return (JSON.parse(readFileSync(join(dir, "income.json"), "utf8")) as Income).boards;
  };
  assert.deepEqual([await told("btc"), await told("btc", "xlm"), await told("btc")], [["btc"], ["btc", "xlm"], ["btc", "xlm"]]);
});

test("another market goes on after the notes of the one before", async (t) => {
  const { its, start, pass, play, notes } = setUp(t);
  const income = await start();
  play(10, 18);
  await pass(HOUR);
  income.stop();
  await pass(HOUR);
  Object.assign(its.sums, { taps: 0n, staked: 0n, paid: 0n, since: its.sums.since + 7000n });
  (await start()).stop();
  assert.deepEqual(notes().map(({ boards }) => boards.btc!.staked), ["0", String(10n * DOLLAR), "0"]);
  assert.deepEqual(days(notes(), ["btc"]).map(({ staked, paid }) => [staked, paid]), [[10, 18]]);
});

test("a broken file of notes, or a folder that can't be written, stops nothing", async (t) => {
  const { its, dir, start, pass, notes } = setUp(t);
  for (const broken of ["{ no", "{}", "null"]) {
    writeFileSync(its.file, broken);
    (await start()).stop();
    assert.equal(notes().length, 1);
    assert.equal(readFileSync(`${its.file}.${Date.now()}.broken`, "utf8"), broken);
    await pass(1000);
    assert.match(its.warnings.splice(0).join(), /^Could not read the notes, so they start again: /);
  }
  writeFileSync(its.file, JSON.stringify({ notes: [null, notes()[0], { at: NOON + 2000, boards: { btc: {} } }] }));
  (await start()).stop();
  assert.equal(notes().filter(({ boards }) => boards.btc).length, 1, "a good note between bad ones stays");
  assert.match(its.warnings.splice(0).join(), /^Some notes can't be counted\. The file as it was is .*\.broken$/);
  rmSync(its.file);
  chmodSync(dir, 0o500);
  const income = await start();
  chmodSync(dir, 0o700);
  await pass(HOUR);
  assert.equal(notes().length, 2, "and none is lost once it can");
  income.stop();
});
