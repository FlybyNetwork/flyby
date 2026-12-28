import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PALETTES } from "../core/settings.ts";
import { cssHue, hue, paletteOf, TODAY, usePalette, type HueKey } from "./palette.ts";

// The colours the HUD and maps paint with the palette off, written out: off must give exactly these.
const BEFORE: Record<HueKey, string> = {
  kill: "#ff5a4d",
  ownLine: "#dd0608",
  dmgPlate: "#7fc4ff",
  plate: "#5d9bd8",
  hpLow: "#ff6c5e",
  hpLowTop: "#ff8d80",
  hpLowBottom: "#e2402f",
  plusLow: "#ff8a7e",
  win: "#8fe0a0",
  crit: "rgba(120,10,6,.34)",
};
const KINDS = PALETTES.filter((p) => p !== "off");

// Machado, Oliveira and Fernandes (2009), full strength, on linear RGB: how each kind of colour blindness sees a colour.
const SEEN = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};
const rgb = (c: string) =>
  c.startsWith("#")
    ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
    : c
        .slice(c.indexOf("(") + 1, -1)
        .split(",")
        .slice(0, 3)
        .map(Number);
const lin = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const gam = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055);
const seen = (c: string, kind: keyof typeof SEEN) => {
  const l = rgb(c).map(lin);
  return SEEN[kind].map((row) => gam(Math.min(1, Math.max(0, row[0] * l[0] + row[1] * l[1] + row[2] * l[2]))));
};
const apart = (a: string, b: string, kind: keyof typeof SEEN) => {
  const x = seen(a, kind),
    y = seen(b, kind);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};

// The pairs a player has to tell apart: the two sides, a kill or armour against the plain white, low health against a
// full bar, the closed area against the warning. Each must end at least as far apart as today, or plainly apart (FLOOR,
// in 0-255 RGB) where today's already was.
const FLOOR = 150;
const PAIRS: [HueKey | string, HueKey | string][] = [
  ["kill", "#ffffff"],
  ["dmgPlate", "#ffffff"],
  ["hpLowBottom", "#e9ecee"],
  ["ownLine", "#10141b"],
];

afterEach(() => usePalette("off", null));

describe("colour-blind palettes", () => {
  it("off is exactly the plain colours", () => {
    expect(paletteOf("off")).toEqual(BEFORE);
    expect(TODAY).toEqual(BEFORE);
    usePalette("off", null);
    for (const k of Object.keys(BEFORE) as HueKey[]) {
      expect(hue(k)).toBe(BEFORE[k]);
      expect(cssHue(k)).toBe(`var(--cb-${k},${BEFORE[k]})`);
    }
  });

  it.each(KINDS)("%s changes every routed colour and keeps each one's alpha", (p) => {
    const made = paletteOf(p);
    for (const k of Object.keys(BEFORE) as HueKey[]) {
      expect(made[k], k).not.toBe(BEFORE[k]);
      expect(made[k].startsWith("rgba"), k).toBe(BEFORE[k].startsWith("rgba"));
    }
  });

  it.each(KINDS)(
    "%s: every pair a player must tell apart is, as that eye sees it, at least as far apart as today or plainly apart",
    (p) => {
      const made = paletteOf(p),
        of = (c: string, set: Record<string, string>) => set[c] ?? c;
      for (const [a, b] of PAIRS)
        expect(apart(of(a, made), of(b, made), p), `${a} vs ${b}`).toBeGreaterThanOrEqual(
          Math.min(FLOOR, apart(of(a, BEFORE), of(b, BEFORE), p)),
        );
    },
  );

  it("the HUD, the scoreboard and the maps paint no kill or health colour but through the palette", () => {
    const watched = (Object.keys(BEFORE) as HueKey[]).map((k) => BEFORE[k].replace(/\s/g, "").toLowerCase());
    for (const f of ["visorHud", "visorMath", "scoreBoard", "fullMap", "screenKit", "mateMarks", "range", "captions"]) {
      const src = readFileSync(new URL(`./${f}.ts`, import.meta.url), "utf8")
        .replace(/\s/g, "")
        .toLowerCase();
      for (const c of watched) expect(src.includes(c), `${c} painted in ${f}.ts`).toBe(false);
    }
  });

  it("the HUD, the scoreboard and the maps paint no new red or blue of their own: a colour that marks a kill or the player goes through the palette", () => {
    // The plain reds and blues in these files when this scan began, not yet judged; one not listed fails until routed
    // through palette.ts or listed here with what it is.
    const KNOWN = new Set([
      "#ff8f84",
      "#d8392b",
      "#a8382c",
      "#eb483c",
      "#ff9d94",
      "#ff9b8a",
      "#ff5a4a",
      "#8fb6e6",
      "#ff9d8f",
      "240,64,40",
      "235,62,40",
      "205,26,14",
      "84,150,220",
      "220,70,58",
      "200,24,12",
      "255,64,40",
      "255,100,87",
      "255,143,132",
    ]);
    const hueOf = ([r, g, b]: number[]) => {
      const mx = Math.max(r, g, b),
        mn = Math.min(r, g, b),
        d = mx - mn,
        l = (mx + mn) / 510,
        s = d === 0 ? 0 : d / 255 / (1 - Math.abs(2 * l - 1));
      const h = d === 0 ? 0 : mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return { h: h * 60, s, l };
    };
    const found: string[] = [];
    for (const f of ["visorHud", "visorMath", "scoreBoard", "fullMap", "screenKit", "mateMarks", "range", "captions"]) {
      const src = readFileSync(new URL(`./${f}.ts`, import.meta.url), "utf8").toLowerCase();
      for (const m of src.matchAll(/#([0-9a-f]{6})\b|#([0-9a-f]{3})\b|rgba?\((\d+),\s*(\d+),\s*(\d+)/g)) {
        const key = m[1] || m[2] ? m[0] : `${m[3]},${m[4]},${m[5]}`;
        const c = m[1]
          ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16))
          : m[2]
            ? [...m[2]].map((x) => parseInt(x + x, 16))
            : [m[3], m[4], m[5]].map(Number);
        const { h, s, l } = hueOf(c),
          redOrBlue = h < 20 || h > 340 || (h > 195 && h < 245);
        if (s > 0.5 && l > 0.15 && l < 0.85 && redOrBlue && !KNOWN.has(key)) found.push(`${m[0]} in ${f}.ts`);
      }
    }
    expect(found).toEqual([]);
  });
});
