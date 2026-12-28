import assert from "node:assert/strict";
import { test } from "node:test";
import { anything } from "../../pretend.ts";
import { Board } from "./board.ts";

type Event = Partial<PointerEvent & KeyboardEvent>;
function board() {
  const on: Record<string, (e: Event) => void> = {}, pressed: boolean[] = [];
  Object.assign(globalThis, {
    window: globalThis, devicePixelRatio: 1, matchMedia: () => ({ matches: false }), getComputedStyle: () => ({ getPropertyValue: () => "#123456" }), ResizeObserver: class { observe() {} },
  });
  const canvas = { clientWidth: 1000, clientHeight: 600, style: {}, addEventListener: (kind: string, does: (e: Event) => void) => { on[kind] = does; },
    getContext: () => anything({ measureText: () => ({ width: 10 }), createLinearGradient: () => ({ addColorStop() {} }) }) };
  const made = new Board(canvas as unknown as HTMLCanvasElement);
  made.draw({ now: 10_000, prices: [{ at: 9000, price: 48_000 }], bets: [], isOn: true, isLive: true });
  const key = (key: string, more: Event = {}) => {
    const picked = made.keyed({ key, preventDefault() {}, ...more } as KeyboardEvent);
    if (picked?.isBet) pressed.push(picked.up);
  };
  const tap = (from: number, to = from, x = 800) => { 
    on.pointerdown!({ offsetX: x, offsetY: from });
    const up = made.clicked({ offsetX: x, offsetY: to } as MouseEvent);
    if (up !== undefined) pressed.push(up);
  };
  return { pressed, key, tap, on };
}

test("a press above the line is up, below it down, by where the finger went down, and one bet", () => {
  const { pressed, tap } = board();
  tap(20);
  tap(550);
  // The line moved between the finger's way down and up.
  tap(20, 550);
  assert.deepEqual(pressed, [true, false, true]);
  // On the line's own side, on the prices, and let go outside of the fields.
  tap(20, 20, 100);
  tap(20, 20, 980);
  tap(20, 595);
  assert.equal(pressed.length, 3);
});

test("the keys pick a side and bet on it, and a held key is one bet", () => {
  const { pressed, key, on } = board();
  key("Enter");
  assert.deepEqual(pressed, []);
  key("ArrowUp");
  key("Enter");
  for (let i = 0; i < 20; i++) key("Enter", { repeat: true });
  key("ArrowDown");
  key(" ");
  for (let i = 0; i < 20; i++) key(" ", { repeat: true });
  key("Enter", { ctrlKey: true });
  assert.deepEqual(pressed, [true, false]);
  on.blur!({});
  key("Enter");
  assert.equal(pressed.length, 2);
});
