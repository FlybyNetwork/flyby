import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { within } from "../src/within.ts";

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
