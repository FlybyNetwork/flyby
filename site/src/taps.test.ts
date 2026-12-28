import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { tapsOn, WAITING } from "./taps.ts";

function page(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const line = { textContent: "" as string | null };
  const taps = tapsOn(line);
  const tap = () => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const said = taps(() => promise, (e) => String(e));
    return { lands: () => (resolve(), said), fails: (why: string) => (reject(why), said) };
  };
  return { line, tap, wait: (ms: number) => t.mock.timers.tick(ms) };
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

test("what the page itself is at comes back, or stays if it was written since", async (t) => {
  const { line, tap, wait } = page(t);
  line.textContent = "Saving the count on Stellar";
  await tap().lands();
  assert.equal(line.textContent, "Saving the count on Stellar");
  const slow = tap();
  wait(2000);
  assert.equal(line.textContent, WAITING);
  await slow.lands();
  assert.equal(line.textContent, "Saving the count on Stellar");
  await tap().fails("You're offline");
  line.textContent = "Sending the total back";
  await tap().lands();
  assert.equal(line.textContent, "Sending the total back");
});
