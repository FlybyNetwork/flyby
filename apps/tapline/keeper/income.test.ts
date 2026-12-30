import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { type Board, DAY, days, HOUR, type Income, lastDay, sinceStart, TESTED } from "../src/income.ts";
import { DOLLAR, PAIRS, TIGHTER } from "../src/market.ts";
import { Tapline } from "../src/tapline.ts";
import { fileFor, startIncome } from "./income.ts";

const NOON = Date.UTC(2026, 11, 28, 12);

/** A session with a market of Bitcoin that can be played and replaced, one of XLM, and a clock that stands still until it is moved. */
function setUp(t: { after: (done: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "income-"));
  mkdirSync(join(dir, "served"));
  const made = () => ({ taps: 0n, staked: 0n, paid: 0n, held: 1000n * DOLLAR, owed: 0n, since: BigInt(Math.floor(Date.now() / 1000)) });
  /** Boards that don't answer. */
  const down = new Set<Board>();
  /** Contracts that never answer again. */
  const gone = new Set<number>();
  const its = { down, gone, hidesOdds: false, ahead: 0, warnings: [] as string[], file: join(dir, "notes.json") };
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOON });
  /** By the first byte of its address. Bitcoin's that runs is `btc`. */
  const all = new Map([[1, made()], [2, made()]]);
  let btc = 1;
  const view = mock.method(Tapline.v0_1.totals, "view", (async ({ address }: { address: Uint8Array }) => {
    if (gone.has(address[0]!) || down.has(address[0] === 2 ? "xlm" : "btc")) throw new Error("no answer");
    return { value: { ...all.get(address[0]!)! } };
  }) as never);
  /** Bitcoin's market has our newest odds, XLM's is older. */
  const rules = mock.method(Tapline.v0_1.config, "view", (async ({ address }: { address: Uint8Array }) => {
    if (address[0] === 2 && its.hidesOdds) throw new Error("no answer");
    const { row, wildest, ...share } = address[0] === 2 ? { ...PAIRS.xlm, ...TIGHTER.xlm } : PAIRS.btc;
    return { value: { row, wildest, share } };
  }) as never);
  mock.timers.setTime(NOON + 1000);
  t.after(() => {
    mock.timers.reset();
    view.mock.restore();
    rules.mock.restore();
    rmSync(dir, { recursive: true });
  });
  const start = (boards = ["btc", "xlm"]) => startIncome({ client: {} } as never, {
    file: its.file, markets: ([["btc", btc], ["xlm", 2]] as const).map(([name, n]) => ({ name, app: new Uint8Array(32).fill(n) as ContractAddress })).filter(({ name }) => boards.includes(name)),
    pages: [dir, join(dir, "served"), join(dir, "not there")],
    report: ({ kind, market, why }) => kind === "warning" && market !== "xlm" && its.warnings.push(String(why)),
  }, () => Date.now() + its.ahead);
  const pass = async (ms: number) => {
    mock.timers.tick(ms);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const play = (staked: number, paid: number, market = btc) => {
    const sums = all.get(market)!;
    Object.assign(sums, { taps: sums.taps + 1n, staked: sums.staked + BigInt(staked) * DOLLAR, paid: sums.paid + BigInt(paid) * DOLLAR, held: sums.held + BigInt(staked - paid) * DOLLAR });
  };
  const notes = () => (JSON.parse(readFileSync(its.file, "utf8")) as Income).notes;
  const replace = () => {
    btc += 2;
    all.set(btc, made());
    return btc - 2;
  };
  const kept = () => {
    const { staked, paid } = sinceStart(notes(), ["btc"])!;
    return [staked, paid];
  };
  return { its, dir, start, pass, play, replace, notes, kept };
}

test("the page is told what our tests say of the odds that each market has, once it answers", async (t) => {
  const { its, dir, start, pass } = setUp(t);
  const tested = () => (JSON.parse(readFileSync(join(dir, "income.json"), "utf8")) as Income).tested;
  its.hidesOdds = true;
  await (await start(["xlm"])).stop();
  assert.deepEqual(tested(), {});
  const income = await start();
  t.after(income.stop);
  const [btc, xlm] = [1, 2].map((n) => toBase58(new Uint8Array(32).fill(n) as ContractAddress)) as [string, string];
  assert.deepEqual(tested(), { [btc]: TESTED.testnet.btc });
  its.hidesOdds = false;
  await pass(60_000);
  assert.deepEqual(tested(), { [btc]: TESTED.testnet.btc, [xlm]: TESTED.tighter.xlm }, "soon, not in an hour");
});

test("a note comes at the start and at each full hour, and goes on after a restart", async (t) => {
  const { start, pass, play, notes } = setUp(t);
  const first = await start();
  assert.deepEqual(notes().map(({ at }) => at), [NOON + 1000]);
  play(10, 8);
  await pass(HOUR - 1000);
  assert.deepEqual(notes().map(({ at, boards }) => [at, boards.btc!.staked, boards.btc!.paid]), [[NOON + 1000, "0", "0"], [NOON + HOUR, "100000000", "80000000"]]);
  await first.stop();
  await pass(600_000);
  const again = await start();
  assert.equal(notes().length, 2, "a restart within the hour adds none");
  await pass(HOUR - 600_000);
  assert.deepEqual(notes().map(({ at }) => at).slice(2), [NOON + 2 * HOUR]);
  await again.stop();
  await pass(5 * HOUR + 60_000);
  assert.equal(notes().length, 3, "nothing is noted while it is stopped");
  await (await start()).stop();
  assert.deepEqual(notes().map(({ at }) => at).slice(3), [NOON + 7 * HOUR + 60_000], "and nothing is filled in");
});

test("a page that was built before the first note gets the notes all the same, and none of another session", async (t) => {
  const { its, dir, start, pass, notes } = setUp(t);
  its.down.add("btc").add("xlm");
  const served = () => JSON.parse(readFileSync(join(dir, "served/income.json"), "utf8")) as Income;
  writeFileSync(join(dir, "served/income.json"), JSON.stringify({ notes: [{}, {}] }));
  const income = await start();
  assert.deepEqual([notes(), served()], [[], { boards: ["btc", "xlm"], notes: [], tested: served().tested }]);
  rmSync(join(dir, "served/income.json"));
  its.down.clear();
  await pass(60_000);
  assert.deepEqual(notes().map(({ at }) => at), [NOON + 61_000]);
  assert.deepEqual(served().notes, notes());
  await income.stop();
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
  await income.stop();
});

test("a restart asks again for a market that is missing in this hour's note", async (t) => {
  const { its, start, notes } = setUp(t);
  its.down.add("xlm");
  await (await start()).stop();
  its.down.clear();
  for (let i = 0; i < 3; i++) await (await start()).stop();
  assert.deepEqual(notes().map(({ boards }) => Object.keys(boards).length), [1, 2]);
});

test("but only once an hour, however often it starts", async (t) => {
  const { its, start, notes } = setUp(t);
  its.down.add("xlm");
  for (let i = 0; i < 5; i++) await (await start()).stop();
  assert.equal(notes().length, 2);
});

test("the notes go on when the data folder is moved away", async (t) => {
  const { its, dir, start, pass, replace, notes } = setUp(t);
  const folder = join(dir, "data/testnet");
  mkdirSync(folder, { recursive: true });
  its.file = fileFor(folder, "9xPort");
  await (await start()).stop();
  renameSync(folder, `${folder}-old`);
  await pass(HOUR);
  replace();
  await (await start()).stop();
  assert.equal(notes().length, 2);
  assert.equal(fileFor("data/testnet/", "9xPort"), fileFor("data/testnet", "9xPort"));
  assert.notEqual(fileFor("data/testnet", "9xPort"), fileFor("data/testnet", "Hw2Port"), "but another session has notes of its own");
});

test("whatever was played in a market that is replaced is counted, twice in an hour too", async (t) => {
  const { start, pass, play, replace, notes, kept } = setUp(t);
  for (const staked of [10, 20, 30]) {
    const income = await start();
    play(staked, 1);
    await income.stop();
    await pass(300_000);
    // What was still open.
    play(5, 0);
    play(2, 40, replace());
  }
  await (await start()).stop();
  assert.deepEqual(kept(), [10 + 20 + 30 + 3 * 7, 3 + 3 * 40]);
  assert.equal(new Set(notes().map(({ boards }) => boards.btc!.app)).size, 4);
  const count = notes().length;
  for (let i = 0; i < 3; i++) await (await start()).stop();
  assert.equal(notes().length, count, "a stop without anything new notes nothing");
});

test("after a crash the market before is asked again, also while its last taps are settled, and if it is gone its last note counts", async (t) => {
  const { its, start, pass, play, replace, kept } = setUp(t);
  await start();
  await pass(HOUR);
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOON + HOUR + 600_000 });
  play(500, 900);
  const old = replace();
  const income = await start();
  assert.deepEqual(kept(), [500, 900]);
  play(7, 0, old);
  play(1, 0);
  await pass(HOUR);
  assert.deepEqual(kept(), [508, 900]);
  its.gone.add(old);
  play(50, 0, old);
  play(1, 0);
  await pass(HOUR);
  assert.deepEqual(kept(), [509, 900]);
  await income.stop();
});

test("a stop makes no note without one of the markets, and the next start has what was played", async (t) => {
  const { its, start, play, notes, kept } = setUp(t);
  const income = await start();
  play(10, 0);
  its.down.add("xlm");
  await income.stop();
  assert.equal(notes().length, 1);
  its.down.clear();
  await (await start()).stop();
  assert.deepEqual(kept(), [10, 0]);
});

test("a market that is away at midnight is asked each minute while a note still stands for it", async (t) => {
  const { its, start, pass, notes } = setUp(t);
  const income = await start();
  for (let i = 0; i < 11; i++) await pass(HOUR);
  its.down.add("xlm");
  await pass(HOUR - 1000);
  for (let i = 0; i < 8; i++) await pass(60_000);
  its.down.clear();
  await pass(60_000);
  assert.deepEqual(days(notes(), ["btc", "xlm"]).map(({ until }) => until - NOON - 12 * HOUR), [540_000]);
  await pass(60_000);
  assert.equal(notes().at(-1)!.at, NOON + 12 * HOUR + 540_000, "and no more once it has answered");
  its.down.add("xlm");
  await pass(HOUR - 540_000 - 60_000);
  for (let i = 0; i < 23; i++) await pass(HOUR);
  const second = NOON + 36 * HOUR;
  const late = () => notes().filter(({ at }) => at >= second).map(({ at }) => (at - second) / 60_000);
  for (let i = 0; i < 40; i++) await pass(60_000);
  assert.deepEqual(late(), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "nor when it would be too late");
  await income.stop();
});

test("a board that opens after the hour's notes is noted at once, and the page has both together", async (t) => {
  const { start, pass, play, notes } = setUp(t);
  const first = await start(["btc"]);
  play(10, 5);
  await pass(17 * 60_000);
  await first.stop();
  assert.deepEqual(notes().map(({ boards }) => Object.keys(boards)), [["btc"], ["btc"]]);
  const income = await start();
  t.after(income.stop);
  assert.deepEqual(notes().map(({ boards }) => Object.keys(boards)), [["btc"], ["btc"], ["btc", "xlm"]]);
  assert.ok(lastDay(notes(), ["btc", "xlm"]));
});

test("so is one that comes back after a note without it in the same hour, but not at every start", async (t) => {
  const { its, start, play, notes } = setUp(t);
  await (await start()).stop();
  const alone = await start(["btc"]);
  play(10, 5);
  await alone.stop();
  its.down.add("xlm");
  for (let i = 0; i < 3; i++) await (await start()).stop();
  its.down.clear();
  for (let i = 0; i < 3; i++) await (await start()).stop();
  assert.deepEqual(notes().map(({ boards }) => Object.keys(boards)), [["btc", "xlm"], ["btc"], ["btc", "xlm"]]);
});

test("a note from when the clock was ahead makes way at the next start", async (t) => {
  const { its, start, notes } = setUp(t);
  its.ahead = DAY;
  await (await start()).stop();
  const old = readFileSync(its.file, "utf8");
  its.ahead = 0;
  t.after((await start()).stop);
  assert.deepEqual(notes().map(({ at }) => at), [Date.now()]);
  assert.match(its.warnings.join(), /^The clock was ahead, and 1 notes/);
  assert.equal(readFileSync(/[^ ]+$/.exec(its.warnings[0]!)![0], "utf8"), old);
});

for (const wrong of [0, 1, 3]) {
  test(`with ${wrong} notes from a clock a day ahead, each day counts its own money and all of them make the whole`, async (t) => {
    const { its, start, pass, play, notes } = setUp(t);
    const income = await start();
    t.after(income.stop);
    for (let hour = 1; hour <= 49; hour++) {
      its.ahead = hour >= 20 && hour < 20 + wrong ? DAY : 0;
      play(10, 0);
      await pass(HOUR);
    }
    assert.deepEqual(days(notes(), ["btc"]).map(({ staked }) => staked), [120, 240, 130]);
    assert.deepEqual([lastDay(notes(), ["btc"])!.staked, sinceStart(notes(), ["btc"])!.staked], [240, 490]);
  });
}

test("what only such a note knows of a market that is gone still counts", async (t) => {
  const { its, start, play, replace, kept } = setUp(t);
  const first = await start(["btc"]);
  its.ahead = DAY;
  play(10, 3);
  await first.stop();
  its.ahead = 0;
  its.gone.add(replace());
  t.after((await start(["btc"])).stop);
  assert.deepEqual(kept(), [10, 3]);
});

test("the page goes by the markets that run or have notes", async (t) => {
  const { dir, start, pass } = setUp(t);
  const told = async (...names: string[]) => {
    await (await start(names)).stop();
    await pass(HOUR);
    return (JSON.parse(readFileSync(join(dir, "income.json"), "utf8")) as Income).boards;
  };
  assert.deepEqual([await told("btc"), await told("btc", "xlm"), await told("btc")], [["btc"], ["btc", "xlm"], ["btc", "xlm"]]);
});

test("another market goes on after the notes of the one before", async (t) => {
  const { start, pass, play, replace, notes } = setUp(t);
  const income = await start();
  play(10, 18);
  await pass(HOUR);
  await income.stop();
  await pass(HOUR);
  replace();
  await (await start()).stop();
  assert.deepEqual(notes().map(({ boards }) => boards.btc!.staked), ["0", String(10n * DOLLAR), "0"]);
  assert.deepEqual(days(notes(), ["btc"]).map(({ staked, paid }) => [staked, paid]), [[10, 18]]);
});

test("a broken file of notes, or a folder that can't be written, stops nothing", async (t) => {
  const { its, dir, start, pass, notes } = setUp(t);
  for (const broken of ["{ no", "{}", "null"]) {
    writeFileSync(its.file, broken);
    await (await start()).stop();
    assert.equal(notes().length, 1);
    assert.equal(readFileSync(`${its.file}.${Date.now()}.broken`, "utf8"), broken);
    await pass(1000);
    assert.match(its.warnings.splice(0).join(), /^Could not read the notes, so they start again: /);
  }
  const good = notes()[0];
  writeFileSync(its.file, JSON.stringify({ notes: [null, good, { at: NOON + 2000, boards: { btc: {} } }] }));
  await (await start()).stop();
  assert.deepEqual(notes().find(({ boards }) => boards.btc), good, "a good note between bad ones stays");
  assert.match(its.warnings.splice(0).join(), /^Some notes can't be counted\. The file as it was is .*\.broken$/);
  // It can't be read, but moved. Root can read any file, but no folder in its place.
  const aside = `${its.file}.${Date.now()}.broken`;
  rmSync(aside);
  rmSync(its.file);
  mkdirSync(its.file);
  writeFileSync(join(its.file, "inside"), "secret");
  await (await start()).stop();
  assert.equal(readFileSync(join(aside, "inside"), "utf8"), "secret");
  // Nor moved, as that folder is in the way: it stays as it is, and the page has the new notes.
  its.warnings.splice(0);
  writeFileSync(its.file, "{ no");
  const other = await start();
  await pass(HOUR);
  await other.stop();
  assert.equal(readFileSync(its.file, "utf8"), "{ no");
  assert.ok((JSON.parse(readFileSync(join(dir, "served/income.json"), "utf8")) as Income).notes.length > 0);
  assert.match(its.warnings.splice(0).join(), /Could not put the old notes aside, so no new ones are saved until the next start/);
  rmSync(its.file);
  // Each save writes there first.
  const first = `${its.file}.${process.pid}.new`;
  mkdirSync(first);
  const income = await start();
  assert.match(its.warnings.splice(0).join(), /Could not save the notes/);
  rmSync(first, { recursive: true });
  await pass(HOUR);
  assert.equal(notes().length, 2, "and none is lost once it can");
  await income.stop();
});
