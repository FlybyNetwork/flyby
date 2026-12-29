import assert from "node:assert/strict";
import { test } from "node:test";
import type { Candle } from "./candles.ts";

const nothing: object = new Proxy({}, { get: () => () => ({ width: 9, addColorStop() {} }), set: () => true });
Object.assign(globalThis, {
  matchMedia: () => ({ matches: true }), getComputedStyle: () => ({ getPropertyValue: () => "" }), devicePixelRatio: 1,
  ResizeObserver: class { observe() {} },
  document: { documentElement: {}, fonts: { ready: Promise.resolve() } },
});
const { Chart } = await import("./chart.ts");
const { Depth } = await import("./depth.ts");

test("a candle is read out once for each key, and not again for each price", () => {
  const canvas = Object.assign(new EventTarget(), { clientWidth: 600, clientHeight: 300, getContext: () => nothing });
  const said: number[] = [];
  const chart = new Chart(canvas as unknown as HTMLCanvasElement, (candle, isByKeys) => { if (isByKeys) said.push(candle!.from); });
  const draw = (close: number) => {
    // The page makes the newest candles anew for each price.
    const candles: Candle[] = [0, 60_000, 120_000].map((from) => ({ from, open: 10, high: 20, low: 5, close }));
    chart.wake();
    chart.draw({ candles, every: 60_000, isReading: false, trades: [], offers: [], label: String });
  };
  const key = (name: string) => canvas.dispatchEvent(Object.assign(new Event("keydown"), { key: name }));
  draw(11);
  assert.deepEqual(said, []);
  key("ArrowLeft");
  for (const close of [12, 13, 14]) draw(close);
  assert.deepEqual(said, [120_000]);
  key("ArrowLeft");
  for (const close of [15, 16]) draw(close);
  assert.deepEqual(said, [120_000, 60_000]);
});

test("a place in the depth is read out once for each key, and not again when the book changes", () => {
  const canvas = Object.assign(new EventTarget(), { clientWidth: 600, clientHeight: 300, getContext: () => nothing });
  const said: number[] = [];
  const depth = new Depth(canvas as unknown as HTMLCanvasElement, (reading, isByKeys) => { if (isByKeys) said.push(reading!.lots); });
  const draw = (lots: number) => {
    depth.wake();
    depth.draw({ bids: [{ price: 90, lots }], asks: [{ price: 110, lots }], offers: [], label: String, amount: String });
  };
  const key = (name: string) => canvas.dispatchEvent(Object.assign(new Event("keydown"), { key: name }));
  draw(10);
  for (let presses = 0; presses < 16; presses++) key("ArrowRight");
  for (const lots of [20, 30, 40]) draw(lots);
  assert.deepEqual(said, [20]);
  key("ArrowRight");
  for (const lots of [50, 60]) draw(lots);
  assert.deepEqual(said, [20, 50]);
  key("ArrowRight");
  canvas.dispatchEvent(new Event("blur"));
  draw(70);
  assert.deepEqual(said, [20, 50]);
});
