import assert from "node:assert/strict";
import { test } from "node:test";
import { Distance } from "./distance.ts";

test("a call's time is split by the quickest request, and only where that can be told", () => {
  const distance = new Distance();
  distance.heard(480);
  distance.heard(148.4);
  assert.equal(distance.split(166), undefined, "two requests, and the first opened the line");
  distance.heard(151);
  assert.equal(distance.split(166.2), "148 ms to our server and back, 18 ms on the session");
  assert.equal(distance.split(148), undefined, "no call is quicker than the way");
  for (let i = 0; i < 10; i++) distance.heard(40);
  assert.equal(distance.split(58), "40 ms to our server and back, 18 ms on the session");
  for (let i = 0; i < 10; i++) distance.heard(90);
  assert.equal(distance.split(100), "90 ms to our server and back, 10 ms on the session", "they are somewhere else now");
});

test("it asks three times at first, then once, and an answer that is no answer doesn't count", async (t) => {
  let ok = true, now = 0;
  const asked: string[] = [];
  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url: string) => (asked.push(url), (now += 30), { ok }));
  const distance = new Distance();
  ok = false;
  await distance.measure("http://session");
  assert.deepEqual([asked.length, distance.split(50)], [1, undefined]);
  ok = true;
  await distance.measure("http://session");
  assert.equal(asked.length, 4);
  assert.equal(distance.split(50), "30 ms to our server and back, 20 ms on the session");
  await distance.measure("http://session");
  assert.deepEqual([asked.length, asked[4]], [5, "http://session/status"]);
  ok = false;
  await distance.measure("http://session");
  assert.equal(distance.split(50), undefined, "a request failed, so nothing is said until three went through");
});
