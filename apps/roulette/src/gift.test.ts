import assert from "node:assert/strict";
import { test } from "node:test";
import { FaucetEmpty, NoAnswer, NoTokens, NotTaken } from "@flyby/sdk";
import { askingAgain, isDry, NoGift, waiting } from "./gift.ts";

const turns = () => new Promise((done) => setTimeout(done, 0));
const none = new NoGift("Too many faucet requests; try again later");

test("a faucet that has nothing is asked again after 15 seconds, then less often, until it gives", async () => {
  let [now, asked, came] = [0, 0, 0];
  let why: Error | undefined = none;
  const gift = askingAgain(async () => {
    asked++;
    if (why) throw why;
    return true;
  }, () => came++, () => now);
  assert.equal(gift.waits, undefined);
  await assert.rejects(gift.ready(), none);
  assert.equal(gift.waits!.seconds, 15);
  now = 5_000;
  gift.tick();
  assert.equal(asked, 1);
  // A tap asks at once, and the countdown goes on.
  await assert.rejects(gift.ready(), none);
  assert.deepEqual([asked, gift.waits!.seconds], [2, 10]);
  for (const [at, next] of [[15_000, 30], [45_000, 60], [105_000, 60]] as const) {
    now = at;
    gift.tick();
    gift.tick();
    await turns();
    assert.equal(gift.waits!.seconds, next);
  }
  assert.deepEqual([asked, came], [5, 0]);
  why = undefined;
  now = 165_000;
  gift.tick();
  await turns();
  assert.deepEqual([asked, came, gift.waits], [6, 1, undefined]);
});

test("what a player reads while waiting is plain, whatever the error says", () => {
  const dry = new NoTokens("This account has no session tokens, which every call needs. Ask flyby.faucet for some first");
  assert.ok(isDry(dry));
  for (const why of [none, dry, new Error("fetch failed")]) {
    for (const hasDollars of [false, true]) {
      const text = waiting({ why, seconds: 12 }, hasDollars).join(". ");
      assert.match(text, /Trying again in 12 s\.$/);
      assert.doesNotMatch(text, /token|faucet|fetch/i);
    }
  }
  assert.match(waiting({ why: none, seconds: 0 }, false)[1], /Trying again now/);
  const share = new NoGift("None", { cause: new FaucetEmpty("Too many faucet requests from your network, which has had its share for now. Try again in 12 minutes") });
  for (const hasDollars of [false, true]) assert.equal(waiting({ why: share, seconds: 12 }, hasDollars)[1], "Your network has had its share of test money. There is more in 12 minutes. Trying again in 12 s.");
  const said = (cause: Error) => waiting({ why: new NoGift("None", { cause }), seconds: 12 }, false)[1];
  assert.equal(said(new FaucetEmpty("Too many calls")), "Too many calls come from your network. Trying again in 12 s.");
  assert.match(said(new NotTaken("This session has nearly run out of room, so until its operator makes room it gives nothing away")), /^The session is nearly full/);
  assert.match(said(new NotTaken("The session gave nothing. Ask again")), /gave nothing/);
});
