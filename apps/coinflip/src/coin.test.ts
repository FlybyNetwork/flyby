import assert from "node:assert/strict";
import { test } from "node:test";

/** What was written on the coin last. */
let side = "";
const c = new Proxy({} as Record<string, unknown>, {
  get: (_, key) => (text: string) => {
    if (key === "fillText") side = text;
    return { addColorStop() {} };
  },
  set: () => true,
});
let draw: (() => void) | undefined;
let at = 0;
const page = Object.assign(new EventTarget(), { hidden: false, fonts: { load: async () => {} } });
Object.assign(globalThis, {
  matchMedia: () => ({ matches: false }), getComputedStyle: () => ({ getPropertyValue: () => "" }), devicePixelRatio: 1,
  requestAnimationFrame: (next: () => void) => ((draw = next), 1), ResizeObserver: class { observe() {} },
  document: page, performance: { now: () => at },
});
const { startCoin } = await import("./coin.ts");

/** Time goes on, a frame at a time. */
function pass(ms: number) {
  for (let i = 0; i < ms; i += 10) {
    at += 10;
    const next = draw;
    draw = undefined;
    next?.();
  }
}

test("the coin ends on the side that was picked last, however fast the sides are changed", () => {
  const coin = startCoin({ getContext: () => c, clientWidth: 400, clientHeight: 400 } as never);
  pass(1000);
  assert.equal(side, "HEADS");
  for (const between of [0, 10, 50, 100, 150, 200, 340, 500]) {
    for (const times of [1, 2, 3, 4, 5]) {
      let heads: boolean = side === "HEADS";
      for (let i = 0; i < times; i++) {
        coin.lay((heads = !heads));
        pass(between);
      }
      pass(1000);
      assert.equal(side, heads ? "HEADS" : "TAILS", `${times} times, every ${between} ms`);
    }
  }
});

test("a coin is down at once if the page is left while it falls", async () => {
  const coin = startCoin({ getContext: () => c, clientWidth: 400, clientHeight: 400 } as never);
  let isDown = false;
  coin.toss();
  pass(300);
  void coin.land(false, "won").then(() => { isDown = true; });
  pass(20);
  await null;
  assert.equal(isDown, false);
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  await null;
  assert.equal(isDown, true);
  page.hidden = false;
  pass(1000);
  assert.equal(side, "TAILS");
  // The next one falls instead.
  coin.toss();
  pass(300);
  let isFirst = false;
  void coin.land(false, "lost").then(() => { isFirst = true; });
  void coin.land(true, "won");
  pass(2000);
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  page.hidden = false;
  pass(1000);
  await null;
  assert.deepEqual([side, isFirst], ["HEADS", false]);
});
