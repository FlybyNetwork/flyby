import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { away, type Bet, chip, deciding, MOST_OPEN, PAYS, type Price, RUNS_MS, seenAt, STALE_MS, START_BY_MS, START_MS, stateAt } from "./bets.ts";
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
  practice.end([{ at: 1201, price: 100 }, { at: 1500, price: 100 }], 1600, 1);
  assert.deepEqual(practice.bets.map(({ waits }) => waits), [false, false]);
  assert.deepEqual(practice.end([start, { at: 9999, price: 101 }, { at: 40_000, price: 90 }], 40_000, 1).map(({ state, end }) => [state, end]), [["back", undefined], ["back", undefined]]);
  practice.bet(true, 25, start, 1000, 0);
  assert.deepEqual(practice.end([start, { at: 1200, price: 100 }, { at: 10_300, price: 101 }], 11_150, 1).map(({ state }) => state), ["won"]);
});

test("practice ends no bet at a price that the contract would find too old", () => {
  const endOf = (at: number) => {
    const practice = new Practice();
    practice.bet(true, 5, { at: 900, price: 100 }, 1000, 0);
    return practice.end([{ at: 1100, price: 100 }, { at: 1300, price: 100 }, { at, price: 101 }], 11_150, 1).map(({ state }) => state);
  };
  assert.deepEqual([endOf(11_000 - STALE_MS), endOf(10_999 - STALE_MS)], [["won"], ["back"]]);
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
  const late = [{ at: 2001, price: 100 }, { at: 10_900, price: 100 }];
  assert.deepEqual(practice.end(late, 11_149, 1), [], "until its end one that is right may still come");
  assert.deepEqual(practice.end(late, 11_150, 1).map(({ state, end }) => [state, end]), [["back", undefined]], "the page says that there was no price, not that it's the same");
  assert.equal(practice.points, START);
});

test("practice reads the price to beat as the contract does: the newest one 200 ms after the press", () => {
  const startOf = (prices: Price[], now = 3000, last = [{ at: 2500, price: 110 }]) => {
    const practice = new Practice();
    const bet = practice.bet(true, 1, { at: 900, price: 100 }, 1000, 0)!;
    practice.end([{ at: 900, price: 100 }, ...prices, ...last], now, 1);
    return bet.waits ? undefined : bet.start;
  };
  const [before, tie, after] = [{ at: 1199, price: 101 }, { at: 1200, price: 102 }, { at: 1201, price: 103 }];
  assert.equal(startOf([before, after]), 101, "one that comes after that moment is too late");
  assert.equal(startOf([before, tie, after]), 102, "one of that very moment counts");
  assert.equal(startOf([{ at: 1000, price: 99 }, after]), 103, "one of the press doesn't, and the contract looks again 200 ms later");
  assert.equal(startOf([after, { at: 1400, price: 104 }, { at: 1401, price: 105 }]), 104);
  assert.equal(startOf([{ at: 1800, price: 106 }]), 106);
  assert.equal(startOf([{ at: 1801, price: 107 }]), undefined, "the contract looks after a second as well, and gives the stake back then");
  assert.equal(startOf([before], 11_149, []), undefined, "a newer one may still be on its way");
  assert.equal(startOf([before], 11_150, []), 101);
});

test("practice ends a round the same if the prices reach the page late", () => {
  const all = Array.from({ length: 103 }, (_, i) => ({ at: 900 + 100 * i, price: 100 + i }));
  for (const stall of [1100, 1700, 2400, 4000]) {
    const practice = new Practice(), ended: (number | undefined)[][] = [];
    const bet = practice.bet(true, 5, all[0]!, 1000, 0)!;
    const look = (prices: Price[], now: number) => ended.push(...practice.end(prices, now, 1).map(({ start, end }) => [start, end]));
    for (let now = 1000; now < stall; now += 50) look(all.filter(({ at }) => at <= Math.min(now, 1100)), now);
    // What was missed comes one by one.
    for (const { at } of all.filter(({ at }) => at > 1100 && at <= stall)) look(all.filter((one) => one.at <= at), stall);
    for (let now = stall; now <= 11_200; now += 50) look(all.filter(({ at }) => at <= now), now);
    assert.deepEqual([bet.state, ended], ["won", [[103, 201]]], `held up until ${stall}`);
  }
});

test("practice gives a bet back whose price to beat the page missed, and no later price starts it", () => {
  const practice = new Practice();
  practice.bet(true, 25, { at: 900, price: 100 }, 1000, 0);
  const bet = practice.bet(true, 25, { at: 1300, price: 110 }, 1400, 0)!;
  practice.end([{ at: 1100, price: 100 }, { at: 1300, price: 110 }], 1450, 1);
  assert.deepEqual(practice.missed(2), [bet], "the other one has its price to beat");
  assert.deepEqual([bet.state, bet.end, bet.ended, practice.points], ["back", undefined, 2, 75]);
  practice.end([{ at: 1500, price: 105 }, { at: 4600, price: 107 }], 4650, 3);
  assert.deepEqual([bet.waits, bet.start, practice.missed(4)], [true, 110, []]);
});

test("practice has as many bets open as the contract takes, and the next one once one has ended", () => {
  const practice = new Practice(), price = { at: 900, price: 100 }, flat = [price, { at: 1100, price: 100 }, { at: 1300, price: 100 }, { at: 10_900, price: 100 }];
  for (let i = 0; i < MOST_OPEN; i++) assert.ok(practice.bet(true, 1, price, 1000 + 10 * i, 0));
  assert.equal(practice.bet(true, 1, price, 10_999, 0), undefined);
  assert.deepEqual([practice.isFull(10_999), practice.points], [true, START - MOST_OPEN], "a press that isn't taken costs nothing");
  assert.equal(practice.isFull(11_000), false, "the contract ends what is over before it counts");
  practice.end(flat, 11_150, 1);
  assert.ok(practice.bet(true, 1, price, 11_005, 0));
  assert.equal(practice.bet(true, 1, price, 11_005, 0), undefined);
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
  assert.deepEqual([RUNS_MS, START_MS, START_BY_MS, STALE_MS, PAYS, MOST_OPEN], [of("RUN_MS"), of("START_MS"), of("START_BY_MS"), of("STALE_MS"), of("PAYS") / 100, of("MOST_OPEN")]);
});
