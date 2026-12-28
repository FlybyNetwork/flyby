import assert from "node:assert/strict";
import { test } from "node:test";
import { refusedText } from "./refused.ts";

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
