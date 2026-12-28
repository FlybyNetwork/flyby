import assert from "node:assert/strict";
import { test } from "node:test";
import { Alone } from "./alone.ts";

// Node 22 has no locks.
test("one window at a time goes on, also after one that let go before the browser had answered", { skip: !navigator.locks }, async () => {
  const [one, other] = [new Alone("test"), new Alone("test")];
  assert.deepEqual([await one.hold(), await one.hold(), await other.hold()], [true, true, false]);
  one.free();
  assert.ok(await one.hold(), "it takes back what it has just let go of");
  one.free();
  const early = one.hold();
  one.free();
  assert.equal(await early, false);
  assert.ok(await other.hold());
  other.free();
  const [dropped, wanted] = [one.hold(), (one.free(), one.hold())];
  assert.deepEqual([await dropped, await wanted, await other.hold()], [false, true, false]);
  one.free();
});
