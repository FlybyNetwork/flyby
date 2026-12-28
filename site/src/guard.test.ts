import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import type { Look } from "@flyby/sdk/bindings/stellar/guard/index.js";
import { reader } from "./guard.ts";

const START = new Date(2026, 11, 28, 10, 40).getTime();
let now = START;
mock.method(Date, "now", () => now);
beforeEach(() => void (now = START));

type State = Look["answers"][number]["state"];
const counted = { tag: "Counted", values: undefined } as State;
const apart = { tag: "Apart", values: undefined } as State;
const missing = { tag: "Missing", values: undefined } as State;
const stale = (since: number) => ({ tag: "Stale", values: [BigInt(since)] }) as State;
const at = (hours: number, minutes: number) => new Date(2026, 11, 28, hours, minutes).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const KINDS = ["Flyby", "Reflector", "RedStone", "Chainlink"] as const;
const look = (median: number | undefined, ...answers: [number, State][]): Look => ({
  median: median === undefined ? null : BigInt(median * 1e4) * 10n ** 10n,
  answers: answers.map(([price, state], i) => ({
    source: { kind: { tag: KINDS[i]!, values: undefined }, address: `C${i}` },
    last: { price: BigInt(price * 1e4) * 10n ** 10n, timestamp: BigInt(START / 1000 - 30) },
    state,
  })),
});

test("four that agree", () => {
  const { median, note, rows } = reader()(look(100.5, [100, counted], [100, counted], [101, counted], [101, counted]));
  assert.equal(median, 100.5);
  assert.equal(note, "4 of 4 oracles agree within 2%.");
  assert.deepEqual(rows.map((r) => [r.name, r.price, r.note]), [["Ours", 100, "Counted"], ["Reflector", 100, "Counted"], ["RedStone", 101, "Counted"], ["Chainlink", 101, "Counted"]]);
});

test("too few have a fresh price: says which is too old, and since when", () => {
  const since = new Date(2026, 11, 28, 9, 15).getTime() / 1000;
  const { median, note, rows } = reader()(look(undefined, [100, counted], [100, stale(since)], [0, missing], [101, counted]));
  assert.equal(median, undefined);
  assert.equal(note, "No price now. Only 2 of 4 oracles have a fresh one, and it takes 3.");
  assert.equal(rows[0]!.note, "Fresh");
  assert.equal(rows[1]!.note, `Left out. Too old since ${at(9, 15)}`);
  assert.deepEqual([rows[2]!.note, rows[2]!.price, rows[2]!.seconds], ["Left out. It gave no price", undefined, undefined]);
});

test("one that is too far off: says how far, and since when", () => {
  const read = reader();
  const good = look(100, [100, counted], [100, counted], [100, counted], [100, counted]);
  const bad = look(100, [105, apart], [100, counted], [100, counted], [100, counted]);
  read(good);
  now += 300_000;
  const { note, rows } = read(bad);
  assert.equal(note, "3 of 4 oracles agree within 2%.");
  assert.equal(rows[0]!.note, `Left out. 5.0% above the middle, since ${at(10, 45)}`);
  now += 300_000;
  assert.equal(read(bad).rows[0]!.note, `Left out. 5.0% above the middle, since ${at(10, 45)}`);
  read(good);
  now += 300_000;
  assert.match(read(bad).rows[0]!.note, new RegExp(at(10, 55)));
  // It was so when the page was opened.
  assert.equal(reader()(bad).rows[0]!.note, `Left out. 5.0% above the middle, since before ${at(10, 55)}`);
});

test("no three agree", () => {
  const { median, note, rows } = reader()(look(undefined, [120, apart], [120, apart], [100, apart], [100, apart]));
  assert.equal(median, undefined);
  assert.equal(note, "No price now. Fewer than 3 of 4 oracles agree within 2%.");
  assert.match(rows[0]!.note, /9\.1% above the middle/);
  assert.match(rows[3]!.note, /9\.1% below the middle/);
});
