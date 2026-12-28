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
Object.assign(globalThis, {
  matchMedia: () => ({ matches: false }), getComputedStyle: () => ({ getPropertyValue: () => "" }), devicePixelRatio: 1,
  requestAnimationFrame: (next: () => void) => ((draw = next), 1), ResizeObserver: class { observe() {} },
  document: { fonts: { load: async () => {} } }, performance: { now: () => at },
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
