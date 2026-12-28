import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { Breaks, secondsLeft, whyShut } from "./breaks.ts";
import { tapline } from "./tapline.ts";

/** What is shown every 100 ms, for each letter: `x` in a short break, `c` closed for longer, `.` on sale. */
function shown(course: string) {
  const breaks = new Breaks();
  return [...course].map((now, i) => breaks.show({ x: "late", c: "closed", ".": "" }[now]!, i * 100, now === "x")).map((text) => text[0] ?? ".").join("");
}

test("a break that is over at once is not told of, and one that is told of can be read", () => {
  assert.equal(shown("xxxxx....."), "..........");
  assert.equal(shown(`${"x".repeat(17)}${".".repeat(20)}`), `${".".repeat(15)}${"l".repeat(15)}${".".repeat(7)}`);
});

test("breaks that keep coming back are told of", () => {
  assert.equal(shown("xxxxxxxxxx.....xxxxx"), "...............lllll");
  // Not after a while without one.
  assert.equal(shown(`xxxxxxxxxx${".".repeat(31)}xxxxxxxxxx`), ".".repeat(51));
});

test("a break after nobody looked for minutes is a new one", () => {
  const breaks = new Breaks();
  for (const at of [0, 1000, 2000]) breaks.show("late", at, true);
  assert.equal(breaks.show("late", 600_000, true), "");
  assert.equal(breaks.show("late", 601_600, true), "late");
});

test("anything else is told at once", () => {
  assert.equal(shown("cc..xxcc.."), "cc....cc..");
});

test("the board counts down in a break that says when it ends", () => {
  assert.equal(secondsLeft("Squares open in 42 s"), 42);
  assert.equal(secondsLeft("No squares now, as prices often jump at this time. Back in 7 s"), 7);
  assert.equal(secondsLeft("Short break: the price is late. Your squares stay."), undefined);
  assert.equal(secondsLeft(""), undefined);
});

test("no new squares for want of money is told apart from any other reason", async () => {
  const says = (code?: bigint) => {
    // As the engine gave it for a column that was closed: a mark, which error it is, and its number.
    const abortData = Uint8Array.from([...Buffer.from("ff47aecd23f9664102", "hex"), Number(code ?? 0n)]);
    const output = code ? { result: "abort", abortData } : { result: "return", returnData: new Uint8Array() };
    return whyShut({ simulateInvocation: async () => ({ output }) } as never, new Uint8Array(32) as ContractAddress, 7);
  };
  const { LosingFast, PoolTooSmall, ColumnAlreadyOpen } = tapline.v0_1.TaplineError;
  assert.match((await says(LosingFast))!, /^The pool lost a lot in the last hour or two/);
  assert.match((await says(PoolTooSmall))!, /too empty/);
  assert.deepEqual([await says(ColumnAlreadyOpen), await says()], [undefined, undefined]);
});
