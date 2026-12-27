import assert from "node:assert/strict";
import { test } from "node:test";
import type { Mark } from "./chart.ts";
import { type decodeTap, news, purse, undone } from "./taps.ts";

const open = (column: number, opened: number, state: Mark["state"] = "open"): [string, Mark] => [
  `${column}/1`,
  { column, row: 1, stake: 5, payout: 9, state, opened },
];
const taps = (...columns: number[]) =>
  columns.map((column) => ({ name: "TapEvent", fields: { column: BigInt(column), row: 1n } }) as ReturnType<typeof decodeTap>);

test("a tap the session lost is undone, and no other", () => {
  const marks = new Map([
    open(100, 1000), // known
    open(101, 1000), // lost
    open(102, 9500), // too new to be in the history
    open(103, 1000, "won"),
    open(60, 1000), // further back than the history goes
  ]);
  assert.deepEqual(undone(marks, taps(100), 10_000), ["101/1"]);
});

test("an only tap that was lost is undone", () => {
  assert.deepEqual(undone(new Map([open(100, 1000)]), [], 10_000), ["100/1"]);
});

test("what the other board paid is told once, also when it is read again after a silence", () => {
  const end = (column: bigint, paid: bigint) => ({ name: "SettleEvent", fields: { column, row: 1n, stake: 10n, paid } }) as ReturnType<typeof decodeTap>;
  const told = new Set<string>();
  assert.deepEqual(news(told, [end(1n, 30n), end(2n, 0n)]), { paid: 30n, stake: 10n, squares: 1 });
  assert.deepEqual(news(told, [end(1n, 30n), end(2n, 0n), end(3n, 40n), end(4n, 10n)]), { paid: 50n, stake: 20n, squares: 2 });
  assert.deepEqual(news(told, [end(4n, 10n), ...taps(5)]), { paid: 0n, stake: 0n, squares: 0 });
});

test("wins on another board are told as one sum, and only once someone looks", () => {
  let [clock, isSeen] = [0, true];
  const said: string[] = [];
  const wins = purse(({ paid, squares }) => said.push(`${squares}: ${paid}`), () => isSeen, () => clock);
  const won = (paid: bigint) => ({ paid, stake: 1n, squares: 1 });
  wins.add({ paid: 0n, stake: 0n, squares: 0 });
  wins.add(won(2n));
  clock += 20;
  wins.add(won(5n));
  assert.deepEqual(said.splice(0), ["1: 2", "2: 7"]);
  clock += 10_000;
  isSeen = false;
  wins.add(won(3n));
  clock += 60_000;
  wins.add(won(4n));
  assert.deepEqual(said, []);
  isSeen = true;
  wins.show();
  wins.show();
  assert.deepEqual(said.splice(0), ["2: 7"]);
  clock += 10_000;
  wins.add(won(9n));
  assert.deepEqual(said, ["1: 9"]);
});
