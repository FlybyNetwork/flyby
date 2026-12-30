import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Board, type Count, DAY, days, flow, HOUR, lastDay, type Note, pool, readNotes, sinceStart, TESTED, trim } from "./income.ts";
import { barsOf, dollars, named, notedOn, partOf, saysOf, scaleOf, tableOf, testedOf } from "./income-page.ts";
import { DOLLAR, oddsOf, PAIRS, TIGHTER } from "./market.ts";

const MIDNIGHT = Date.UTC(2026, 11, 28), MADE = MIDNIGHT - 10 * HOUR;
const both: Board[] = ["btc", "xlm"];
// The sums below are worked out with these, whatever our tests say.
const tested: Record<string, number> = { btc: 4, xlm: 13, third: 9 };
/** Of every market in the notes, by its address. */
const figures = (notes: Note[]) => Object.fromEntries(notes.flatMap(({ boards, before }) => [...Object.entries(boards).map(([name, one]) => [name, [one]] as const), ...Object.entries(before ?? {})].flatMap(([name, all]) => all.map((one) => [one.app, tested[name]!]))));
const units = (sum: number) => String(BigInt(Math.round(sum * 100)) * (DOLLAR / 100n));
const count = (staked: number, paid: number, more: Partial<Count> = {}): Count =>
  ({ taps: String(staked), staked: units(staked), paid: units(paid), held: units(1000 + staked - paid), owed: "0", since: MADE, app: String(more.since ?? MADE), ...more });
const at = (hours: number, btc: Count, xlm?: Count): Note => ({ at: MIDNIGHT + hours * HOUR + 2000, boards: { btc, ...(xlm && { xlm: { ...xlm, app: `xlm ${xlm.app}` } }) } });
const of = (notes: Note[], boards = both) => ({ boards, notes, tested: figures(notes) });
const short = (flows: ReturnType<typeof days>) => flows.map((flow) => [named(flow), flow.staked, flow.paid, flow.kept]);

test("each day has what came in and went out in it, a loss with its sign", () => {
  const notes = [at(-5, count(50, 20)), at(0, count(100, 90)), at(1, count(110, 95)), at(24, count(300, 340)), at(30, count(310, 340))];
  assert.deepEqual(short(days(notes, ["btc"])), [["27 Dec", 100, 90, 10], ["28 Dec", 200, 250, -50], ["29 Dec", 10, 0, 10]]);
  const all = days(notes, ["btc"]);
  assert.equal(all.reduce((sum, { kept }) => sum + kept, 0), flow(notes, undefined, notes.at(-1)!, ["btc"]).kept, "nothing is lost between the days");
  assert.equal(saysOf(all[1]!), "28 Dec: $200.00 staked, $250.00 paid out. The house lost $50.00.");
  assert.equal(saysOf(all[0]!), "27 Dec, from 14:00 UTC: $100.00 staked, $90.00 paid out. The house kept $10.00.");
  assert.equal(saysOf(all[2]!), "29 Dec, until 06:00 UTC: $10.00 staked, $0.00 paid out. The house kept $10.00.");
});

test("a day says which part of it was noted, if not all", () => {
  const all = days([at(24, count(240, 0, { since: MIDNIGHT + 5 * 60_000 })), at(30, count(300, 0, { since: MIDNIGHT + 5 * 60_000 }))], ["btc"]);
  assert.deepEqual(all.map(partOf), ["28 Dec, from 00:05 UTC", "29 Dec, until 06:00 UTC"]);
  const lines = (...all: Note[]) => days([at(-24, count(0, 0, { since: MADE - DAY })), ...all], ["btc"]).slice(1).map(partOf);
  const minute = 1 / 60;
  // XLM didn't answer at midnight, so there is another note a minute later.
  assert.deepEqual(lines(at(0, count(1, 0)), at(minute, count(2, 0))), ["27 Dec", "28 Dec, until 00:01 UTC"]);
  assert.deepEqual(lines(at(9 * minute, count(1, 0)), at(24, count(2, 0))), ["27 Dec, until 28 Dec, 00:09 UTC", "28 Dec, from 00:09 UTC"]);
  const [short] = days([at(3, count(1, 0, { since: MIDNIGHT + 2 * HOUR }))], ["btc"]);
  assert.equal(partOf(short!), "28 Dec, from 02:00, until 03:00 UTC");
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

test("the last 24 hours start at the note nearest to a day before, and say how long they were", () => {
  const notes = [at(1, count(10, 0)), at(2, count(20, 0)), at(3, count(30, 0)), at(26, count(90, 0))];
  const told = (all: Note[]) => {
    const its = lastDay(all, ["btc"]);
    return its && [its.from, its.staked];
  };
  assert.deepEqual(told(notes), [notes[1]!.at, 70]);
  assert.deepEqual(told(notes.filter((note) => note !== notes[1])), [notes[0]!.at, 80], "or the nearest");
  assert.equal(told([at(-2, count(1, 0)), notes[3]!]), undefined, "but not one of four hours off");
  assert.deepEqual(tableOf(of([at(0, count(10, 0)), at(24.3, count(90, 0))])).under, ["until 29 Dec, 00:18", "24 h 18 min", "", ""]);
  assert.deepEqual(tableOf(of([at(0, count(10, 0)), at(24, count(90, 0))])).under[1], "");
  assert.deepEqual(told([notes[0]!]), [MADE, 10], "a market of eleven hours");
  const ago = (ms: number) => told([{ at: notes[3]!.at - DAY - ms, boards: { btc: count(1, 0) } }, notes[3]!])?.[1];
  assert.deepEqual([ago(2 * HOUR), ago(2 * HOUR + 1), ago(-2 * HOUR), ago(-2 * HOUR - 1)], [89, undefined, 89, undefined]);
  assert.equal(told([notes[3]!]), undefined, "one of 36 hours that was never noted before");
  assert.deepEqual([sinceStart(notes, ["btc"])!.from, sinceStart(notes, ["btc"])!.staked], [MADE, 90]);
});

test("without a note from a day before the page says so, and when the last 24 hours are back", () => {
  const notes = [at(-40, count(1, 0, { since: MADE - 9 * DAY }), count(1, 0)), ...Array.from({ length: 30 }, (_, i) => at(i + 0.3, count(i, 0, { since: MADE - 9 * DAY }), count(i, 0, { since: MADE + 8 * HOUR })))];
  assert.equal(notedOn(of(notes.slice(1, 3))), "Noted on 28 Dec, 01:18 UTC. There is no note from about a day before for Bitcoin, Together. The last 24 hours should be back on 28 Dec, 23:00 UTC.");
  const since = notes.slice(1).findIndex((_, i) => lastDay(notes.slice(1, i + 2), both));
  assert.equal(since, 22, "at 22:18 already, as this program is always late");
  assert.equal(notedOn(of(notes.slice(1, 25))), "Noted on 28 Dec, 23:18 UTC.");
});

test("a note stands for midnight for ten minutes, and the bars are of the last 30 days", () => {
  const late = (ms: number) => days([at(-3, count(1, 0)), { at: MIDNIGHT + ms, boards: { btc: count(5, 0) } }, at(20, count(9, 0))], ["btc"]).map((flow) => [named(flow), flow.staked]);
  assert.deepEqual(late(600_000), [["27 Dec", 5], ["28 Dec", 4]]);
  assert.deepEqual(late(600_001), [["27 Dec to 28 Dec", 9]]);
  const all = days(Array.from({ length: 31 }, (_, i) => at(24 * i, count(i, 0))), ["btc"]);
  assert.deepEqual([all.length, barsOf(all).length, barsOf(all)[0], barsOf(all.slice(1)).length], [31, 30, all[1], 30]);
});

test("a board that joins late, or didn't answer, is counted only between notes that have it", () => {
  const old = { since: MADE - 8 * DAY };
  // XLM's market is nine days old, was not noted until now, and nobody played on it today.
  const late = [at(0, count(100, 90)), at(1, count(110, 95)), at(24, count(150, 100)), at(25, count(160, 100), count(5000, 5600, old))];
  const { day, start, all } = tableOf(of(late));
  assert.deepEqual(day[0], ["Staked", "$50.00", "–", "–"]);
  assert.deepEqual([start, all[0]], [["In this session", "27 Dec to 29 Dec", "19 Dec to 29 Dec", "19 Dec to 29 Dec"], ["Staked", "$160.00", "$5,000.00", "$5,160.00"]]);
  assert.deepEqual(day[4], ["In our tests", "$4.00", "–", "–"]);
  assert.deepEqual(short(days(late, both)), [["19 Dec to 29 Dec", 5160, 5700, -540]], "no day gets what it can't be told of");
  const later = [...late, at(48, count(170, 100), count(5010, 5600, old)), at(49, count(171, 100), count(5010, 5600, old))];
  assert.deepEqual(short(days(later, both)), [["19 Dec to 29 Dec", 5180, 5700, -520], ["30 Dec", 1, 0, 1]]);
  assert.deepEqual(tableOf(of(later)).day[0], ["Staked", "$11.00", "$10.00", "$21.00"]);

  const gap = [at(0, count(0, 0), count(0, 0)), at(1, count(5, 0), count(10, 0)), at(2, count(6, 0)), at(3, count(7, 0), count(30, 0))];
  assert.deepEqual(tableOf(of(gap.slice(0, 3))).day.map((row) => row[2]), ["–", "–", "–", "–", "–", "–", "–"], "not in the newest note");
  assert.deepEqual(tableOf(of(gap.slice(0, 3))).day[0], ["Staked", "$6.00", "–", "–"]);
});

test("our tests' share of all together lies between the boards', though their last 24 hours begin at other notes", () => {
  // XLM is missing for three hours a day before, and Bitcoin was played just then.
  const notes = Array.from({ length: 27 }, (_, i) => at(i, count(i < 1 ? 0 : 500, 0), i > 0 && i < 4 ? undefined : count(i < 26 ? 0 : 10, 0)));
  assert.deepEqual(tableOf(of(notes)).day[4], ["In our tests", "$4.00", "$13.00", "$4.18"]);
});

test("a market that is first noted hours after it was made has a day whenever all together have", () => {
  const made = { since: MIDNIGHT + 12 * HOUR + 60_000 };
  for (const first of [14, 16, 20, 30]) {
    const notes = Array.from({ length: 60 }, (_, i) => at(i, count(i, 0, { since: MADE - 9 * DAY }), i < first ? undefined : count(i, 0, made)));
    for (let i = first; i < 60; i++) {
      const [, bitcoin, xlm, together] = tableOf(of(notes.slice(0, i + 1))).day[0]!;
      assert.ok(together === "–" || (xlm !== "–" && bitcoin !== "–"), `first at ${first}, now ${i}: ${bitcoin} ${xlm} ${together}`);
      if (i > 24) assert.equal(bitcoin, "$24.00");
    }
  }
});

test("a board that can't be counted is missing, and the others stay", () => {
  const good = at(24, count(90, 0), count(9, 0));
  const file = [at(0, count(10, 0), count(5, 0)), { ...good, boards: { ...good.boards, xlm: { ...good.boards.xlm, paid: null }, moon: count(1, 0) } }, null, { boards: {} }];
  const notes = readNotes({ notes: file });
  assert.deepEqual(tableOf(of(notes)).day[0], ["Staked", "$80.00", "–", "–"]);
  assert.match(notedOn(of(notes)), /XLM was last noted on 28 Dec, 00:00 UTC/);
  assert.throws(() => readNotes({}));
});

test("a board that is missing for days leaves the other its days, and the page says so", () => {
  const notes = Array.from({ length: 80 }, (_, i) => at(i, count(10 * i, 0), i < 14 || i > 76 ? count(i, 0) : undefined));
  const away = notes.slice(0, 77);
  assert.deepEqual(short(days(away, ["btc"])).map(([day, staked]) => [day, staked]), [["27 Dec", 0], ["28 Dec", 240], ["29 Dec", 240], ["30 Dec", 240], ["31 Dec", 40]]);
  assert.deepEqual(short(days(away, both)), [["27 Dec", 0, 0, 0], ["28 Dec", 143, 0, 143]]);
  assert.equal(notedOn(of(away)), "Noted on 31 Dec, 04:00 UTC. XLM was last noted on 28 Dec, 13:00 UTC. “Together” and the bars wait for it.");
  assert.deepEqual(short(days(notes, both)), [["27 Dec", 0, 0, 0], ["28 Dec to 31 Dec", 869, 0, 869]], "and nothing is left out once it is back");
  assert.equal(notedOn(of(notes)), "Noted on 31 Dec, 07:00 UTC. There is no note from about a day before for XLM, Together. The last 24 hours should be back on 1 Jan, 04:00 UTC.");
  const never = [at(0, count(1, 0)), at(1, count(2, 0))];
  assert.equal(notedOn(of(never)), "Noted on 28 Dec, 01:00 UTC. XLM was not noted yet. “Together” and the bars wait for it.");
  assert.equal(notedOn(of(never, ["btc"])), "Noted on 28 Dec, 01:00 UTC.");
  assert.deepEqual(tableOf(of(never, ["btc"])).day[0], ["Staked", "$2.00", "$2.00"], "a session without that market");
  assert.deepEqual([tableOf(of(never)).day[0], tableOf(of(never)).all[0], days(never, both)], [["Staked", "$2.00", "–", "–"], ["Staked", "$2.00", "–", "–"], []]);
});

test("a market that is made later is right from its first note on, also as a third board", (t) => {
  const pairs = PAIRS as Record<string, (typeof PAIRS)["btc"]>;
  pairs.third = { ...PAIRS.btc, name: "Third" };
  t.after(() => delete pairs.third);
  const since = MIDNIGHT + 20 * HOUR, all = [at(-1, count(50, 40), count(5, 5)), at(0, count(60, 50), count(5, 5)), at(1, count(60, 50), count(5, 5)), at(24, count(90, 70), count(25, 5)), at(25, count(100, 70), count(25, 5))];
  const third = [undefined, undefined, undefined, count(8, 9, { since }), count(10, 9, { since })];
  const notes = all.map((note, i) => ({ ...note, boards: { ...note.boards, ...(third[i] && { third: third[i] }) } }));
  const { heads, under, day, all: whole } = tableOf(of(notes, [...both, "third" as Board]));
  assert.deepEqual([heads, under], [["Last 24 hours", "Bitcoin", "XLM", "Third", "Together"], ["until 29 Dec, 01:00", "", "", "5 h 0 min", ""]]);
  assert.deepEqual(day.slice(0, 5), [
    ["Staked", "$40.00", "$20.00", "$10.00", "$70.00"],
    ["Paid out", "$20.00", "$0.00", "$9.00", "$29.00"],
    ["Kept", "$20.00", "$20.00", "$1.00", "$41.00"],
    ["Kept per $100", "$50.00", "$100.00", "$10.00", "$58.57"],
    ["In our tests", "$4.00", "$13.00", "$9.00", "$7.29"],
  ]);
  assert.deepEqual(whole[2], ["Kept", "$30.00", "$20.00", "$1.00", "$51.00"]);
  assert.deepEqual(short(days(notes, [...both, "third" as Board])), [["27 Dec", 65, 55, 10], ["28 Dec", 58, 29, 29], ["29 Dec", 12, 0, 12]]);
});

test("the rows of a day: each board, both together, and the share next to that of our tests", () => {
  const notes = [at(0, count(100, 50), count(10, 10)), at(24, count(300, 280, { held: units(1020), owed: units(50) }), count(110, 97))];
  assert.deepEqual(tableOf(of(notes)).day, [
    ["Staked", "$200.00", "$100.00", "$300.00"],
    ["Paid out", "$230.00", "$87.00", "$317.00"],
    ["Kept", "−$30.00", "$13.00", "−$17.00"],
    ["Kept per $100", "−$15.00", "$13.00", "−$5.67"],
    ["In our tests", "$4.00", "$13.00", "$7.00"],
    ["Pool", "$970", "$1,013", "$1,983"],
    ["Of what it was given", "97.0%", "101.3%", "99.2%"],
  ]);
  assert.deepEqual(tableOf(of([at(0, count(5, 5)), at(24, count(5, 5))])).day.slice(3, 5), [["Kept per $100", "–", "–", "–"], ["In our tests", "$4.00", "–", "–"]], "nobody played that day");
});

test("what a pool was given has the stakes of open taps, and what was taken out is no loss of it", () => {
  const open = count(100, 50, { held: units(1055), owed: units(20) });
  assert.deepEqual(pool([at(0, open)], "btc"), { holds: 1035, given: 1005 });
  assert.deepEqual(pool([at(0, open), at(1, count(100, 50, { held: units(150) }))], "btc"), { holds: 150, given: 100 });
  assert.equal(pool([at(0, open)], "xlm"), undefined);
});

test("the share of our tests is the one in the evidence", () => {
  const evidence = (file: string) => readFileSync(new URL(`../../../evidence/${file}`, import.meta.url), "utf8");
  const back = (file: string) => /^all +(.*)$/m.exec(evidence(file))![1]!.match(/[\d.]+(?= ±)/g)![3];
  const said = ({ btc, xlm }: Record<Board, number>) => [btc, xlm].map((kept) => (100 - kept).toFixed(1));
  assert.deepEqual(said(TESTED.testnet), [back("odds-bitcoin-testnet.txt"), back("odds-xlm-testnet.txt")]);
  assert.deepEqual(said(TESTED.tighter), [back("odds-bitcoin-replay.txt"), back("odds-xlm-replay.txt")]);
  // New settings need a new recording.
  const played = (file: string) => Object.fromEntries([.../^Settings: (.*)$/m.exec(evidence(file))![1]!.matchAll(/(\w+) (\d+)/g)].map(([, key, value]) => [key, BigInt(value!)]));
  for (const [coin, of] of [["btc", "odds-bitcoin"], ["xlm", "odds-xlm"]] as const) {
    const { feed, name, mostLost, digits, file: _, ...asked } = PAIRS[coin];
    assert.deepEqual(played(`${of}-testnet.txt`), asked, `${name}'s odds aren't those of the evidence`);
    assert.deepEqual(played(`${of}-replay.txt`), { ...asked, ...TIGHTER[coin] }, `${name}'s tighter odds aren't those of the evidence`);
  }
  const one = sinceStart([at(0, count(10, 9))], ["btc"])!, app = one.apps[0]!;
  assert.deepEqual([testedOf({ [app]: -3 }, one), testedOf({ [app]: 0 }, one), testedOf({ other: 4 }, one), testedOf(undefined, one), testedOf({ [app]: 4 })], ["−$3.00", "$0.00", "–", "–", "–"]);
  // A market may be older than our newest odds.
  const old = { ...PAIRS.btc, ...TIGHTER.btc };
  assert.deepEqual([PAIRS.btc, old, { ...old, more: 141n }, { ...PAIRS.btc, wildest: 1n }].map((one) => oddsOf("btc", one)), ["testnet", "tighter", undefined, undefined]);
});

test("a market that takes the place of another goes on from its sums, and leaves the other board alone", () => {
  const made = { since: MIDNIGHT + 3 * HOUR };
  const notes = [at(0, count(100, 90), count(50, 20)), at(2, count(110, 90), count(60, 25)), at(4, count(120, 90), count(5, 9, { ...made, owed: units(1) })), at(24, count(130, 90), count(8, 9, made)), at(25, count(131, 90), count(9, 9, made))];
  assert.deepEqual(short(days(notes, both)), [["27 Dec", 150, 110, 40], ["28 Dec", 48, 14, 34], ["29 Dec", 2, 0, 2]]);
  assert.deepEqual(days(notes, ["btc"]).map(({ staked }) => staked), [100, 30, 1]);
  const long = [...notes, ...Array.from({ length: 300 }, (_, i) => at(26 + i, count(131, 90), count(9, 9, made)))];
  assert.deepEqual(days(trim(of(long)), both), days(long, both), "and its last note is kept");
});

test("what our tests say stands only by what was staked in a market with those odds", () => {
  const made = { since: MIDNIGHT + 30 * HOUR };
  const notes = [at(0, count(100, 90)), at(24, count(120, 100)), at(48, count(30, 20, made)), at(72, count(50, 40, made))];
  notes[2]!.before = { btc: [count(125, 100)] };
  const its = { [notes[2]!.boards.btc!.app]: -2 };
  assert.deepEqual(days(notes, ["btc"]).map((flow) => [flow.staked, testedOf(its, flow)]), [[100, "–"], [20, "–"], [35, "–"], [20, "−$2.00"]]);
  assert.equal(testedOf(its, sinceStart(notes, ["btc"])), "–");
});

test("old hours are dropped, and nothing changes by it, also after a long outage", () => {
  const long = Array.from({ length: 24 * 40 }, (_, i) => at(i - 7, count(10 * i, 14 * i)));
  const away = [...long, at(24 * 45, count(9700, 13_500)), at(24 * 45 + 1, count(9710, 13_510))];
  for (const notes of [long, away]) {
    const kept = trim(of(notes));
    assert.deepEqual([days(kept, ["btc"]), lastDay(kept, ["btc"])], [days(notes, ["btc"]), lastDay(notes, ["btc"])]);
    assert.ok(kept.length < 250, String(kept.length));
  }
});

test("the last note with every market stays, also if each of them was noted once more by itself", () => {
  const boards = [...both, "third"] as Board[];
  const without = (hours: number, ...away: string[]) => ({ at: MIDNIGHT + hours * HOUR + 2000, boards: Object.fromEntries(boards.filter((name) => !away.includes(name)).map((name) => [name, count(10 * hours, 0)])) });
  const notes = [without(4), without(5), without(6, "third"), without(7, "xlm"), ...Array.from({ length: 300 }, (_, i) => without(8 + i, "xlm", "third"))];
  assert.equal(sinceStart(trim({ boards, notes }), boards)!.staked, 150);
});

test("a whole day is told as one, however a browser joins a day and a time", (t) => {
  const notes = [at(0, count(0, 0)), at(6, count(1, 0)), at(24, count(1, 0)), at(30, count(2, 0))];
  const told = () => [...days(notes, ["btc"]).map(partOf), notedOn(of(notes, ["btc"]))];
  const here = told();
  assert.deepEqual(here.slice(1), ["28 Dec", "29 Dec, until 06:00 UTC", "Noted on 29 Dec, 06:00 UTC."]);
  // As Safari has it.
  const own = Date.prototype.toLocaleString;
  for (const name of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"] as const) {
    const real = Date.prototype[name];
    t.mock.method(Date.prototype, name, function (this: Date, ...how: Parameters<typeof own>) {
      return real.apply(this, how).replace(/(\d [A-Z][a-z]+), /, "$1 at ");
    });
  }
  assert.equal(new Date(MIDNIGHT).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }), "28 Dec at 00:00");
  assert.deepEqual(told(), here);
});

test("a market that comes back goes on from its own sums", () => {
  const other = { since: MIDNIGHT + HOUR };
  const notes = [at(1, count(1000, 0)), at(2, count(10, 0, other)), at(24, count(12, 0, other)), at(30, count(1010, 0)), at(48, count(1015, 0)), at(49, count(13, 0, other))];
  assert.equal(sinceStart(notes.slice(0, 4), ["btc"])!.staked, 1022);
  assert.deepEqual(days(notes, ["btc"]).map(({ staked }) => staked), [1012, 15, 1]);
});

test("a board's last note stays for as long as it is away, and its sums with it", () => {
  const away = Array.from({ length: 400 }, (_, i) => at(i, count(10 * i, 0), i < 14 ? count(10 * i, 0) : undefined));
  const back = (more: Partial<Count>, xlm: number) => [...away, at(400, count(4000, 0), count(xlm, 0, more)), at(401, count(4010, 0), count(xlm, 0, more))];
  const told = (notes: Note[]) => [notedOn(of(notes)), ...[["xlm"], both].map((names) => sinceStart(notes, names as Board[])!.staked)];
  // As the keeper does: after each note.
  const kept = (notes: Note[]) => notes.reduce<Note[]>((all, note) => trim(of([...all, note])), []);
  assert.deepEqual(told(kept(away)), ["Noted on 13 Jan, 15:00 UTC. XLM was last noted on 28 Dec, 13:00 UTC. “Together” and the bars wait for it.", 130, 260]);
  assert.deepEqual(told(kept(back({}, 140))).slice(1), [140, 4150], "the same market came back");
  assert.deepEqual(told(kept(back({ since: MIDNIGHT + 399 * HOUR }, 1))).slice(1), [131, 4141], "another took its place");
  assert.deepEqual(days(kept(back({}, 140)), both), days(back({}, 140), both));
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

test("whatever happens to the markets and the notes, every sum adds up and the page can be drawn", (t) => {
  const pairs = PAIRS as Record<string, (typeof PAIRS)["btc"]>;
  pairs.third = { ...PAIRS.btc, name: "Third" };
  t.after(() => delete pairs.third);
  const three = [...both, "third"] as Board[];
  let seed = 7;
  const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
  /** What was played in a market. `told` is that when it last answered: more can't be known once it is gone. */
  interface Played { since: number; staked: number; paid: number; told?: number; isGone?: boolean }
  const sumOf = (all: Played[]) => all.reduce((sum, { told = 0 }) => sum + told, 0);
  const seen = { whole: 0, half: 0, replaced: 0, back: 0, lost: 0, gone: 0 };
  for (let history = 0; history < 8; history++) {
    const boards = three.slice(0, 1 + Math.floor(random() * 3));
    /** The market of each board, and those that were there before. */
    const markets = boards.map((name) => ({ name, since: Math.floor(random() ** 3 * 50) * HOUR + Math.floor(random() * 60) * 60_000, now: { since: 0, staked: 0, paid: 0 } as Played, others: [] as Played[], away: random() < 0.6 ? Math.floor(random() * 12) : 0 }));
    let kept: Note[] = [], all: Note[] = [], outage = 0;
    /** By a new market, or by one that was there before. */
    const replace = (one: (typeof markets)[number], now: number) => {
      const back = random() < 0.4 && !one.others[0]?.isGone ? one.others.shift() : undefined;
      // One that never answered is in no note, so nobody knows of it.
      if (one.now.told !== undefined) one.others.push(one.now);
      one.now = back ?? { since: now - 1000, staked: 0, paid: 0 };
      one.since = one.now.since;
      seen[back ? "back" : "replaced"]++;
    };
    const play = (one: Played) => {
      one.staked += Math.floor(random() * 50);
      one.paid += Math.floor(random() * 50);
    };
    const note = (now: number) => {
      const answer = markets.filter((one) => now > one.since && one.away < 0);
      if (!answer.length) return;
      const countOf = ({ since, staked, paid }: Played) => count(staked, paid, { since: MIDNIGHT + since });
      const before = markets.map(({ name, others }) => [name, others.filter((one) => !one.isGone && one.told !== one.staked).map(countOf)] as const).filter(([, all]) => all.length);
      for (const one of answer) one.now.told = one.now.staked;
      for (const one of markets.flatMap(({ others }) => others)) if (!one.isGone) one.told = one.staked;
      const next: Note = { at: MIDNIGHT + now, boards: Object.fromEntries(answer.map((one) => [one.name, countOf(one.now)])), ...(before.length && { before: Object.fromEntries(before) }) };
      all = [...all, next];
      kept = trim({ boards, notes: [...kept, next] });
    };
    for (let hour = 0; hour < 400; hour++) {
      const now = hour * HOUR + (random() < 0.1 ? Math.floor(random() * 30 * 60_000) : 2000);
      if (random() < 0.008) outage = 1 + Math.floor(random() * 40);
      for (const one of markets) {
        if (now <= one.since) continue;
        if (random() < 0.012) one.away = 1 + Math.floor(random() ** 4 * 350);
        one.away--;
        play(one.now);
        for (const old of one.others) {
          // What was open is settled, or the contract is gone.
          if (random() < 0.03) play(old);
          if (random() < 0.003 && !old.isGone) seen.gone += Number((old.isGone = true));
        }
      }
      if (outage-- > 0) continue;
      if (random() < 0.001) {
        // The file couldn't be read: only what the markets themselves still say is known.
        [kept, all] = [[], []];
        for (const one of markets) [one.others, one.now.told] = [[], undefined];
        seen.lost++;
      }
      note(now);
      // Replaced within the hour, now and then twice.
      for (const one of markets) for (let k = 1; k < 3 && now > one.since && random() < (k < 2 ? 0.01 : 0.5); k++) {
        play(one.now);
        replace(one, now + (markets.indexOf(one) * 2 + k) * 240_000);
        note(now + (markets.indexOf(one) * 2 + k) * 240_000);
        play(one.now);
      }
      if (!kept.length || random() > (hour < 60 ? 0.6 : 0.06)) continue;

      const its = of(kept, boards), where = `history ${history}, hour ${hour}`;
      const table = tableOf(its);
      assert.doesNotMatch(JSON.stringify([table, notedOn(its), days(kept, boards).map(saysOf)]), /NaN|Infinity|undefined|Invalid|null/, where);
      for (const names of [...boards.map((name) => [name]), boards]) {
        const start = sinceStart(kept, names), lines = days(kept, names);
        assert.deepEqual([start, lastDay(kept, names), lines], [sinceStart(all, names), lastDay(all, names), days(all, names)], `${where}: what was dropped was not needed`);
        assert.equal(lines.reduce((sum, { staked }) => sum + staked, 0), start?.staked ?? 0, where);
        lines.forEach((line, i) => {
          assert.ok(line.staked >= 0 && line.paid >= 0 && line.until > line.from && (!i || line.from === lines[i - 1]!.until), where);
          assert.equal(line.stakes.reduce((sum, one) => sum + one, 0), line.staked, where);
        });
        if (names.length === 1) {
          // One that doesn't answer now is told as it was when it last did.
          const one = markets.find(({ name }) => name === names[0])!;
          if (kept.at(-1)!.boards[one.name]) assert.equal(start!.staked, sumOf([one.now, ...one.others]), where);
        }
      }
      const together = lastDay(kept, boards);
      if (!together) {
        seen.half++;
        continue;
      }
      seen.whole++;
      assert.equal(sinceStart(kept, boards)!.staked, sumOf(markets.flatMap((one) => [one.now, ...one.others])), where);
      assert.ok(boards.every((name) => lastDay(kept, [name])), `${where}: a board without a day of its own`);
      const shares = boards.map((name) => tested[name]!);
      for (const flow of [together, sinceStart(kept, boards)!, ...days(kept, boards)]) {
        if (!flow.staked) continue;
        const share = Number(testedOf(its.tested, flow).slice(1) || NaN);
        // Two markets of one board may have had different odds.
        if (flow.apps.some((app, i) => !app && flow.stakes[i])) assert.ok(Number.isNaN(share), where);
        else assert.ok(share >= Math.min(...shares) && share <= Math.max(...shares), `${where}: ${share}`);
      }
    }
  }
  assert.ok(seen.whole > 50 && seen.half > 50 && seen.replaced > 10 && seen.back > 3 && seen.gone > 3 && seen.lost, JSON.stringify(seen));
});
