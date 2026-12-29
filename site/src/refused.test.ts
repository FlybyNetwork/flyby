import assert from "node:assert/strict";
import { test } from "node:test";
import { cashOutsNow, recordsRefused, refusedText } from "./refused.ts";

test("cash-outs that Stellar refused are told with the reason, if the gateway knows it", () => {
  const text = (failed: number, more = {}) => refusedText({ waiting: 0, seconds: 0, failed, ...more });
  assert.equal(text(0), "");
  assert.equal(text(2), ". 2 refused by Stellar and tried again");
  assert.equal(text(2, { noTrustline: 2 }), ". 2 refused by Stellar and tried again: 2 to accounts that can't receive the token yet");
  assert.equal(
    text(1003, { noTrustline: 1, tooLittle: 1 }),
    ". 1,003 refused by Stellar and tried again: 1 to an account that can't receive the token yet, 1 to an account that doesn't exist yet, which takes 1 XLM or more, 1,001 for a reason we don't know yet",
  );
});

test("the status page is not green while Stellar refuses cash-outs for no known reason, or nobody is paid", () => {
  const now = (more: object) => cashOutsNow({ waiting: 0, seconds: 0, failed: 0, ...more });
  assert.deepEqual(now({}), [true, "None waiting"]);
  assert.deepEqual(now({ waiting: 2, seconds: 9 }), [true, "2 waiting, the first for 9 s"]);
  assert.deepEqual(now({ waiting: 2, seconds: 300 }), [false, "2 waiting, the first for 300 s"]);
  const xlm = (why: "paused" | "limit", seconds: number) => now({ waiting: 1, seconds: 9, closed: { xlm: { why, seconds } } });
  assert.deepEqual(xlm("paused", 7100), [false, "Paused by the operator. They go on by themselves in about 2 hours. 1 waiting"]);
  assert.deepEqual(xlm("limit", 60), [null, "The operator's limit for today is reached. They go on by themselves within the hour. 1 waiting"]);
  // Their accounts' own.
  assert.deepEqual(now({ failed: 12, noTrustline: 12 }), [true, "12 refused by Stellar and tried again: 12 to accounts that can't receive the token yet"]);
  assert.deepEqual(now({ failed: 1 }), [null, "1 refused by Stellar and tried again"]);
  assert.deepEqual(now({ failed: 12, noTrustline: 3 })[0], null);
  assert.deepEqual(now({ failed: 10 }), [false, "10 refused by Stellar and tried again"]);
  assert.deepEqual(now({ waiting: 1, seconds: 400, failed: 1, held: true }), [false, "Paused, as the hub's books have less than the session owes. 1 waiting. 1 refused by Stellar and tried again"]);
});

test("records that break a rule of their app are told apart from those that their app does not take", () => {
  const text = (refused: number, againstRules?: number) => recordsRefused({ waiting: 0, seconds: 0, heard: 0, refused, againstRules });
  assert.equal(text(0), "");
  assert.equal(text(0, 0), "");
  assert.equal(text(1), ". 1 record is refused by their own app");
  assert.equal(text(1, 1), ". The session's changes to 1 record break a rule of their app, so Stellar keeps the last good state");
  assert.equal(text(1203, 3), ". 1,200 records are refused by their own app. The session's changes to 3 records break a rule of their app, so Stellar keeps the last good state");
});
