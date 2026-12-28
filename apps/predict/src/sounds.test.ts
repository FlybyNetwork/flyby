import assert from "node:assert/strict";
import { test } from "node:test";
import * as dice from "../../dice/src/sounds.ts";
import * as engulf from "../../engulf/src/sounds.ts";
import * as exchange from "../../exchange/src/sounds.ts";
import * as overgrow from "../../overgrow/src/sounds.ts";
import { type Note, pitch } from "../../sounds.ts";
import * as predict from "./sounds.ts";

test("every app's sounds are short, quiet and in the one key", () => {
  const all: Record<string, Note[]> = {};
  for (const sound of ["up", "down", "won", "back", "lost"] as const) all[`predict ${sound}`] = predict.notes(sound);
  for (const sound of ["placed", "refused", "bought", "sold", "taken", "cancelled"] as const) all[`exchange ${sound}`] = exchange.notes(sound);
  for (const gain of [0, 1, 9]) all[`plant ${gain}`] = overgrow.notes("plant", { gain });
  for (const sound of ["refused", "grow", "won", "over"] as const) all[`overgrow ${sound}`] = overgrow.notes(sound);
  for (const size of [0, 1, 9]) all[`ate ${size}`] = engulf.notes("ate", { size });
  for (const row of [0, 3, 30]) all[`dot ${row}`] = engulf.notes("dot", { row });
  for (const sound of ["split", "shoot", "eaten", "in", "out", "over"] as const) all[`engulf ${sound}`] = engulf.notes(sound);
  for (const face of [2, 3, 4, 5, 6]) all[`landed ${face}`] = dice.notes("landed", { face });
  for (const sound of ["roll", "gone", "banked"] as const) all[`dice ${sound}`] = dice.notes(sound);
  const scale = new Set(Array.from({ length: 25 }, (_, step) => pitch(step)));
  for (const [name, notes] of Object.entries(all)) {
    assert.ok(notes.length > 0, name);
    for (const { at, length, level, pitch } of notes) {
      assert.ok(at + length <= 1.2 && level <= 0.07, name);
      assert.ok(scale.has(pitch), name);
    }
  }
});
