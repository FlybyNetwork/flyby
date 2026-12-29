import assert from "node:assert/strict";
import { mock, test } from "node:test";

mock.module(new URL("./pulse.ts", import.meta.url).href, { namedExports: { ANSWER_MS: 0, GATEWAY: "" } });
mock.module(new URL("./entries.ts", import.meta.url).href, { namedExports: { known: new Map(), row() {}, short() {}, showRows() {} } });
const { fromHow, none, overTime } = await import("./callers.ts");

test("the figures say how far back they go", () => {
  const at = 1_798_416_000_000, before = (minutes: number) => overTime({ since: at - minutes * 60_000, at });
  assert.deepEqual([0, 1, 12, 54, 55, 60].map(before), ["in the last minute", "in the last minute", "in the last 12 minutes", "in the last 54 minutes", "in the last hour", "in the last hour"]);
});

test("accounts are counted in words, and not made up where the session stops counting", () => {
  assert.deepEqual([[0, 0], [1, 1], [1300, 1200], [30_000, 20_001]].map(([calls, accounts]) => fromHow({ calls: calls!, accounts: accounts! })), ["calls from 0 accounts", "call from 1 account", "calls from 1,200 accounts", "calls from over 20,000 accounts"]);
});

test("a group whose newest calls aren't kept any more doesn't say that it had none", () => {
  assert.equal(none({ calls: 0 }, "in the last hour"), "None in the last hour. New ones appear by themselves.");
  assert.equal(none({ calls: 3 }, "in the last hour"), "The latest ones aren't kept any more. New ones appear by themselves.");
});
