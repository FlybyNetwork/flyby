import assert from "node:assert/strict";
import { test } from "node:test";
import { CAUGHT_MS, Example } from "./example.ts";
import { BEAT_MS, between, length, seatOf } from "./rules.ts";

test("whoever opens the page sees a chase within two seconds", () => {
  const example = new Example(), { arena } = example, worths = arena.worths();
  const hunter = worths.indexOf(Math.max(...worths));
  let splitAt = 0, caughtAt = 0, eaten = 0;
  for (let now = BEAT_MS; now <= 2000; now += BEAT_MS) {
    const before = arena.worths(), dots = arena.dots.filter((dot) => dot.worth);
    example.step();
    eaten += dots.filter((dot) => !arena.dots.includes(dot)).length;
    if (arena.pieces.some((p) => seatOf(p) === hunter && p.lunges)) splitAt ||= now;
    if (before.some((worth, seat) => worth && !arena.worths()[seat] && seat !== hunter)) caughtAt ||= now;
    const middle = arena.pieces.find((p) => seatOf(p) === hunter)!.at;
    const near = arena.pieces.filter((p) => length(between(p.at, middle)) < 900 * 16);
    assert.ok(new Set(near.map(seatOf)).size >= 5, `${near.length} cells near at ${now} ms`);
  }
  assert.ok(splitAt >= 500 && splitAt < caughtAt, `split at ${splitAt}, caught at ${caughtAt}`);
  assert.ok(Math.abs(CAUGHT_MS - caughtAt) <= 2 * BEAT_MS);
  assert.ok(eaten >= 5);
});
