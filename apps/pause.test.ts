import assert from "node:assert/strict";
import { test } from "node:test";
import { pauseAfter } from "./pause.ts";

test("a page looks as often as ever while the session answers, and ever more seldom after errors", (t) => {
  const random = t.mock.method(Math, "random", () => 0.5);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 60, 0].map((errors) => pauseAfter(errors, 60)), [60, 60, 120, 240, 480, 960, 1000, 1000, 60]);
  random.mock.mockImplementation(() => 0);
  assert.equal(pauseAfter(60, 60), 500);
  random.mock.mockImplementation(() => 0.999);
  assert.ok(pauseAfter(60, 60) < 1500);
});
