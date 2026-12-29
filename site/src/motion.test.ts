import assert from "node:assert/strict";
import { mock, test } from "node:test";

/** How many points of lines were drawn in the last picture. */
let points = 0;
const pen: object = new Proxy({}, {
  get: (_, name) => (name === "clearRect" ? () => { points = 0; } : name === "lineTo" ? () => { points++; } : () => ({ addColorStop() {} })),
  set: () => true,
});
const canvas = { dataset: { art: "prices" }, clientWidth: 400, clientHeight: 150, getContext: () => pen };
let [resize, seen] = [() => {}, (_is: boolean) => {}];
let frame = (_now: number) => {};
Object.assign(globalThis, {
  matchMedia: () => new EventTarget(), devicePixelRatio: 1,
  document: { querySelectorAll: () => [canvas] },
  ResizeObserver: class { constructor(run: () => void) { resize = run; } observe() {} },
  IntersectionObserver: class { constructor(run: (of: object[]) => void) { seen = (isIntersecting) => run([{ isIntersecting }]); } observe() {} },
  requestAnimationFrame: (run: typeof frame) => (frame = run),
});
const clamp = (x: number) => Math.min(1, Math.max(0, x));
mock.module("./passage.ts", { namedExports: { clamp, ease: clamp, HOT: "", INK: "" } });
const { line, SPAN } = await import("./motion.ts");
const { still } = await import("./still.ts");

test("after Pause the line of prices is there for whoever comes to it later, and stays as it was", (t) => {
  let now = 100_000;
  t.mock.method(performance, "now", () => now);
  const draw = () => (frame(now), points);
  /** The session's prices up to this moment, as the page reads them. */
  const hear = () => Object.assign(line, { skew: 0, isWhole: true, marks: Array.from({ length: 80 }, (_, i) => ({ at: now - 79_000 + i * 1000, price: 100 + (i % 7) })) });
  resize();
  hear();
  still.isPaused = true;
  now += 30_000;
  seen(true);
  const whole = draw();
  assert(whole > SPAN / 1000, `only ${whole} points`);
  now += 60_000;
  resize();
  assert.equal(points, whole, "also once the window has another size");

  // The page had left them long before, and Pause came later.
  still.isPaused = false;
  now += 60_000;
  assert(draw() < 5, "too old to be shown as live");
  still.isPaused = true;
  assert.equal(draw(), whole);

  // It was paused before there were any.
  still.isPaused = false;
  line.isWhole = false;
  draw();
  still.isPaused = true;
  now += 30_000;
  assert(draw() < 5);
  hear();
  assert.equal(draw(), whole);
  now += 30_000;
  assert.equal(draw(), whole);
});
