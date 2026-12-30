import assert from "node:assert/strict";
import { test } from "node:test";
import { type Good, headline } from "./headline.ts";

test("the status page's title says that everything answers only if each part does", () => {
  const says = (...all: Good[]) => headline(all.map((good, i) => ({ name: "ABCDE"[i]!, good })));
  assert.equal(says(true, true), "Everything answers");
  // Such as Tapline while its XLM board is closed.
  assert.equal(says(true, null), "Everything answers");
  assert.equal(says(true, undefined), "Checking");
  assert.equal(says(true, "behind", "stopped", undefined), "B isn't on this session yet");
  assert.equal(says("behind", "behind", null), "2 apps aren't on this session yet");
  assert.equal(says(false, "behind", undefined), "A has a problem");
  assert.equal(says(true, "stopped", null), "B takes nothing new right now");
  assert.equal(says("stopped", "stopped"), "2 apps take nothing new right now");
  assert.equal(says("stopped", undefined), "Checking");
  assert.equal(says(true, "unread", "stopped", null), "B can't be checked right now");
  assert.equal(says("unread", false), "B has a problem");
  assert.equal(says(false, true, false), "A and C have a problem");
  assert.equal(says(false, false, false), "A, B and C have a problem");
  assert.equal(says(false, false, false, false), "A, B and 2 others have a problem");
});
