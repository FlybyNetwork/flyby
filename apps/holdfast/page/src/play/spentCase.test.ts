import { expect, it } from "vitest";
import { spentCase } from "./spentCase.ts";

it("a spent case has a rim wider than its groove, a neck narrower than its body, and faces outward", () => {
  const g = spentCase("rifle"),
    p = g.getAttribute("position"),
    n = g.getAttribute("normal"),
    wide = (lo: number, hi: number) => {
      let r = 0;
      for (let i = 0; i < p.count; i++)
        if (p.getY(i) >= lo / 1000 && p.getY(i) <= hi / 1000) r = Math.max(r, Math.hypot(p.getX(i), p.getZ(i)) * 1000);
      return r;
    };
  expect(wide(-14, -12.8)).toBeGreaterThan(wide(-12.6, -11.7) + 0.5);
  expect(wide(8, 14)).toBeLessThan(wide(-11.3, 4.1) * 0.75);
  for (let i = 0; i < n.count; i++) expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1, 3);
  for (let i = 0; i < p.count; i++)
    if (p.getY(i) > -0.0113 && p.getY(i) < 0.0041 && Math.hypot(p.getX(i), p.getZ(i)) > 0.004)
      expect(p.getX(i) * n.getX(i) + p.getZ(i) * n.getZ(i)).toBeGreaterThan(0);
  expect(g.getAttribute("color").count).toBe(p.count);
});
