import assert from "node:assert/strict";
import { test } from "node:test";
import { ballAt, FREE_MS, LANDS_MS, ORDER, POCKET, pocketOf, runTo } from "./wheel.ts";

const near = (a: number, b: number, by: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) <= by;

test("the wheel has every number once", () => {
  assert.deepEqual([...ORDER].sort((a, b) => a - b), Array.from({ length: 37 }, (_, number) => number));
});

test("the ball comes to rest in the pocket of its number, by five seconds", () => {
  for (const number of ORDER) {
    const run = runTo(number, 120);
    assert.equal(run.lands, LANDS_MS);
    const rest = ballAt(LANDS_MS, run);
    assert.deepEqual([rest.angle, rest.height, rest.speed], [pocketOf(number), 0, 0]);
    // It gets there by itself, not with a jump at the end.
    assert.ok(near(ballAt(LANDS_MS - 1, run).angle, rest.angle, 1e-4), String(number));
  }
});

test("the ball only ever slows down and never turns back, however late its number comes", () => {
  for (const number of ORDER) {
    for (const known of [0, FREE_MS, 1700, 4000, 9000]) {
      const run = runTo(number, known);
      let last = ballAt(0, run);
      for (let t = 5; t < run.lands; t += 5) {
        const ball = ballAt(t, run);
        assert.ok(ball.angle < last.angle, `${number} known at ${known} turns back at ${t}`);
        assert.ok(last.angle - ball.angle < POCKET, `${number} known at ${known} jumps at ${t}`);
        assert.ok(Math.abs(ball.height - last.height) < 0.05, `${number} known at ${known} falls at once at ${t}`);
        last = ball;
      }
    }
  }
});

test("nothing tells the number while the ball runs free", () => {
  for (const number of ORDER) assert.deepEqual(ballAt(FREE_MS, runTo(number)), ballAt(FREE_MS));
});
