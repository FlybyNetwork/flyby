import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { FaucetEmpty, NoAnswer, NoTokens, NotTaken } from "@flyby/sdk";
import { patient, together, whyNoGift } from "./patient.ts";

test("an empty faucet is asked again by itself, with a countdown and in plain words", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const said: string[] = [], why = [new FaucetEmpty("Too many faucet requests; try again later"), new NoTokens("This account has no session tokens, which every call needs. Ask flyby.faucet for some first")];
  let isDone = false;
  const money = patient(async () => { if (why.length) throw why.shift(); return 100; }, (text) => said.push(text)).finally(() => { isDone = true; });
  while (!isDone) {
    await new Promise((next) => setImmediate(next));
    mock.timers.tick(1000);
  }
  mock.timers.reset();
  assert.equal(await money, 100);
  assert.equal(said.length, 42);
  assert.deepEqual(said.slice(0, 2), ["The test faucet is empty right now. Trying again in 20 s", "The test faucet is empty right now. Trying again in 19 s"]);
  assert.doesNotMatch(said.join(), /session tokens|flyby\.faucet/);
});

test("a network that had its share is told so, and when there is more", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const said: string[] = [];
  const why = new FaucetEmpty("Too many faucet requests from your network, which has had its share for now. Try again in 12 minutes");
  let failed: unknown;
  void patient(async () => { throw why; }, (text) => said.push(text)).catch((e) => { failed = e; });
  while (!failed) {
    await new Promise(setImmediate);
    t.mock.timers.tick(1000);
  }
  assert.equal(said[0], "Your network has had its share of test money. There is more in 12 minutes. Trying again in 20 s");
  assert.equal(failed, why);
});

test("whatever the test faucet said, each app tells it the same way and truly", () => {
  const none = new NotTaken("The session gave nothing. Ask again");
  for (const [e, why, again] of [
    [new FaucetEmpty("Too many faucet requests from your network, which has had its share for now. Try again in 5 minutes"), /^Your network has had its share/, "in 5 minutes"],
    [new FaucetEmpty("Too many calls"), /^Too many calls come from your network$/, "in a few seconds"],
    [new FaucetEmpty("Friendbot refused: 429"), /faucet is empty/, "in a few minutes"],
    [new NotTaken("This session has nearly run out of room, so until its operator makes room it gives nothing away"), /nearly full/, "later"],
    [new NotTaken("Stellar's Friendbot gave no account, so the session gave nothing. Ask again"), /^Stellar's test faucet made you no account$/, "in a minute"],
    [new NoAnswer("No answer from the faucet: The session did not answer"), /didn't answer/, "in a moment"],
    [new NotTaken("Another session runs here now, and it takes no call that was signed for the one before"), /^A new session has started$/, "after you reload the page"],
    [none, /gave nothing$/, "in a minute"], [new TypeError("fetch failed"), /^The session isn't answering$/, "in a moment"],
  ] as const) {
    const said = whyNoGift(e);
    assert.match(said[0], why);
    assert.equal(said[1], again);
  }
});

test("one turned away for too many calls isn't told that the faucet is empty", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const said: string[] = [];
  let [tries, isDone] = [0, false];
  void patient(async () => { if (!tries++) throw new FaucetEmpty("Too many calls"); }, (text) => said.push(text)).finally(() => { isDone = true; });
  while (!isDone) {
    await new Promise(setImmediate);
    t.mock.timers.tick(1000);
  }
  assert.equal(said[0], "Too many calls come from your network. Trying again in 20 s");
});

test("what fails for another reason is not tried again, as it may have been sent", async () => {
  let tries = 0;
  for (const why of [new Error("Stellar may have taken the call"), new NoAnswer("No answer from the faucet: Nobody knows whether the XLM came"), new NotTaken("The session did not take the faucet's calls, so no XLM was sent")]) {
    await assert.rejects(patient(async () => { tries++; throw why; }, (text) => assert.fail(text)), why);
  }
  assert.equal(tries, 3);
});

test("once one of several things failed, a countdown beside it does not hide why, and asks no more", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const said: string[] = [];
  let asked = 0;
  const empty = async () => { asked++; throw new FaucetEmpty("Too many faucet requests; try again later"); };
  const both = together((text) => said.push(text), async () => { await null; await null; await null; throw new Error("needs a memo"); }, (say) => patient(empty, say));
  await assert.rejects(both, /memo/);
  const before = said.length;
  for (let s = 0; s < 30; s++) {
    t.mock.timers.tick(1000);
    await new Promise(setImmediate);
  }
  assert.deepEqual([said.length, asked], [before, 1]);
});
