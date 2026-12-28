import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { keepMiddle } from "./fullMap.ts";

describe("the middle mouse button", () => {
  it("in play, a middle press, release and click do no browser default (autoscroll, paste); other buttons and out of play do", () => {
    const t = new EventTarget();
    let play = true;
    keepMiddle(t, () => play);
    const fire = (type: string, button: number) => {
      const e = Object.assign(new Event(type, { cancelable: true }), { button });
      t.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(["mousedown", "mouseup", "auxclick"].map((k) => fire(k, 1))).toEqual([true, true, true]);
    expect([fire("mousedown", 0), fire("mousedown", 2), fire("auxclick", 2)]).toEqual([false, false, false]);
    play = false;
    expect(fire("mousedown", 1)).toBe(false);
  });
});
