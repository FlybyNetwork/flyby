import assert from "node:assert/strict";
import { test } from "node:test";
import { type Settled, Table, type Told } from "./table.ts";

const told = (id: number, up = true): Told => ({ id: BigInt(id), up, stake: 50_000_000n, start: 4_800_012_345_678n, since: 1000n, ends: 11_000n });
const ended = (id: number, paid: number): Settled => ({ bet: told(id), end: 4_800_100_000_000n, paid: BigInt(paid) * 10_000_000n });
const at = { at: 990, price: 48_000 };
const states = (table: Table) => table.bets.map(({ id, state, dropped }) => `${id ?? "-"} ${dropped === undefined ? state : "dropped"}`);

test("a press is one bet, whichever comes first: its answer, its event, or a read", () => {
  const orders: ((table: Table, bet: ReturnType<Table["send"]>) => void)[][] = [
    [(t, b) => void t.taken(b, told(1)), (t) => t.open(told(1))],
    [(t) => t.open(told(1)), (t, b) => void t.taken(b, told(1))],
  ];
  for (const order of orders) {
    const table = new Table(() => 5), bet = table.send(true, 5, at, 1000);
    for (const step of order) step(table, bet);
    assert.deepEqual(states(table), ["1 open"]);
    assert.deepEqual([bet.start, bet.at, bet.ends], [48_000.12345678, 1000, 11_000], "the session's start price counts");
  }
});

test("the price to beat comes after the press, whatever tells of it first", () => {
  const early = { ...told(1), start: 0n };
  const orders: ((table: Table, bet: ReturnType<Table["send"]>) => void)[][] = [
    [(t, b) => void t.taken(b, early), (t) => t.open(told(1))],
    [(t) => t.open(early), (t) => t.open(told(1)), (t, b) => void t.taken(b, early)],
    [(t) => t.open(told(1)), (t) => t.open(early), (t, b) => void t.taken(b, early), (t) => t.open(early)],
  ];
  for (const order of orders) {
    const table = new Table(() => 5), bet = table.send(true, 5, at, 1000);
    for (const step of order) step(table, bet);
    assert.deepEqual([states(table), bet.start, bet.waits], [["1 open"], 48_000.12345678, false]);
  }
  const table = new Table(() => 5), bet = table.send(true, 5, at, 1000);
  table.taken(bet, early);
  assert.deepEqual([bet.start, bet.waits], [48_000, true], "the line stays at the price of the press until then");
});

test("two presses at once and one from another tab are three", () => {
  const table = new Table(() => 5), [one, two] = [table.send(true, 5, at, 1000), table.send(true, 5, at, 1010)];
  for (const id of [1, 2, 3]) table.open(told(id));
  table.taken(one, told(1));
  assert.deepEqual(states(table), ["1 open", "- sending"]);
  table.taken(two, told(3));
  assert.deepEqual(states(table), ["1 open", "3 open", "2 open"]);
});

test("a press without an answer that did land comes back as the bet it is", () => {
  const table = new Table(() => 5), bet = table.send(false, 5, at, 1000);
  table.open(told(7, false));
  table.drop(bet);
  assert.deepEqual(states(table), ["- dropped", "7 open"]);
  assert.equal(table.running.length, 1);
});

test("a bet ends once, by what was paid, also if that is heard before its answer", () => {
  const table = new Table(() => 5);
  for (const [id, paid, state] of [[1, 10, "won"], [2, 0, "lost"], [3, 5, "back"]] as const) {
    table.open(told(id));
    assert.equal(table.settle(ended(id, paid))?.state, state);
    assert.equal(table.settle(ended(id, paid)), undefined);
  }
  const bet = table.send(true, 5, at, 1000);
  assert.equal(table.settle(ended(4, 10)), undefined);
  assert.deepEqual(table.taken(bet, told(4)).map(({ state }) => state), ["won"]);
  assert.equal(table.settle(ended(9, 10)), undefined, "it was never shown here");
});

test("a bet that is over never comes back, whatever is still heard of it", () => {
  const table = new Table(() => 5);
  for (const id of [1, 2, 3]) table.open(told(id));
  table.settle(ended(1, 10));
  table.undo(2n);
  assert.equal(table.forget(3n)?.stake, 5);
  assert.equal(table.forget(4n), undefined);
  table.readAs(ended(5, 0));
  assert.deepEqual(states(table), ["1 won", "2 dropped"]);
  table.bets = [];
  for (const id of [1, 2, 3, 4, 5]) table.open(told(id));
  assert.deepEqual(states(table), []);
});

test("an end is told although the bet's call got no answer, or only a later one did", () => {
  const table = new Table(() => 5), [one, two] = [table.send(true, 5, at, 1000), table.send(false, 5, at, 1001)];
  table.open(told(1));
  assert.equal(table.settle(ended(1, 10)), undefined);
  assert.deepEqual(table.drop(one), [], "it may be the other's");
  assert.deepEqual(table.taken(two, told(2, false)).map(({ id, state }) => [id, state]), [[1n, "won"]]);
  assert.deepEqual(states(table), ["- dropped", "2 open", "1 won"]);
  const three = table.send(true, 5, at, 1002);
  table.settle(ended(3, 0));
  assert.deepEqual(table.drop(three).map(({ id, state }) => [id, state]), [[3n, "lost"]]);
});
