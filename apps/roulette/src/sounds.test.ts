import assert from "node:assert/strict";
import { test } from "node:test";
import { pitch } from "../../sounds.ts";
import { notes } from "./sounds.ts";

test("the sounds are short, quiet and in the one key", () => {
  const scale = new Set(Array.from({ length: 25 }, (_, step) => pitch(step)));
  const all = (["chip", "refused", "spin", "tick", "back", "lost", "cashed"] as const).map((sound) => notes(sound));
  for (const times of [1, 2, 36]) all.push(notes("won", { times }));
  for (const some of all) {
    assert.ok(some.length > 0);
    for (const { at, length, level, pitch } of some) {
      assert.ok(at + length <= 1.2 && level <= 0.07);
      assert.ok(scale.has(pitch));
    }
  }
});
