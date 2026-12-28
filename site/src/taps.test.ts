import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { noticeOn, WAITING } from "./taps.ts";

function page(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const line = { textContent: "" as string | null };
  const notice = noticeOn(line);
  const tap = () => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const said = notice.tap(() => promise, (e) => String(e));
    return { lands: () => (resolve(), said), fails: (why: string) => (reject(why), said) };
  };
  return { line, notice, tap, wait: (ms: number) => t.mock.timers.tick(ms) };
}

test("a failure goes with the next tap that lands, and not with one from before it", async (t) => {
  const { line, tap } = page(t);
  const early = tap();
  await tap().fails("You're offline");
  await early.lands();
  assert.equal(line.textContent, "You're offline");
  await tap().lands();
  assert.equal(line.textContent, "");
});

test("a tap without an answer says so after two seconds, until none is waited for", async (t) => {
  const { line, tap, wait } = page(t);
  const [one, two] = [tap(), tap()];
  wait(1999);
  assert.equal(line.textContent, "");
  wait(1);
  assert.equal(line.textContent, WAITING);
  await one.lands();
  await tap().lands();
  assert.equal(line.textContent, WAITING);
  await two.lands();
  assert.equal(line.textContent, "");
  const three = tap();
  wait(2000);
  await three.fails("No answer");
  assert.equal(line.textContent, "No answer");
});

test("a failure stands until a later tap lands, whichever earlier ones wait or land meanwhile", async (t) => {
  const { line, tap, wait } = page(t);
  const [one, two, three] = [tap(), tap(), tap()];
  wait(1000);
  await three.fails("Refused");
  wait(1000);
  assert.equal(line.textContent, "Refused", "an earlier one turned slow");
  await one.lands();
  assert.equal(line.textContent, "Refused");
  const four = tap();
  wait(2000);
  assert.equal(line.textContent, WAITING, "a later one waits");
  await four.lands();
  assert.equal(line.textContent, WAITING, "the second still does");
  await two.lands();
  assert.equal(line.textContent, "");
});

test("a save and a tap that fail with the same words are two failures", async (t) => {
  const { line, notice, tap, wait } = page(t);
  notice.begin("Saving the count on Stellar");
  await tap().fails("You're offline");
  notice.say("You're offline");
  await tap().lands();
  assert.equal(line.textContent, "You're offline", "the save's stands");
  const slow = tap();
  wait(2000);
  notice.begin("Sending the total back");
  notice.say("");
  assert.equal(line.textContent, WAITING, "the end of a step ends no tap");
  await slow.fails("No answer");
  assert.equal(line.textContent, "No answer");
  notice.begin("Saving the count on Stellar");
  assert.equal(line.textContent, "Saving the count on Stellar", "whoever goes on has read it");
});

test("the taps of a flight that is over say nothing any more", async (t) => {
  const { line, notice, tap, wait } = page(t);
  const [slow, late] = [tap(), tap()];
  wait(1500);
  const young = tap();
  wait(500);
  await late.fails("Refused");
  notice.begin("Sending the total back");
  notice.forget();
  assert.equal(line.textContent, "Sending the total back");
  notice.say("");
  wait(2000);
  assert.equal(line.textContent, "", "one that is slow only now");
  await slow.fails("No answer");
  await young.fails("No answer");
  assert.equal(line.textContent, "");
  await tap().fails("Refused");
  assert.equal(line.textContent, "Refused", "the next flight's are heard");
});

test("what the page itself is at comes back, or what it is at since", async (t) => {
  const { line, notice, tap, wait } = page(t);
  notice.begin("Saving the count on Stellar");
  await tap().lands();
  assert.equal(line.textContent, "Saving the count on Stellar");
  const slow = tap();
  wait(2000);
  assert.equal(line.textContent, WAITING);
  await slow.lands();
  assert.equal(line.textContent, "Saving the count on Stellar");
  await tap().fails("You're offline");
  notice.begin("Sending the total back");
  await tap().lands();
  assert.equal(line.textContent, "Sending the total back");
});
