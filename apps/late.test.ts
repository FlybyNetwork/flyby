import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { closer } from "./late.ts";

let now = 0;
mock.method(performance, "now", () => now);
mock.method(console, "warn", () => {});
const settled = () => new Promise((done) => setImmediate(done));

test("what is late is closed again and again until it is over, calmly, and one call at a time", async () => {
  let late: bigint | undefined;
  const calls: [bigint, number][] = [];
  let answer = () => {};
  const beat = closer(() => late, (id) => {
    calls.push([id, now]);
    return new Promise((_, no) => { answer = () => no(new Error("This account has no session tokens")); });
  });
  beat();
  late = 7n;
  beat();
  now = 100_000;
  beat();
  assert.deepEqual(calls, [[7n, 0]], "the first has no answer yet");
  answer();
  await settled();
  calls.length = 0;
  for (; now < 400_000; now += 250) {
    beat();
    answer();
    await settled();
  }
  assert.deepEqual(calls.map(([, at]) => at), [105_000, 115_000, 135_000, 175_000, 235_000, 295_000, 355_000]);
  [late, calls.length] = [undefined, 0];
  now += 250;
  beat();
  late = 8n;
  beat();
  assert.deepEqual(calls, [[8n, now]], "another one doesn't wait for the first");
  // Nor for the wait after a call for the one before that was still on its way.
  calls.length = 0;
  late = 9n;
  beat();
  answer();
  await settled();
  beat();
  assert.deepEqual(calls, [[9n, now]]);
});
