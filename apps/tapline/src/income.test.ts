import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Board, type Count, DAY, days, flow, HOUR, lastDay, lossOf, type Note, pool, sinceStart, TESTED, trim } from "./income.ts";
import { dollars, named, notedOn, saysOf, scaleOf, tableOf } from "./income-page.ts";
import { DOLLAR, PAIRS } from "./market.ts";

const MIDNIGHT = Date.UTC(2026, 11, 28), MADE = MIDNIGHT - 10 * HOUR;
const both: Board[] = ["btc", "xlm"];
const units = (sum: number) => String(BigInt(Math.round(sum * 100)) * (DOLLAR / 100n));
const count = (staked: number, paid: number, more: Partial<Count> = {}): Count =>
  ({ taps: String(staked), staked: units(staked), paid: units(paid), held: units(1000 + staked - paid), owed: "0", since: MADE, ...more });
const at = (hours: number, btc: Count, xlm?: Count): Note => ({ at: MIDNIGHT + hours * HOUR + 2000, boards: { btc, ...(xlm && { xlm }) } });
const short = (flows: ReturnType<typeof days>) => flows.map((flow) => [named(flow), flow.staked, flow.paid, flow.kept]);

test("each day has what came in and went out in it, a loss with its sign", () => {
  const notes = [at(-5, count(50, 20)), at(0, count(100, 90)), at(1, count(110, 95)), at(24, count(300, 340)), at(30, count(310, 340))];
  assert.deepEqual(short(days(notes, ["btc"])), [["27 Dec", 100, 90, 10], ["28 Dec", 200, 250, -50], ["29 Dec", 10, 0, 10]]);
  const all = days(notes, ["btc"]);
  assert.equal(all.reduce((sum, { kept }) => sum + kept, 0), flow(notes, undefined, notes.at(-1)!, ["btc"]).kept, "nothing is lost between the days");
  assert.equal(saysOf(all[1]!, false), "28 Dec: $200.00 staked, $250.00 paid out. The house lost $50.00.");
  assert.equal(saysOf(all[1]!, true), "28 Dec: $200.00 staked, $250.00 paid out. The house lost $50.00.", "a whole day");
  assert.equal(saysOf(all[2]!, true), "29 Dec, until 06:00 UTC: $10.00 staked, $0.00 paid out. The house kept $10.00.");
});

test("days without a note at midnight come as one, and none is made up", () => {
  const notes = [at(0, count(100, 90)), at(20, count(150, 90)), at(27, count(200, 100)), at(48, count(260, 100)), at(49, count(261, 100))];
  assert.deepEqual(short(days(notes, ["btc"])), [["27 Dec", 100, 90, 10], ["28 Dec to 29 Dec", 160, 10, 150], ["30 Dec", 1, 0, 1]]);
  assert.deepEqual(days([], both), []);
});

test("a market made just after midnight has one line for its day", () => {
  const made = { since: MIDNIGHT + 1000 };
  assert.deepEqual(short(days([at(0, count(5, 0, made)), at(20, count(85, 0, made)), at(24, count(90, 0, made)), at(25, count(91, 0, made))], ["btc"])), [["28 Dec", 90, 0, 90], ["29 Dec", 1, 0, 1]]);
});

test("the last 24 hours start at the note a day before, and are not told without one", () => {
  const notes = [at(1, count(10, 0)), at(2, count(20, 0)), at(3, count(30, 0)), at(26, count(90, 0))];
  const told = (all: Note[]) => {
    const its = lastDay(all, ["btc"]);
    return its && [its.from, its.staked];
  };
  assert.deepEqual(told(notes), [notes[1]!.at, 70]);
  assert.equal(told(notes.filter((note) => note !== notes[1])), undefined);
  assert.deepEqual(told([notes[0]!]), [MADE, 10], "a market of eleven hours");
  assert.equal(told([notes[3]!]), undefined, "one of 36 hours that was never noted before");
  assert.deepEqual([sinceStart(notes, ["btc"])!.from, sinceStart(notes, ["btc"])!.staked], [MADE, 90]);
});

test("a board that joins late, or didn't answer, is counted only between notes that have it", () => {
  const old = { since: MADE - 8 * DAY };
  // XLM's market is nine days old, was not noted until now, and nobody played on it today.
  const late = [at(0, count(100, 90)), at(1, count(110, 95)), at(24, count(150, 100)), at(25, count(160, 100), count(5000, 5600, old))];
  const { day, start, all } = tableOf(late);
  assert.deepEqual(day[0], ["Staked", "$50.00", "–", "–"]);
  assert.deepEqual([start, all[0]], [["Since the start", "27 Dec to 29 Dec", "19 Dec to 29 Dec", "19 Dec to 29 Dec"], ["Staked", "$160.00", "$5,000.00", "$5,160.00"]]);
  assert.deepEqual(day[4], ["In our tests", "$4.00", "–", "–"]);
  assert.deepEqual(short(days(late, both)), [["19 Dec to 29 Dec", 5160, 5700, -540]], "no day gets what it can't be told of");
  const later = [...late, at(48, count(170, 100), count(5010, 5600, old)), at(49, count(171, 100), count(5010, 5600, old))];
  assert.deepEqual(short(days(later, both)), [["19 Dec to 29 Dec", 5180, 5700, -520], ["30 Dec", 1, 0, 1]]);
  assert.deepEqual(tableOf(later).day[0], ["Staked", "$11.00", "$10.00", "$21.00"]);

  const gap = [at(0, count(0, 0), count(0, 0)), at(1, count(5, 0), count(10, 0)), at(2, count(6, 0)), at(3, count(7, 0), count(30, 0))];
  assert.deepEqual(tableOf(gap.slice(0, 3)).day.map((row) => row[2]), ["–", "–", "–", "–", "–", "–", "–"], "not in the newest note");
  assert.deepEqual(tableOf(gap.slice(0, 3)).day[0], ["Staked", "$6.00", "–", "–"]);
});

test("a board that is missing for days leaves the other its days, and the page says so", () => {
  const notes = Array.from({ length: 80 }, (_, i) => at(i, count(10 * i, 0), i < 14 || i > 76 ? count(i, 0) : undefined));
  const away = notes.slice(0, 77);
  assert.deepEqual(short(days(away, ["btc"])).map(([day, staked]) => [day, staked]), [["27 Dec", 0], ["28 Dec", 240], ["29 Dec", 240], ["30 Dec", 240], ["31 Dec", 40]]);
  assert.deepEqual(short(days(away, both)), [["27 Dec", 0, 0, 0], ["28 Dec", 143, 0, 143]]);
  assert.equal(notedOn(away), "Noted on 31 Dec, 04:00 UTC. XLM was last noted on 28 Dec, 13:00 UTC. “Together” and the bars wait for it.");
  assert.deepEqual(short(days(notes, both)), [["27 Dec", 0, 0, 0], ["28 Dec to 31 Dec", 869, 0, 869]], "and nothing is left out once it is back");
  assert.equal(notedOn(notes), "Noted on 31 Dec, 07:00 UTC.");
  const never = [at(0, count(1, 0)), at(1, count(2, 0))];
  assert.equal(notedOn(never), "Noted on 28 Dec, 01:00 UTC. XLM was not noted yet. “Together” and the bars wait for it.");
  assert.deepEqual([tableOf(never).day[0], tableOf(never).all[0], days(never, both)], [["Staked", "$2.00", "–", "–"], ["Staked", "$2.00", "–", "–"], []]);
});

test("a market that is made later is right from its first note on, also as a third board", (t) => {
  const pairs = PAIRS as Record<string, (typeof PAIRS)["btc"]>;
  pairs.third = { ...PAIRS.btc, name: "Third" };
  t.after(() => delete pairs.third);
  const since = MIDNIGHT + 20 * HOUR, all = [at(-1, count(50, 40), count(5, 5)), at(0, count(60, 50), count(5, 5)), at(1, count(60, 50), count(5, 5)), at(24, count(90, 70), count(25, 5)), at(25, count(100, 70), count(25, 5))];
  const third = [undefined, undefined, undefined, count(8, 9, { since }), count(10, 9, { since })];
  const notes = all.map((note, i) => ({ ...note, boards: { ...note.boards, ...(third[i] && { third: third[i] }) } }));
  const { heads, until, day, all: whole } = tableOf(notes, [...both, "third" as Board]);
  assert.deepEqual([heads, until], [["Last 24 hours", "Bitcoin", "XLM", "Third", "Together"], "until 29 Dec, 01:00"]);
  assert.deepEqual(day.slice(0, 5), [
    ["Staked", "$40.00", "$20.00", "$10.00", "$70.00"],
    ["Paid out", "$20.00", "$0.00", "$9.00", "$29.00"],
    ["Kept", "$20.00", "$20.00", "$1.00", "$41.00"],
    ["Kept per $100", "$50.00", "$100.00", "$10.00", "$58.57"],
    ["In our tests", "$4.00", "$13.00", "–", "–"],
  ]);
  assert.deepEqual(whole[2], ["Kept", "$30.00", "$20.00", "$1.00", "$51.00"]);
  assert.deepEqual(short(days(notes, [...both, "third" as Board])), [["27 Dec", 65, 55, 10], ["28 Dec", 58, 29, 29], ["29 Dec", 12, 0, 12]]);
});

test("the rows of a day: each board, both together, and the share next to that of our tests", () => {
  const notes = [at(0, count(100, 50), count(10, 10)), at(24, count(300, 280, { held: units(1020), owed: units(50) }), count(110, 97))];
  assert.deepEqual(tableOf(notes).day, [
    ["Staked", "$200.00", "$100.00", "$300.00"],
    ["Paid out", "$230.00", "$87.00", "$317.00"],
    ["Kept", "−$30.00", "$13.00", "−$17.00"],
    ["Kept per $100", "−$15.00", "$13.00", "−$5.67"],
    ["In our tests", "$4.00", "$13.00", "$7.00"],
    ["Pool", "$970", "$1,013", "$1,983"],
    ["Of what it was given", "97.0%", "101.3%", "99.2%"],
  ]);
  assert.deepEqual(tableOf([at(0, count(5, 5)), at(24, count(5, 5))]).day.slice(3, 5).map((row) => row[1]), ["–", "–"], "no share of nothing");
});

test("what a pool was given has the stakes of open taps, and what was taken out is no loss of it", () => {
  const open = count(100, 50, { held: units(1055), owed: units(20) });
  assert.deepEqual(pool([at(0, open)], "btc"), { holds: 1035, given: 1005 });
  assert.deepEqual(pool([at(0, open), at(1, count(100, 50, { held: units(150) }))], "btc"), { holds: 150, given: 100 });
  assert.equal(pool([at(0, open)], "xlm"), undefined);
});

test("the share of our tests is the one in the evidence", () => {
  const read = (file: string) => readFileSync(new URL(`../../../evidence/${file}`, import.meta.url), "utf8");
  const kept = -Number(/blindly, all over the board: (-[\d.]+)%/.exec(read("odds-bitcoin.txt"))![1]);
  const back = Number(/^all +([\d.]+)% back/m.exec(read("odds-xlm.txt"))![1]);
  assert.deepEqual({ btc: Math.round(kept), xlm: Math.round(100 - back) }, TESTED);
});

test("a loss of over a tenth is found, by the hour and added up over a day", () => {
  const lost = (all: Note[]) => {
    const loss = lossOf(all, "btc");
    return loss && [loss.since, loss.lost, loss.holds];
  };
  // A pool of $1,000 loses $5 each hour.
  const all = Array.from({ length: 30 }, (_, i) => at(i, count(10 * i, 15 * i)));
  assert.equal(all.findIndex((_, i) => lost(all.slice(0, i + 1))), 20);
  assert.deepEqual(lost(all.slice(0, 21)), [all[1]!.at, 95, 900]);
  assert.equal(lost(all.map((note, i) => (i === 19 ? { ...note, boards: { btc: { ...note.boards.btc!, isTold: true as const } } } : note)).slice(0, 25)), undefined, "what was told is no news");
  assert.equal(lost(Array.from({ length: 60 }, (_, i) => at(i, count(10 * i, 13 * i)))), undefined, "7% a day");
  assert.equal(lost([at(0, count(500, 600)), at(25, count(900, 1000))]), undefined, "what was lost before that day is no news either");
  assert.equal(lossOf(all, "xlm"), undefined);
  assert.deepEqual(lost([...all, at(30, count(10, 200, { since: MIDNIGHT + 29 * HOUR }))]), [MIDNIGHT + 29 * HOUR, 190, 810], "another market has a pool of its own");
  assert.deepEqual(lost([at(0, count(0, 0)), at(70, count(10, 150))]), [MIDNIGHT + 2000, 140, 860], "over hours without a note");
});

test("money put in or taken out neither hides a loss nor makes one", () => {
  /** Each hour: how much is put in, and how much is lost then. */
  const lost = (hours: [number, number][], holds = 400_000) => {
    let paid = 0;
    const all = [at(0, count(0, 0, { held: units(holds) }))];
    hours.forEach(([moved, loss], i) => all.push(at(i + 1, count(0, (paid += loss), { held: units((holds += moved - loss)) }))));
    return lossOf(all, "btc")?.lost;
  };
  assert.equal(lost([[-360_000, 0], [0, 36_000]]), 36_000);
  assert.equal(lost([[-360_000, 36_000]]), 36_000, "in one hour");
  assert.equal(lost([[3_600_000, 0], [0, 50_000]]), undefined);
  assert.equal(lost([[0, 24_000], [-200_000, 0]]), undefined);
  assert.equal(lost([[400_000, 60_000]]), 60_000);
  assert.equal(lost([[400_000, 20_000]], 0), undefined, "the first money of a pool");
  assert.equal(lost([[-399_999, 0], [1, -50], [0, 0]]), undefined);
});

test("a market that takes the place of another goes on from its sums, and leaves the other board alone", () => {
  const made = { since: MIDNIGHT + 3 * HOUR };
  const notes = [at(0, count(100, 90), count(50, 20)), at(2, count(110, 90), count(60, 25)), at(4, count(120, 90), count(5, 9, { ...made, owed: units(1) })), at(24, count(130, 90), count(8, 9, made)), at(25, count(131, 90), count(9, 9, made))];
  assert.deepEqual(short(days(notes, both)), [["27 Dec", 150, 110, 40], ["28 Dec", 48, 14, 34], ["29 Dec", 2, 0, 2]]);
  assert.deepEqual(days(notes, ["btc"]).map(({ staked }) => staked), [100, 30, 1]);
  const long = [...notes, ...Array.from({ length: 300 }, (_, i) => at(26 + i, count(131, 90), count(9, 9, made)))];
  assert.deepEqual(days(trim(long), both), days(long, both), "and its last note is kept");
});

test("old hours are dropped, and nothing changes by it, also after a long outage", () => {
  const long = Array.from({ length: 24 * 40 }, (_, i) => at(i - 7, count(10 * i, 14 * i)));
  const away = [...long, at(24 * 45, count(9700, 13_500)), at(24 * 45 + 1, count(9710, 13_510))];
  for (const notes of [long, away]) {
    const kept = trim(notes);
    assert.deepEqual([days(kept, ["btc"]), lastDay(kept, ["btc"]), lossOf(kept, "btc")], [days(notes, ["btc"]), lastDay(notes, ["btc"]), lossOf(notes, "btc")]);
    assert.ok(kept.length < 250, String(kept.length));
  }
});

test("the chart's lines are round, reach every bar and have one at nothing", () => {
  for (const sums of [[12, -340], [0], [-3, -7], [4000, 12], [0.02, 0.01], [-0.5, 9.99]]) {
    const lines = scaleOf(sums);
    assert.ok(lines[0]! >= Math.max(...sums, 0) - 1e-9 && lines.at(-1)! <= Math.min(...sums, 0) + 1e-9, String(lines));
    assert.ok(lines.some((sum) => Math.abs(sum) < 1e-9) && lines.length > 1 && lines.length < 7, String(lines));
  }
  assert.deepEqual(scaleOf([12, -340]), [200, 0, -200, -400]);
  assert.deepEqual([dollars(-1234.5), dollars(0)], ["−$1,234.50", "$0.00"]);
});
