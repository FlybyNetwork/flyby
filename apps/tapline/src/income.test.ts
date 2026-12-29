import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Count, DAY, days, flow, HOUR, lastDay, limitOf, losses, type Note, pool, riskOf, TESTED, trim } from "./income.ts";
import { dollars, named, saysOf, scaleOf, tableOf } from "./income-page.ts";
import { DOLLAR, PAIRS } from "./market.ts";

const MIDNIGHT = Date.UTC(2026, 11, 28), MADE = MIDNIGHT - 10 * HOUR;
const none = { swing: 0, most: 0, whole: true };
const units = (sum: number) => String(BigInt(Math.round(sum * 100)) * (DOLLAR / 100n));
const count = (staked: number, paid: number, more: Partial<Count> = {}): Count =>
  ({ taps: String(staked), staked: units(staked), paid: units(paid), held: units(1000 + staked - paid), owed: "0", since: MADE, risk: none, ...more });
const at = (hours: number, btc: Count, xlm?: Count): Note => ({ at: MIDNIGHT + hours * HOUR + 2000, boards: { btc, ...(xlm && { xlm }) } });
const short = (flows: ReturnType<typeof days>) => flows.map((flow) => [named(flow), flow.staked, flow.paid, flow.kept]);

test("each day has what came in and went out in it, a loss with its sign", () => {
  const notes = [at(-5, count(50, 20)), at(0, count(100, 90)), at(1, count(110, 95)), at(24, count(300, 340)), at(30, count(310, 340))];
  assert.deepEqual(short(days(notes)), [["27 Dec", 100, 90, 10], ["28 Dec", 200, 250, -50], ["29 Dec", 10, 0, 10]]);
  const all = days(notes);
  assert.equal(all.reduce((sum, { kept }) => sum + kept, 0), flow(undefined, notes.at(-1)!, ["btc"]).kept, "nothing is lost between the days");
  assert.equal(saysOf(all[1]!, false), "28 Dec: $200.00 staked, $250.00 paid out. The house lost $50.00.");
  assert.equal(saysOf(all[2]!, true), "29 Dec, until 06:00 UTC: $10.00 staked, $0.00 paid out. The house kept $10.00.");
});

test("days without a note at midnight come as one, and none is made up", () => {
  const notes = [at(0, count(100, 90)), at(20, count(150, 90)), at(27, count(200, 100)), at(48, count(260, 100)), at(49, count(261, 100))];
  assert.deepEqual(short(days(notes)), [["27 Dec", 100, 90, 10], ["28 Dec to 29 Dec", 160, 10, 150], ["30 Dec", 1, 0, 1]]);
  assert.deepEqual(days([]), []);
});

test("the last 24 hours start at the note a day before, or say since when", () => {
  const notes = [at(1, count(10, 0)), at(2, count(20, 0)), at(3, count(30, 0)), at(26, count(90, 0))];
  const told = (all: Note[]) => {
    const { from, staked, isDay } = lastDay(all, ["btc"])!;
    return [from, staked, isDay];
  };
  assert.deepEqual(told(notes), [notes[1]!.at, 70, true]);
  assert.deepEqual(told(notes.filter((note) => note !== notes[1])), [notes[0]!.at, 80, false]);
  assert.deepEqual(told([notes[0]!]), [MADE, 10, true], "a market of eleven hours");
  assert.deepEqual(told([notes[3]!]), [MADE, 90, false], "one of 36 hours that was never noted before");
});

test("a board that joins late, or didn't answer, is counted only between notes that have it", () => {
  const old = { since: MADE - 8 * DAY, risk: { swing: 1, most: 1, whole: true } };
  // XLM's market is nine days old, was not noted until now, and nobody played on it today.
  const late = [at(0, count(100, 90)), at(1, count(110, 95)), at(24, count(150, 100)), at(25, count(160, 100), count(5000, 5600, old))];
  assert.deepEqual(losses(late, "xlm"), []);
  const { since, rows } = tableOf(late);
  assert.deepEqual([since, rows[0]], [["", "since 19 Dec, 14:00", "since 19 Dec, 14:00"], ["Staked", "$50.00", "$5,000.00", "$5,160.00"]]);
  assert.deepEqual(rows[4], ["In our tests", "$4.00", "$13.00", "–"], "no average over different days");
  assert.deepEqual(short(days(late)), [["19 Dec to 29 Dec", 5160, 5700, -540]], "no day gets what it can't be told of");
  const later = [...late, at(48, count(170, 100), count(5010, 5600, old)), at(49, count(171, 100), count(5010, 5600, old))];
  assert.deepEqual(short(days(later)), [["19 Dec to 29 Dec", 5180, 5700, -520], ["30 Dec", 1, 0, 1]]);
  assert.deepEqual(tableOf(later).rows[0], ["Staked", "$11.00", "$10.00", "$21.00"]);

  const gap = [at(0, count(0, 0), count(0, 0)), at(1, count(5, 0), count(10, 0)), at(2, count(6, 0)), at(3, count(7, 0), count(30, 0))];
  assert.deepEqual(losses([...gap.slice(0, 3), at(3, count(7, 0), count(30, 99))], "xlm").map(({ hours, lost }) => [hours, lost]), [[2, 79]], "since its own note before");
  assert.deepEqual(tableOf(gap.slice(0, 3)).rows.map((row) => row[2]), ["–", "–", "–", "–", "–", "–", "–"], "not in the newest note");
  assert.deepEqual(tableOf(gap.slice(0, 3)).rows[0], ["Staked", "$6.00", "–", "–"]);
});

test("a market that is made later is right from its first note on, also as a third board", (t) => {
  const pairs = PAIRS as Record<string, (typeof PAIRS)["btc"]>;
  pairs.third = { ...PAIRS.btc, name: "Third" };
  t.after(() => delete pairs.third);
  const since = MIDNIGHT + 20 * HOUR, all = [at(-1, count(50, 40), count(5, 5)), at(0, count(60, 50), count(5, 5)), at(1, count(60, 50), count(5, 5)), at(24, count(90, 70), count(25, 5)), at(25, count(100, 70), count(25, 5))];
  const third = [undefined, undefined, undefined, count(8, 9, { since }), count(10, 9, { since })];
  const notes = all.map((note, i) => ({ ...note, boards: { ...note.boards, ...(third[i] && { third: third[i] }) } }));
  const { heads, since: starts, rows } = tableOf(notes);
  assert.deepEqual([heads, starts], [["Last 24 hours", "Bitcoin", "XLM", "Third", "Together"], ["", "", "", ""]]);
  assert.deepEqual(rows.slice(0, 5), [
    ["Staked", "$40.00", "$20.00", "$10.00", "$70.00"],
    ["Paid out", "$20.00", "$0.00", "$9.00", "$29.00"],
    ["Kept", "$20.00", "$20.00", "$1.00", "$41.00"],
    ["Kept per $100", "$50.00", "$100.00", "$10.00", "$58.57"],
    ["In our tests", "$4.00", "$13.00", "–", "–"],
  ]);
  assert.deepEqual(short(days(notes)), [["27 Dec", 65, 55, 10], ["28 Dec", 58, 29, 29], ["29 Dec", 12, 0, 12]]);
});

test("the rows of a day: each board, both together, and the share next to that of our tests", () => {
  const notes = [at(0, count(100, 50), count(10, 10)), at(24, count(300, 280, { held: units(990), owed: units(20) }), count(110, 97))];
  assert.deepEqual(tableOf(notes).rows, [
    ["Staked", "$200.00", "$100.00", "$300.00"],
    ["Paid out", "$230.00", "$87.00", "$317.00"],
    ["Kept", "−$30.00", "$13.00", "−$17.00"],
    ["Kept per $100", "−$15.00", "$13.00", "−$5.67"],
    ["In our tests", "$4.00", "$13.00", "$7.00"],
    ["Pool now", "$970", "$1,013", "$1,983"],
    ["Of what it was given", "97.0%", "101.3%", "99.2%"],
  ]);
  assert.deepEqual(tableOf([at(0, count(5, 5)), at(24, count(5, 5))]).rows.slice(3, 5).map((row) => row[1]), ["–", "–"], "no share of nothing");
});

test("what a pool was given is told only by a note without open taps", () => {
  const open = count(100, 50, { owed: units(5) });
  assert.equal(pool([at(0, open)], "btc")!.given, undefined);
  assert.deepEqual(tableOf([at(0, open, count(5, 0))]).rows.at(-1), ["Of what it was given", "–", "100.5%", "–"]);
  assert.deepEqual(pool([at(0, count(10, 0)), at(1, open)], "btc"), { holds: 1045, given: 1000 });
});

test("the share of our tests is the one in the evidence", () => {
  const read = (file: string) => readFileSync(new URL(`../../../evidence/${file}`, import.meta.url), "utf8");
  const kept = -Number(/blindly, all over the board: (-[\d.]+)%/.exec(read("odds-bitcoin.txt"))![1]);
  const back = Number(/^all +([\d.]+)% back/m.exec(read("odds-xlm.txt"))![1]);
  assert.deepEqual({ btc: Math.round(kept), xlm: Math.round(100 - back) }, TESTED);
});

test("the limit: by hand for one tap, and it never cries at a single win", () => {
  const tap = (column: number, stake: number, payout: number) => ({ column: BigInt(column), stake: BigInt(units(stake)), payout: BigInt(units(payout)) });
  assert.deepEqual(riskOf([tap(1, 1, 5)]), { swing: 4, most: 4, whole: true });
  assert.deepEqual(riskOf([tap(1, 1, 5), tap(1, 1, 5), tap(2, 1, 2)]), { swing: 17, most: 8, whole: true }, "two on one column win together");
  assert.deepEqual(riskOf([]), { swing: 0, most: 0, whole: true });
  for (const times of [1.05, 3, 25, 100]) assert.ok(limitOf(riskOf([tap(1, 5, 5 * times)])) > 5 * times - 5);
  // 1,000 even bets of $1: 4.3 standard deviations of $31.6, and a little for the jumps.
  const even = limitOf(riskOf(Array.from({ length: 1000 }, (_, i) => tap(i, 1, 2))));
  assert.ok(even > 135 && even < 140, String(even));
});

test("a loss beyond the limit is found in the last hour and in a day, and one within it isn't", () => {
  const risk = { swing: 1, most: 1, whole: true };
  const over = [at(0, count(0, 0)), at(1, count(10, 5, { risk })), at(2, count(20, 40, { risk }))];
  assert.deepEqual(losses(over, "btc").map(({ since, lost, hours }) => [since, lost, hours]), [["last", 25, 1]]);
  assert.deepEqual(losses([at(0, count(0, 0)), at(1, count(10, 15, { risk }))], "btc"), []);
  // $4 lost each hour is no wonder, but all day it is.
  const slowly = Array.from({ length: 25 }, (_, i) => at(i, count(10 * i, 14 * i, { risk })));
  assert.deepEqual(losses(slowly, "btc").map(({ since, lost, hours, staked }) => [since, lost, hours, staked]), [["day", 96, 24, 240]]);
  assert.deepEqual(losses([over[2]!], "btc"), [], "one note alone says nothing");
  assert.deepEqual(losses(over, "xlm"), []);
});

test("old hours are dropped, and nothing changes by it, also after a long outage", () => {
  const risk = { swing: 1, most: 1, whole: true };
  const long = Array.from({ length: 24 * 40 }, (_, i) => at(i - 7, count(10 * i, 14 * i, { risk })));
  const away = [...long, at(24 * 45, count(9700, 13_500, { risk })), at(24 * 45 + 1, count(9710, 13_510, { risk }))];
  for (const notes of [long, away]) {
    const kept = trim(notes);
    assert.deepEqual([days(kept), lastDay(kept, ["btc"]), losses(kept, "btc")], [days(notes), lastDay(notes, ["btc"]), losses(notes, "btc")]);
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
