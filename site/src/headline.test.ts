import assert from "node:assert/strict";
import { test } from "node:test";
import { type Good, headline } from "./headline.ts";

test("the status page's title says that everything answers only if each part does", () => {
  const says = (...all: Good[]) => headline(all.map((good, i) => ({ name: "ABCDE"[i]!, good })));
  assert.equal(says(true, true), "Everything answers");
  // Such as Tapline while its XLM board is closed.
  assert.equal(says(true, null), "Everything answers");
  assert.equal(says(true, undefined), "Checking");
  assert.equal(says(true, "moving"), "B is being moved to the new session");
  assert.equal(says("moving", "moving", null), "2 apps are being moved to the new session");
  assert.equal(says("moving", undefined), "Checking");
  assert.equal(says(false, "moving", undefined), "A has a problem");
  assert.equal(says(false, true, false), "A and C have a problem");
  assert.equal(says(false, false, false), "A, B and C have a problem");
  assert.equal(says(false, false, false, false), "A, B and 2 others have a problem");
});
