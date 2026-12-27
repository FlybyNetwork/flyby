import assert from "node:assert/strict";
import { test } from "node:test";
import type { decodeTap } from "./taps.ts";
import { missedWins } from "./wins.ts";

const end = (column: number, paid: bigint) =>
  ({ name: "SettleEvent", fields: { column: BigInt(column), row: 1n, stake: 1n, paid } }) as NonNullable<ReturnType<typeof decodeTap>>;

/** A browser whose pages share what was told. */
function browser() {
  const kept = new Map<string, string>();
  const store = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  let clock = 0;
  return {
    pass: (ms: number) => (clock += ms),
    page() {
      const said: string[] = [];
      const page = { isSeen: true, said: () => said.splice(0) };
      return { ...missedWins(store, ({ paid, squares }) => said.push(`${squares}: ${paid}`), () => page.isSeen, () => clock), page };
    },
  };
}

test("wins within moments are one sum, and a lost square is none", () => {
  const { page, pass } = browser();
  const wins = page();
  wins.add("btc", [end(1, 0n)]);
  assert.deepEqual(wins.page.said(), []);
  wins.add("btc", [end(2, 2n)]);
  pass(20);
  wins.add("btc", [end(3, 5n)]);
  assert.deepEqual(wins.page.said(), ["1: 2", "2: 7"]);
  pass(10_000);
  wins.add("btc", [end(4, 9n)]);
  assert.deepEqual(wins.page.said(), ["1: 9"]);
});

test("a win waits until someone looks, and is told once however often it is read", () => {
  const { page, pass } = browser();
  const wins = page();
  wins.page.isSeen = false;
  wins.add("btc", [end(1, 3n)]);
  pass(60_000);
  wins.add("btc", [end(1, 3n), end(2, 4n)]);
  assert.deepEqual(wins.page.said(), []);
  wins.page.isSeen = true;
  wins.show();
  wins.show();
  wins.add("btc", [end(1, 3n), end(2, 4n)]);
  assert.deepEqual(wins.page.said(), ["2: 7"]);
});

test("what one page told or showed no other tells again, and what it did not the next one does", () => {
  const { page, pass } = browser();
  const [hidden, first] = [page(), page()];
  hidden.page.isSeen = false;
  hidden.add("btc", [end(1, 3n)]);
  first.add("btc", [end(1, 3n)]);
  first.shown("xlm", end(1, 8n));
  assert.deepEqual(first.page.said(), ["1: 3"]);
  hidden.page.isSeen = true;
  hidden.show();
  assert.deepEqual(hidden.page.said(), []);
  // A square that wins in a hidden tab shows it to nobody.
  hidden.page.isSeen = false;
  hidden.shown("btc", end(7, 6n));
  pass(10_000);
  first.add("btc", [end(7, 6n)]);
  assert.deepEqual(first.page.said(), ["1: 6"]);
  // The same place on the other board is another square.
  pass(10_000);
  const next = page();
  next.add("xlm", [end(1, 8n), end(2, 5n)]);
  assert.deepEqual(next.page.said(), ["1: 5"]);
});
