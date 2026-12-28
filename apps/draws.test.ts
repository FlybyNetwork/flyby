import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { Ahead, type Slot } from "./draws.ts";

mock.method(flyby_engine.v0_1.RandomRequestEvent, "decode", ((fields: object) => ({ fields })) as never);
const slot = (count: bigint) => ({ tag: 7n, count });
const settled = async () => { for (let i = 0; i < 20; i++) await null; };
/** Tries that are answered by hand. */
function trying() {
  const tries: ((it?: Slot) => void)[] = [];
  const ahead = new Ahead(() => new Promise((done, fail) => tries.push((it) => (it ? done({ events: [it as never] }) : fail(new Error("no answer"))))));
  return { ahead, tries };
}

test("what was read ahead is there at once, and for one request only", async () => {
  const { ahead, tries } = trying();
  void ahead.read();
  assert.deepEqual([ahead.isRead, ahead.take(), ahead.isRead], [true, undefined, false], "a press does not wait");
  tries[0]!(slot(1n));
  await settled();
  assert.equal(ahead.take(), undefined, "it was for the request that has gone out");
  void ahead.read();
  void ahead.read();
  tries[2]!(slot(3n));
  tries[1]!(slot(2n));
  await settled();
  assert.deepEqual([ahead.take(), ahead.take()], [slot(3n), undefined]);
});

test("a read that failed is tried once more, unless something else came first", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(AbortSignal, "timeout", () => new AbortController().signal);
  const { ahead, tries } = trying();
  const fail = async () => { tries.at(-1)!(); await settled(); };
  void ahead.read();
  await fail();
  t.mock.timers.tick(1999);
  assert.equal(tries.length, 1);
  t.mock.timers.tick(1);
  assert.equal(tries.length, 2);
  await fail();
  t.mock.timers.tick(60_000);
  assert.equal(tries.length, 2, "no more than once");
  void ahead.read();
  await fail();
  ahead.take();
  t.mock.timers.tick(60_000);
  assert.equal(tries.length, 3, "the player has pressed");
  void ahead.read();
  await fail();
  // The page is refreshed all the time, and one that can't work is not sent each time.
  const from = performance.now();
  const now = t.mock.method(performance, "now", () => from);
  for (let i = 0; i < 20; i++) ahead.refresh(false);
  assert.equal(tries.length, 4);
  ahead.refresh(true);
  ahead.refresh(true);
  assert.equal(tries.length, 5, "one is on its way");
  await fail();
  now.mock.mockImplementation(() => from + 30_001);
  ahead.refresh(false);
  assert.equal(tries.length, 6);
  await fail();
  t.mock.timers.tick(2000);
  tries.at(-1)!(slot(4n));
  await settled();
  assert.deepEqual(ahead.take(), slot(4n));
});
