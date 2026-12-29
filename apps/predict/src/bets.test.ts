import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { away, type Bet, chip, deciding, PAYS, RUNS_MS, seenAt, START_MS, stateAt } from "./bets.ts";
import { Practice, START } from "./practice.ts";

const bet = (given: Partial<Bet> = {}): Bet => ({ up: true, stake: 5, start: 100, at: 1000, ends: 11_000, state: "open", seen: 0, ...given });
const prices = [{ at: 9000, price: 100 }, { at: 10_900, price: 103 }, { at: 11_050, price: 98 }];

test("a bet is decided by the price in force at its end, where the line crosses the mark", () => {
  assert.deepEqual([10_899, 10_900, 11_000, 11_050].map((ends) => deciding(prices, ends)), [100, 103, 103, 98]);
  assert.equal(deciding(prices, 8000), undefined);
});

test("a bet stands by the newest price while it runs, and nobody says how before it starts or while the session ends it", () => {
  assert.equal(seenAt(bet(), prices.slice(0, 2), 10_950), 103);
  assert.deepEqual([seenAt(bet({ waits: true }), prices.slice(0, 2), 10_950), seenAt(bet(), prices, 11_000), seenAt(bet(), prices, 11_100)], [undefined, undefined, undefined]);
  assert.deepEqual([101, 100, 99].map((price) => [stateAt(bet(), price), stateAt(bet({ up: false }), price)]), [["won", "lost"], ["back", "back"], ["lost", "won"]]);
});

test("a chip says the side, how it stands, and how it ended", () => {
  assert.deepEqual([chip(bet()), chip(bet({ up: false }), 100)].map(({ text }) => text), ["▲ 5", "▼ 5"]);
  assert.deepEqual([chip(bet(), 101), chip(bet({ up: false, stake: 2.5 }), 101)], [{ how: 1, text: "+4.75" }, { how: -1, text: "−2.5" }]);
  assert.deepEqual([chip(bet({ state: "sending" }), 101).how, chip(bet({ state: "won" })).text, chip(bet({ state: "lost" }), 101).text, chip(bet({ state: "back" })).text, chip(bet({ state: "back", why: "Same price" })).text], [0, "+4.75", "−5", "5 back", "Same price, 5 back"]);
});

test("what ended while nobody looked is one sentence", () => {
  assert.equal(away([bet({ state: "won" })]), "While you were away, you won 4.75 XLM.");
  assert.equal(away([bet({ state: "back" })]), "While you were away, your bet came back.");
  assert.equal(away([bet({ state: "lost" }), bet({ state: "lost", stake: 1 })]), "While you were away, 2 bets ended. In all, you lost 6 XLM.");
  assert.equal(away([bet({ state: "won" }), bet({ state: "lost" })]), "While you were away, 2 bets ended. In all, you lost 0.25 XLM.");
  assert.equal(away([bet({ state: "back" }), bet({ state: "back" })]), "While you were away, 2 bets ended. In all, you got back what you bet.");
});

test("practice gives the points back if no price came near the end", () => {
  const practice = new Practice(), start = { at: 900, price: 100 };
  practice.bet(true, 25, start, 1000, 0);
  practice.bet(true, 25, start, 1001, 0);
  practice.end([{ at: 1201, price: 100 }], 1250, 1);
  assert.deepEqual(practice.end([start, { at: 9999, price: 101 }, { at: 40_000, price: 90 }], 40_000, 1).map(({ state, end }) => [state, end]), [["back", undefined], ["back", undefined]]);
  practice.bet(true, 25, start, 1000, 0);
  assert.deepEqual(practice.end([start, { at: 1200, price: 100 }, { at: 10_000, price: 101 }], 11_150, 1).map(({ state }) => state), ["won"]);
});

test("practice takes points once for each bet, pays as the session does, and never goes below nothing", () => {
  const practice = new Practice(), start = { at: 900, price: 100 };
  assert.ok(practice.bet(true, 25, start, 1000, 0) && practice.bet(false, 25, start, 1000, 0) && practice.bet(true, 25, start, 1500, 0));
  practice.end([start, { at: 1199, price: 90 }, { at: 1200, price: 100 }, { at: 1700, price: 103 }], 1750, 1);
  assert.deepEqual(practice.bets.map((one) => one.start), [100, 100, 103], "the price to beat comes after the press");
  assert.equal(practice.points, 25);
  assert.equal(practice.bet(true, 26, start, 1000, 0), undefined);
  assert.deepEqual(practice.end(prices, 11_100, 1), []);
  assert.deepEqual(practice.end(prices.slice(0, 2), 11_650, 1).map(({ state }) => state), ["won", "lost", "back"]);
  assert.equal(practice.points, 98.75);
  assert.deepEqual(practice.end(prices, 13_000, 1), []);
});

test("practice gives the points back if no price to beat came", () => {
  const practice = new Practice();
  practice.bet(true, 25, { at: 900, price: 100 }, 1000, 0);
  assert.deepEqual(practice.end([{ at: 2001, price: 100 }, { at: 10_900, price: 103 }], 11_150, 1).map(({ state }) => state), ["back"]);
  assert.equal(practice.points, START);
});

test("new points come only once too few are left and none are in a bet", () => {
  const practice = new Practice();
  practice.bet(true, START, { at: 900, price: 100 }, 1000, 0);
  assert.equal(practice.again(1), false);
  practice.end([{ at: 900, price: 100 }, { at: 1300, price: 100 }, { at: 11_000, price: 90 }], 11_300, 1);
  assert.deepEqual([practice.points, practice.again(1), practice.points, practice.again(1)], [0, true, START, false]);
});

test("the page's numbers are the contract's own", () => {
  const contract = readFileSync(new URL("../contract/src/lib.rs", import.meta.url), "utf8");
  const of = (name: string) => Number(contract.match(new RegExp(`${name}: \\w+ = ([\\d_]+);`))![1]!.replace("_", ""));
  assert.deepEqual([RUNS_MS, START_MS, PAYS], [of("RUN_MS"), of("START_MS"), of("PAYS") / 100]);
});
