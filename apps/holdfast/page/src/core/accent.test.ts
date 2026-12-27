import { describe, expect, it } from "vitest";
import { MIN_LUMA, TEAM_COLOURS, accentClash, liftAccent, luma } from "./accent.ts";
import { defaults } from "./settings.ts";

const ACCENT_DEFAULT = defaults().hud.accent;

describe("accent lifting", () => {
  it("keeps a pick that reads", () => {
    expect(liftAccent(ACCENT_DEFAULT)).toEqual(ACCENT_DEFAULT);
    expect(liftAccent([255, 255, 255])).toEqual([255, 255, 255]);
  });
  it("lifts a dark pick to the least readable brightness, keeping its hue", () => {
    const c = liftAccent([60, 30, 0]);
    expect(luma(c)).toBeGreaterThanOrEqual(MIN_LUMA);
    expect(luma(c)).toBeLessThan(MIN_LUMA + 0.02);
    expect(c[0]).toBeGreaterThan(c[1]);
    expect(c[2]).toBe(0);
  });
  it("lifts black and pure blue too, blue toward white once at full brightness", () => {
    expect(luma(liftAccent([0, 0, 0]))).toBeGreaterThanOrEqual(MIN_LUMA);
    const b = liftAccent([0, 0, 255]);
    expect(luma(b)).toBeGreaterThanOrEqual(MIN_LUMA);
    expect(b[2]).toBe(255);
  });
});

describe("accent clash", () => {
  it("warns of a pick near either team colour, not the default gold", () => {
    expect(accentClash(TEAM_COLOURS.blue)).toBe("blue");
    expect(accentClash([90, 160, 240])).toBe("blue");
    expect(accentClash([240, 80, 70])).toBe("red");
    expect(accentClash(ACCENT_DEFAULT)).toBe(null);
    expect(accentClash([255, 255, 255])).toBe(null);
    expect(accentClash([80, 220, 120])).toBe(null);
  });
});
