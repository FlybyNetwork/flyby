import assert from "node:assert/strict";
import { test } from "node:test";
import { broke } from "./broke.ts";

test("a record is asked for until it is home, and only then says if its terms were broken", async () => {
  for (const is of [true, false]) {
    const answers = [() => ({ over: false, broke: false }), () => { throw new Error("Stellar is busy"); }, () => ({ over: true, broke: is })];
    assert.equal(await broke(async () => answers.shift()!(), 1), is);
    assert.equal(answers.length, 0);
  }
  let asked = 0;
  assert.equal(await broke(async () => (asked++, { over: false, broke: false }), 1), false);
  assert.equal(asked, 12);
});
