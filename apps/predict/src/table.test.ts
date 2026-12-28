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
  assert.equal(table.taken(bet, told(4))?.state, "won");
  assert.equal(table.settle(ended(9, 10)), undefined, "it was never shown here");
});
