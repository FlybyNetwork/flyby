import { describe, expect, it } from "vitest";
import { CLOSE } from "../net/protocol.ts";
import { IDLE_REMOVED } from "./frontDoor.ts";
import { LINK_LOST, PAGE_FAULT, RETRY_FIRST_MS, RETRY_MOST_MS, retryWait, whyClosed } from "./rejoin.ts";

describe("why the link closed", () => {
  it("every close code has its own words and cure; lost is said only of a connection that was", () => {
    expect(whyClosed(CLOSE.BAD_MESSAGE, false)).toEqual({ said: PAGE_FAULT, cure: "reload" });
    expect(whyClosed(CLOSE.IDLE, false)).toEqual({ said: IDLE_REMOVED, cure: "door" });
    for (const code of [0, 1000, 1001, 1006, 1012]) expect(whyClosed(code, false)).toBe(LINK_LOST);
    expect(whyClosed(1000, true).said, "the page gave up on it").toBe(PAGE_FAULT);
  });
});

describe("the wait between tries", () => {
  it("a hundred pages dropped on one tick do not come back on one", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const at = Array.from({ length: 100 }, () => 0),
      TICK_MS = 1000 / 64;
    for (let tries = 0; tries < 5; tries++) {
      const ticks = new Map<number, number>();
      for (let p = 0; p < at.length; p++) {
        at[p] += retryWait(tries, random());
        const t = Math.floor(at[p] / TICK_MS);
        ticks.set(t, (ticks.get(t) ?? 0) + 1);
      }
      expect(Math.max(...ticks.values()), `try ${tries}`).toBeLessThanOrEqual(6);
    }
  });

  it("grows, never past the most nor to nothing", () => {
    for (let t = 0; t < 2000; t++)
      for (const x of [0, 0.5, 1]) {
        expect(retryWait(t, x)).toBeLessThanOrEqual(RETRY_MOST_MS);
        expect(retryWait(t, x)).toBeGreaterThanOrEqual(RETRY_FIRST_MS / 4);
        expect(retryWait(t + 1, x)).toBeGreaterThanOrEqual(retryWait(t, x));
      }
  });
});
