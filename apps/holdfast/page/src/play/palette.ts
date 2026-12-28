import type { Palette } from "../core/settings.ts";

/** Today's HUD colours that carry meaning (a kill, armour, low health, a win), as the game paints them
 *  with the colour-blind palette off. Each is routed through hue() or cssHue(). */
export const TODAY = {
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
} as const;
export type HueKey = keyof typeof TODAY;

type Role = "blue" | "plate" | "kill" | "low";
/** Each colour's part and how much lighter (above 0) or darker than its part's base it is drawn; the alpha is today's. */
const MADE: Record<HueKey, [Role, number]> = {
  kill: ["kill", 0],
  ownLine: ["kill", -0.13],
  dmgPlate: ["plate", 0.4],
  plate: ["plate", 0],
  hpLow: ["low", 0.2],
  hpLowTop: ["low", 0.4],
  hpLowBottom: ["low", -0.1],
  plusLow: ["low", 0.35],
  win: ["blue", 0.45],
  crit: ["low", -0.5],
};
/** Red and green read alike under protanopia and deuteranopia: red becomes amber or orange against blue. Under tritanopia
 *  blue and green read alike: the blue is a teal. */
const BASES: Record<Exclude<Palette, "off">, Record<Role, string>> = {
  protanopia: { blue: "#2f7dff", plate: "#2f7dff", kill: "#ffb000", low: "#ffb000" },
  deuteranopia: { blue: "#3a8bff", plate: "#3a8bff", kill: "#ff8a00", low: "#ff8a00" },
  tritanopia: { blue: "#00b3c4", plate: "#00b3c4", kill: "#ff2b4a", low: "#ff2b4a" },
};

const rgbOf = (c: string): [number, number, number, number] => {
  if (c.startsWith("#"))
    return [0, 1, 2].map((i) => parseInt(c.slice(1 + 2 * i, 3 + 2 * i), 16)).concat(1) as [
      number,
      number,
      number,
      number,
    ];
  const [r, g, b, a] = c
    .slice(c.indexOf("(") + 1, -1)
    .split(",")
    .map(Number);
  return [r, g, b, a ?? 1];
};
const made = (base: string, t: number, alpha: number): string => {
  const [r, g, b] = rgbOf(base).map((v, i) => (i === 3 ? v : Math.round(t >= 0 ? v + (255 - v) * t : v * (1 + t))));
  return alpha < 1
    ? `rgba(${r},${g},${b},${String(alpha).replace(/^0\./, ".")})`
    : `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
};

/** Every routed colour under `p`. */
export function paletteOf(p: Palette): Record<HueKey, string> {
  if (p === "off") return { ...TODAY };
  return Object.fromEntries(
    (Object.keys(TODAY) as HueKey[]).map((k) => [k, made(BASES[p][MADE[k][0]], MADE[k][1], rgbOf(TODAY[k])[3])]),
  ) as Record<HueKey, string>;
}

let shown: Record<HueKey, string> = { ...TODAY },
  inUse: Palette = "off";
/** A routed colour under the palette in use, for what is painted from code. */
export const hue = (k: HueKey): string => shown[k];
/** The palette in use: what is painted once and kept is repainted when it changes. */
export const paletteInUse = (): Palette => inUse;
/** A routed colour for a style sheet: today's unless usePalette has set another on the page. */
export const cssHue = (k: HueKey): string => `var(--cb-${k},${TODAY[k]})`;
/** Puts `p` in use, for code (hue) and for style sheets (cssHue) alike. */
export function usePalette(
  p: Palette,
  root: { style: Pick<CSSStyleDeclaration, "setProperty" | "removeProperty"> } | null = typeof document === "undefined"
    ? null
    : document.documentElement,
): void {
  shown = paletteOf(p);
  inUse = p;
  for (const k of Object.keys(TODAY) as HueKey[])
    if (p === "off") root?.style.removeProperty(`--cb-${k}`);
    else root?.style.setProperty(`--cb-${k}`, shown[k]);
}
