import assert from "node:assert/strict";
import { test } from "node:test";
import { atTable, broughtBy, called, dollars, due, pays, readTable, roundAt, short, SPOTS, taken, toneOf, wins } from "./table.ts";

const bets = (...on: [spot: number, amount: bigint][]) => {
  const all = Array<bigint>(SPOTS).fill(0n);
  for (const [spot, amount] of on) all[spot] = amount;
  return all;
};
const NUMBERS = Array.from({ length: 37 }, (_, number) => number);

test("every spot keeps the bank one part in 37", () => {
  for (let spot = 0; spot < SPOTS; spot++) {
    assert.equal(NUMBERS.filter((number) => wins(spot, number)).length * pays(spot), 36, `spot ${spot}`);
  }
});

test("a number wins its own spot, its colour, its half, its dozen and its column", () => {
  const won = (number: number) => Array.from({ length: SPOTS }, (_, spot) => spot).filter((spot) => wins(spot, number));
  assert.deepEqual(won(17), [17, 38, 39, 41, 44, 47]);
  assert.deepEqual(won(36), [36, 37, 40, 42, 45, 48]);
  assert.deepEqual(won(0), [0]);
  assert.deepEqual([toneOf(0), toneOf(17), toneOf(36)], ["zero", "black", "red"]);
  assert.deepEqual([called(0), called(17)], ["Zero", "17 black"]);
});

test("the page counts what bets pay as the contract does", () => {
  assert.equal(due(bets([17, 10n], [38, 5n], [37, 100n]), 17), 370n);
  assert.equal(due(bets([37, 100n], [45, 100n]), 0), 0n);
});

test("a chip that the table has not taken wins nothing", () => {
  const [mine, asked] = [bets([17, 10n], [38, 5n]), bets([17, 10n])];
  assert.equal(due(taken(mine, asked), 17), 10n);
  assert.equal(due(taken(mine, bets()), 17), 370n);
});

test("what a round came to is what comes back less what was bet, and nothing if the ball never landed", () => {
  const mine = bets([17, 10n], [37, 5n], [38, 5n]);
  assert.deepEqual(broughtBy(mine, 17), { staked: 20n, back: 370n, net: 350n });
  assert.deepEqual(broughtBy(mine, 1), { staked: 20n, back: 10n, net: -10n });
  assert.deepEqual(broughtBy(mine, 0), { staked: 20n, back: 0n, net: -20n });
  assert.deepEqual(broughtBy(mine, undefined), { staked: 20n, back: 20n, net: 0n });
});

test("a round takes bets for 11 seconds and spins for 7", () => {
  assert.deepEqual(roundAt(36_000), { round: 2, into: 0, isOpen: true, left: 11_000 });
  assert.deepEqual(roundAt(46_999), { round: 2, into: 10_999, isOpen: true, left: 1 });
  assert.deepEqual(roundAt(47_000), { round: 2, into: 11_000, isOpen: false, left: 0 });
  assert.equal(roundAt(54_000).round, 3);
});

test("the table is read as the contract writes it", () => {
  const state = new Uint8Array(100).fill(255, 48, 68);
  const view = new DataView(state.buffer);
  view.setBigUint64(0, 2n);
  view.setBigUint64(8, 99_000_000n);
  state.set([0, 36], 48);
  state.fill(171, 68);
  const digest = new Uint8Array(32).fill(171);
  assert.deepEqual(readTable(state), { round: 99_000_000, numbers: [0, 36], digest });
  // Part of a larger buffer, as an answer may be.
  const within = new Uint8Array(110);
  within.set(state, 7);
  assert.deepEqual(readTable(within.subarray(7, 107)), { round: 99_000_000, numbers: [0, 36], digest });
  assert.deepEqual(readTable(new Uint8Array()), { round: -1, numbers: [], digest: new Uint8Array() });
});

test("the line beside the chips says who is there, also for one who plays with bots alone", () => {
  const says = (people: number | undefined, bots: number | undefined, mine: bigint, isKnown = true) => atTable({ people, bots, mine: [0n, mine] }, isKnown);
  assert.deepEqual([says(1, 3, 1n), says(2, 3, 0n), says(1, 0, 0n, false), says(2, 0, 1n, false)],
    ["1 person at the table", "2 people at the table", "1 player at the table", "2 players at the table"]);
  assert.deepEqual([says(undefined, 3, 1n), says(undefined, 3, 0n), says(undefined, 1, 1n), says(undefined, 1, 0n)],
    ["You and 3 bots", "3 bots at the table", "You and 1 bot", "1 bot at the table"]);
  assert.deepEqual([says(undefined, 0, 1n), says(undefined, undefined, 0n)], ["", ""]);
});

test("nobody is shown more than they have", () => {
  assert.equal(dollars(19_999_999n), "$1.99");
  assert.deepEqual([1_000_000n, 250_000_000n, 12_500_000_000n].map(short), ["0.1", "25", "1.25K"]);
});
