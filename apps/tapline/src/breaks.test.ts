import assert from "node:assert/strict";
import { test } from "node:test";
import { Breaks, LATE, POOL } from "./breaks.ts";

/** What is shown every 100 ms, for each letter: `x` in a short break, `p` no column is there, `c` closed for longer, `.` on sale. */
function shown(course: string) {
  const breaks = new Breaks();
  return [...course].map((now, i) => breaks.show({ x: LATE, p: POOL, c: "closed", ".": "" }[now]!, i * 100)).map((text) => (text === LATE ? "l" : text === POOL ? "p" : text[0] ?? ".")).join("");
}

test("a break that is over at once is not told of, and one that is told of can be read", () => {
  assert.equal(shown("xxxxx....."), "..........");
  assert.equal(shown(`${"x".repeat(17)}${".".repeat(20)}`), `${".".repeat(15)}${"l".repeat(15)}${".".repeat(7)}`);
});

test("a column that comes a moment late is no reason to blame the pool", () => {
  assert.equal(shown("ppp......."), "..........");
  assert.equal(shown("p".repeat(17)), `${".".repeat(15)}pp`);
});

test("breaks that keep coming back are told of", () => {
  assert.equal(shown("xxxxxxxxxx.....xxxxx"), "...............lllll");
  // Not after a while without one.
  assert.equal(shown(`xxxxxxxxxx${".".repeat(31)}xxxxxxxxxx`), ".".repeat(51));
});

test("a break after nobody looked for minutes is a new one", () => {
  const breaks = new Breaks();
  for (const at of [0, 1000, 2000]) breaks.show(POOL, at);
  assert.equal(breaks.show(POOL, 600_000), "");
  assert.equal(breaks.show(POOL, 601_600), POOL);
});

test("anything else is told at once", () => {
  assert.equal(shown("cc..xxcc.."), "cc....cc..");
});
