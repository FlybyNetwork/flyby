import assert from "node:assert/strict";
import { test } from "node:test";
import { cashOutsNow, linkNow, recordsRefused, refusedText } from "./refused.ts";

test("withdrawals that Stellar refused are told with the reason, if the gateway knows it", () => {
  const text = (failed: number, more = {}) => refusedText({ waiting: 0, seconds: 0, failed, ...more });
  assert.equal(text(0), "");
  assert.equal(text(2), ". 2 refused by Stellar and tried again");
  assert.equal(text(2, { noTrustline: 2 }), ". 2 refused by Stellar and tried again: 2 to accounts that can't receive the token yet");
  assert.equal(
    text(1003, { noTrustline: 1, tooLittle: 1 }),
    ". 1,003 refused by Stellar and tried again: 1 to an account that can't receive the token yet, 1 to an account that doesn't exist yet, which takes 1 XLM or more, 1,001 for a reason we don't know yet",
  );
});

test("the status page is not green while Stellar refuses withdrawals for no known reason, or nobody is paid", () => {
  const now = (more: object) => cashOutsNow({ waiting: 0, seconds: 0, failed: 0, ...more });
  assert.deepEqual(now({}), [true, "None waiting"]);
  assert.deepEqual(now({ waiting: 2, seconds: 9 }), [true, "2 waiting, the first for 9 s"]);
  assert.deepEqual(now({ waiting: 2, seconds: 300 }), [false, "2 waiting, the first for 300 s"]);
  const xlm = (why: "paused" | "limit", seconds: number) => now({ waiting: 1, seconds: 9, closed: { xlm: { why, seconds } } });
  assert.deepEqual(xlm("paused", 7100), [false, "Paused by the operator. They go on by themselves in about 2 hours. 1 waiting"]);
  assert.deepEqual(xlm("limit", 60), [null, "The operator's limit for today is reached. They go on by themselves within the hour. 1 waiting"]);
  // Their accounts' own.
  assert.deepEqual(now({ failed: 12, noTrustline: 12 }), [true, "12 refused by Stellar and tried again: 12 to accounts that can't receive the token yet"]);
  assert.deepEqual(now({ failed: 12, fullOrFrozen: 12 }), [true, "12 refused by Stellar and tried again: 12 to accounts that take no more of the token, being full or frozen"]);
  assert.deepEqual(now({ failed: 1 }), [null, "1 refused by Stellar and tried again"]);
  assert.deepEqual(now({ failed: 12, noTrustline: 3 })[0], null);
  assert.deepEqual(now({ failed: 10 }), [false, "10 refused by Stellar and tried again"]);
  assert.deepEqual(now({ waiting: 1, seconds: 400, failed: 1, held: true }), [false, "Paused, as the hub's books have less than the session owes. 1 waiting. 1 refused by Stellar and tried again"]);
});

test("the status page is not green while the session is behind with its own events", () => {
  const link = { waiting: 0, seconds: 0, refused: 0, heard: 1 };
  assert.deepEqual(linkNow(link), [true, "All saved"]);
  assert.deepEqual(linkNow({ ...link, waiting: 2, refused: 1 }), [true, "On its way: 2. 1 record isn't saved now: its app refuses it, or its commit is over a limit for fees or size"]);
  assert.deepEqual(linkNow({ ...link, refused: 1 }), [true, "All else is saved. 1 record isn't saved now: its app refuses it, or its commit is over a limit for fees or size"]);
  assert.match(linkNow({ ...link, refused: 1, againstRules: 1 })[1], /^All else is saved\. The session's changes to 1 record break a rule/);
  assert.deepEqual(linkNow({ ...link, waiting: 2, seconds: 300 }), [false, "2 commits waiting, and none has landed for 300 s"]);
  assert.equal(linkNow({ ...link, heard: 300 })[0], false);
  const late = { ...link, index: 600 };
  assert.deepEqual(linkNow(late), [false, "The session is 600 s behind in reading its own events, so new commits and withdrawals wait"]);
  assert.deepEqual(cashOutsNow({ waiting: 0, seconds: 0, failed: 0 }, late), [null, "It can't tell of new ones"]);
  const blind = { ...link, read: 900 };
  assert.deepEqual(linkNow(blind), [false, "The session hasn't read its own events for 900 s, so new commits and withdrawals wait"]);
  assert.deepEqual(cashOutsNow({ waiting: 0, seconds: 0, failed: 0 }, blind), [null, "It can't tell of new ones"]);
  const fresh = { ...link, read: 1, longest: 0 };
  assert.deepEqual([linkNow(fresh), cashOutsNow({ waiting: 0, seconds: 0, failed: 0 }, fresh)], [[true, "All saved"], [true, "None waiting"]]);
});

test("the status page is not green while payouts, commits or results wait for a reason of their own", () => {
  const cashOuts = { waiting: 0, seconds: 0, failed: 0 }, link = { waiting: 0, seconds: 0, refused: 0, heard: 1, read: 1 };
  assert.deepEqual(cashOutsNow({ ...cashOuts, spaced: 3 }), [null, "3 wait for up to a day, as their owners have had today's share"]);
  assert.deepEqual(cashOutsNow({ waiting: 2, seconds: 9, failed: 0, spaced: 1 }), [null, "2 waiting, the first for 9 s. 1 more waits for up to a day, as its owner has had today's share"]);
  assert.deepEqual(cashOutsNow({ ...cashOuts, uncounted: true }), [null, "Waiting for the first count of the hub's books. 0 waiting"]);
  assert.deepEqual(cashOutsNow({ waiting: 2, seconds: 300, failed: 0, uncounted: true }), [false, "Waiting for the first count of the hub's books. 2 waiting"]);
  assert.deepEqual(linkNow({ ...link, over: 1 }), [null, "The commits of 1 app wait for up to a day, as it has cost today's share of fees"]);
  assert.deepEqual(linkNow({ ...link, waiting: 4, over: 2 }), [null, "On its way: 4. The commits of 2 apps wait for up to a day, as they have cost today's share of fees"]);
  assert.deepEqual(linkNow({ ...link, results: { seconds: 3700, failing: 3600 } }), [false, "The session's results haven't reached Stellar for 3600 s"]);
  assert.deepEqual(linkNow({ ...link, results: { seconds: 3700, failing: 299 } }), [true, "All saved"]);
  assert.deepEqual(linkNow({ ...link, results: { seconds: 60, putOff: 17_000 } }), [null, "The next results are posted in about 5 hours, as the last ones cost much"]);
});

test("the status page tells of an app whose commits wait while others land", () => {
  const link = { waiting: 1200, seconds: 2, longest: 3600, refused: 0, heard: 1, read: 1 };
  assert.deepEqual(linkNow(link), [null, "On its way: 1,200. One app has waited 3600 s, while others go on"]);
  assert.deepEqual(linkNow({ ...link, longest: 299 }), [true, "On its way: 1,200"]);
  // None lands at all.
  assert.deepEqual(linkNow({ ...link, seconds: 300 }), [false, "1,200 commits waiting, and none has landed for 300 s"]);
});

test("records that break a rule of their app are told apart from those that are held back for another reason", () => {
  const text = (refused: number, againstRules?: number) => recordsRefused({ waiting: 0, seconds: 0, heard: 0, refused, againstRules });
  assert.equal(text(0), "");
  assert.equal(text(0, 0), "");
  assert.equal(text(1), ". 1 record isn't saved now: its app refuses it, or its commit is over a limit for fees or size");
  assert.equal(text(1, 1), ". The session's changes to 1 record break a rule of their app, so Stellar keeps the last good state");
  assert.equal(text(1203, 3), ". 1,200 records aren't saved now: their app refuses them, or their commits are over a limit for fees or size. The session's changes to 3 records break a rule of their app, so Stellar keeps the last good state");
});
