import assert from "node:assert/strict";
import { test } from "node:test";
import { called, dollars, due, most, pays, readTable, roundAt, short, SPOTS, toneOf, wins } from "./table.ts";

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

test("a table that was cleared keeps what was seen on it", () => {
  assert.deepEqual(most(bets([3, 5n], [37, 2n]), bets(), bets([3, 1n], [9, 4n])), bets([3, 5n], [9, 4n], [37, 2n]));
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

test("a round takes bets for 11 seconds and spins for 7", () => {
  assert.deepEqual(roundAt(36_000), { round: 2, into: 0, isOpen: true, left: 11_000 });
  assert.deepEqual(roundAt(46_999), { round: 2, into: 10_999, isOpen: true, left: 1 });
  assert.deepEqual(roundAt(47_000), { round: 2, into: 11_000, isOpen: false, left: 0 });
  assert.equal(roundAt(54_000).round, 3);
});

test("the table is read as the contract writes it", () => {
  const state = new Uint8Array(68).fill(255, 48);
  const view = new DataView(state.buffer);
  view.setBigUint64(0, 2n);
  view.setBigUint64(8, 99_000_000n);
  state.set([0, 36], 48);
  assert.deepEqual(readTable(state), { round: 99_000_000, numbers: [0, 36] });
  // Part of a larger buffer, as an answer may be.
  const within = new Uint8Array(100);
  within.set(state, 7);
  assert.deepEqual(readTable(within.subarray(7, 75)), { round: 99_000_000, numbers: [0, 36] });
  assert.deepEqual(readTable(new Uint8Array()), { round: -1, numbers: [] });
});

test("nobody is shown more than they have", () => {
  assert.equal(dollars(19_999_999n), "$1.99");
  assert.deepEqual([1_000_000n, 250_000_000n, 12_500_000_000n].map(short), ["0.1", "25", "1.25K"]);
});
