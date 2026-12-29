import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { Turns } from "../src/turns.ts";
import { answered, listenFor, within } from "../src/within.ts";

test("work ends when its time is over or all is stopped, and leaves nothing behind", async () => {
  const stop = new AbortController();
  const hangs = (signal: AbortSignal) => new Promise<never>((_, failed) => {
    if (signal.aborted) failed(signal.reason);
    signal.addEventListener("abort", () => failed(signal.reason));
  });
  assert.equal(await within(stop.signal, 1000, async () => 7), 7);
  await assert.rejects(within(stop.signal, 10, hangs), { name: "TimeoutError" });
  assert.equal(getEventListeners(stop.signal, "abort").length, 0);
  const work = within(stop.signal, 60_000, hangs);
  stop.abort(new Error("enough"));
  await assert.rejects(work, /enough/);
  await assert.rejects(within(stop.signal, 60_000, hangs), /enough/);
  assert.equal(getEventListeners(stop.signal, "abort").length, 0);
});

test("an engine that never answers holds up the next turn only so long", async () => {
  const turns = new Turns(1, 1);
  const start = Date.now();
  const order = turns.run("", () => answered(new Promise<never>(() => {}), 100));
  const commit = turns.run("", async () => Date.now() - start);
  await assert.rejects(order, /No answer in 100 ms/);
  assert(await commit < 2000);
  assert.equal(await answered(Promise.resolve(7), 100), 7);
});

test("a start is over when nothing is heard of it for too long, and not once it is done", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let overs = 0;
  const quiet = listenFor(1000, () => overs++);
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(900);
    quiet.heard();
  }
  assert.equal(overs, 0);
  t.mock.timers.tick(1000);
  assert.equal(overs, 1);
  const ready = listenFor(1000, () => overs++);
  ready.done();
  ready.heard();
  t.mock.timers.tick(5000);
  assert.equal(overs, 1);
});
