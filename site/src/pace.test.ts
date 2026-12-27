import assert from "node:assert/strict";
import { test } from "node:test";
import { heard, perSecond, type Reading } from "./pace.ts";

test("the pace is that of the last seconds, and begins anew after a rest of the page or of the session", () => {
  let readings: Reading[] = [];
  const paces: (number | undefined)[] = [];
  const read = (at: number, block: number) => paces.push(perSecond((readings = heard(readings, { at, block }))));
  for (let s = 0; s < 6; s++) read(s * 1000, 2 * s);
  // Hidden for ten minutes at two a second, then it is looked at.
  for (let s = 0; s < 3; s++) read(605_000 + s * 1000, 1210 + 100 * s);
  assert.deepEqual(paces, [undefined, 2, 2, 2, 2, 2, undefined, 100, 100]);
  // A pace that changes shows within the window.
  for (let s = 0; s < 4; s++) read(608_000 + s * 1000, 1412 + 2 * s);
  assert.equal(paces.at(-1), 2);
  assert(readings.length <= 5);
  read(612_000, 3);
  assert.equal(paces.at(-1), undefined);
});
