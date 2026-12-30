import assert from "node:assert/strict";
import { test } from "node:test";
import { heard, lasts, perSecond, type Reading } from "./pace.ts";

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

test("a session at rest without prices has a pace, and one that stopped has none within three seconds", () => {
  for (const begins of [0, 200, 700, 1400]) {
    let readings: Reading[] = [];
    const read = (at: number, until = at) => perSecond((readings = heard(readings, { at, block: Math.floor((Math.min(at, until) + begins) / 1500) })));
    for (let at = 0; at <= 20_000; at += 500) assert.notEqual(read(at), 0, `after ${at} ms`);
    for (let at = 20_500; at <= 23_500; at += 500) read(at, 20_000);
    assert.equal(perSecond(readings), 0);
  }
});

test("the room on the disk is told in hours, then in days, and not at all in months or unknown", () => {
  const say = (hours: number) => /enough for (.+) if it goes on as in the last hour/.exec(lasts(50, hours))?.[1];
  assert.deepEqual([0, 1, 7, 47, 48, 95, 1440].map(say), ["less than an hour", "about 1 hour", "about 7 hours", "about 47 hours", "about 2 days", "about 3 days", "about 60 days"]);
  assert.deepEqual([lasts(50, 1441), lasts(50), lasts(1, 0), lasts(1)], ["", "", ...Array(2).fill(", so the session takes only withdrawals")]);
  assert.deepEqual([lasts(50, undefined, 24), lasts(50, undefined, 1), lasts(1, undefined, 24)], [". The last 24 hours are kept", ". The last hour is kept", ", so the session takes only withdrawals"]);
});
