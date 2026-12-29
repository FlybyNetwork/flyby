import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import type { Look } from "@flyby/sdk/bindings/stellar/guard/index.js";
import { read, when } from "./guard.ts";

const START = new Date(2026, 11, 28, 10, 40).getTime();
mock.timers.enable({ apis: ["Date"], now: START });
beforeEach(() => mock.timers.setTime(START));

type State = Look["answers"][number]["state"];
const counted = { tag: "Counted", values: undefined } as State;
const apart = { tag: "Apart", values: undefined } as State;
const ahead = { tag: "Ahead", values: undefined } as State;
const failed = { tag: "Failed", values: undefined } as State;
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
  const { price, note, rows } = read(look(100.5, [100, counted], [100.5, counted], [101, counted], [100, counted]));
  assert.equal(price, 100.5);
  assert.equal(note, "4 of 4 oracles are within 2% of the price.");
  assert.deepEqual(rows.map((r) => [r.name, r.price, r.note]), [["Ours", 100, "Agrees"], ["Reflector", 100.5, "Agrees"], ["RedStone", 101, "Agrees"], ["Chainlink", 100, "Agrees"]]);
});

test("too few have a price that isn't too old: says which is too old since when, and which is ahead", () => {
  const since = new Date(2026, 11, 28, 9, 15).getTime() / 1000;
  const { price, note, rows } = read(look(undefined, [100, ahead], [100, stale(since)], [0, missing], [101, counted]));
  assert.equal(price, undefined);
  assert.equal(note, "No price now. Only 1 of 4 oracles have one that isn't too old, and it takes 3. A contract that asks is told so, and gets no price.");
  assert.deepEqual(rows.map((r) => r.note), ["Left out. Its clock is ahead", `Left out. Too old since ${at(9, 15)}`, "Left out. It gave no price", "Not too old"]);
  assert.deepEqual([rows[2]!.price, rows[2]!.seconds, rows[0]!.seconds], [undefined, undefined, undefined]);
});

test("one that is too far off: says how far", () => {
  const { note, rows } = read(look(100, [105, apart], [100, counted], [100, counted], [100, counted]));
  assert.equal(note, "3 of 4 oracles are within 2% of the price.");
  assert.equal(rows[0]!.note, "Left out. 5.00% above the price");
});

test("one just over the limit does not read as one within it", () => {
  assert.equal(read(look(50_000, [51_001, apart], [50_000, counted], [50_000, counted], [50_000, counted])).rows[0]!.note, "Left out. 2.01% above the price");
});

test("a call that failed stops the guard, unless it was ours", () => {
  const { price, note, rows } = read(look(undefined, [100, counted], [100, counted], [100, counted], [0, failed]));
  assert.equal(note, "No price now. The call to Chainlink failed, and the guard has to reach all three independent oracles. A contract that asks is told so, and gets no price.");
  assert.deepEqual([price, rows[3]!.price, rows[3]!.note], [undefined, undefined, "Left out. The call to it failed"]);
  assert.equal(read(look(100, [0, failed], [100, counted], [100, counted], [100, counted])).note, "3 of 4 oracles are within 2% of the price.");
});

test("no three agree", () => {
  const { price, note, rows } = read(look(undefined, [120, apart], [120, apart], [100, counted], [100, counted]));
  assert.equal(price, undefined);
  assert.match(note, /^No price now\. Fewer than 3 of 4 oracles agree within 2%\./);
  assert.deepEqual(rows.map((r) => r.note), ["Left out. Too far from the median", "Left out. Too far from the median", "Not too old", "Not too old"]);
});

test("an asset the guard does not have", () => {
  assert.deepEqual(read(look(undefined)), { note: "It has BTC and XLM alone.", rows: [] });
});

test("ages", () => {
  const said = (seconds: number) => when(START / 1000 - seconds);
  assert.deepEqual([0, 1, 99, 100, 5999, 7200, -5, -61, -300].map(said), ["0 seconds ago", "1 second ago", "99 seconds ago", "2 minutes ago", "100 minutes ago", "2 hours ago", "0 seconds ago", "0 seconds ago", "0 seconds ago"]);
});
