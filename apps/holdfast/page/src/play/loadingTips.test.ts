import { describe, expect, it } from "vitest";
import { defaults } from "../core/settings.ts";
import { loadingTips, TIP_MS, tipAt } from "./loadingTips.ts";

describe("the loading screen tips", () => {
  it("name the keys as bound now, and leave out a tip whose key is unbound", () => {
    const c = defaults().controls,
      tips = loadingTips(c);
    expect(tips).toContain("Hold Tab for the scoreboard.");
    expect(tips.length).toBeGreaterThan(3);
    expect(loadingTips({ ...c, binds: { ...c.binds, scoreboard: "KeyG" } })).toContain("Hold G for the scoreboard.");
    expect(loadingTips({ ...c, binds: { ...c.binds, scoreboard: "" } }).some((t) => t.includes("scoreboard"))).toBe(
      false,
    );
  });
  it("turn one a period, from where the visit starts, round and round", () => {
    const tips = ["a", "b", "c"];
    expect([0, TIP_MS - 1, TIP_MS, 2 * TIP_MS, 3 * TIP_MS].map((ms) => tipAt(tips, 0, ms))).toEqual([
      "a",
      "a",
      "b",
      "c",
      "a",
    ]);
    expect(tipAt(tips, 7, 0)).toBe("b");
  });
});
