import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContractAddress } from "@thruputchain/client";
import { Breaks, LATE, NO_PRICE, Refusal, REFUSED, secondsLeft, TOO_WILD, whyPaused, whyShut } from "./breaks.ts";
import { tapline } from "./tapline.ts";
import type { Verdict } from "./verdict.ts";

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

test("a refusal is told before a late price and before a countdown, but not before a silence", () => {
  const now = 1_798_000_000_000;
  const quote = { price: 1_000_000n, at: BigInt(now) * 1_000_000n, since: BigInt(now / 1000 - 600), fast: 1n, slow: 1n };
  const says = (facts: Partial<Parameters<typeof whyPaused>[0]>) => whyPaused({ silent: 0, isRefused: false, quote: quote as never, now, wildest: 1540n, ...facts });
  assert.equal(says({}), undefined);
  assert.equal(says({ quote: { ...quote, slow: 1540n } as never }), undefined);
  const others: [Partial<Parameters<typeof whyPaused>[0]>, string][] = [
    [{ now: now + 501 }, LATE],
    [{ quote: { ...quote, since: BigInt(now / 1000 - 15) } as never }, "Squares open in 45 s"],
    [{ quote: null as never }, "Squares open in 60 s"],
    [{ quote: { ...quote, slow: 1541n } as never }, TOO_WILD],
  ];
  for (const [facts, why] of others) assert.deepEqual([says(facts), says({ ...facts, isRefused: true })], [why, REFUSED]);
  assert.equal(says({ isRefused: true, silent: 3001 }), NO_PRICE);
});

test("a page asks Stellar every ten seconds at most, and no late answer undoes a newer one or marks an open board", async () => {
  let now = 0;
  const answers: ((verdict: Verdict) => void)[] = [];
  /** The place in Stellar's log that each look went on from. */
  const from: (string | undefined)[] = [];
  const refusal = new Refusal(({ cursor }) => (from.push(cursor), new Promise((done) => answers.push(done))), () => now);
  const heard = async (i: number, is: boolean) => {
    answers[i]!({ ok: !is, cursor: String(i) });
    await new Promise((done) => setTimeout(done));
    return refusal.is;
  };
  for (const at of [0, 200, 9_999, 10_000, 20_000]) {
    now = at;
    refusal.look();
  }
  assert.equal(answers.length, 3);
  assert.equal(await heard(0, true), true, "a slow one counts too");
  assert.equal(await heard(2, false), false);
  assert.equal(await heard(1, true), false, "older than the last");
  now = 30_000;
  refusal.look();
  refusal.over();
  assert.equal(await heard(3, true), false, "squares are open by now");
  now = 40_000;
  refusal.look();
  assert.equal(await heard(4, true), true);
  refusal.over();
  assert.equal(refusal.is, false);
  now = 50_000;
  refusal.look();
  assert.deepEqual(from, [undefined, undefined, undefined, "2", "2", "4"], "each goes on from the newest answer that counted");
});
