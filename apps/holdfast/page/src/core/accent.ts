// The HUD accent: the one colour a player picks for the HUD's lines and glows. Team, health, armour and hurt colours
// never follow it; a pick too dark to read is lifted, and one near a team colour is warned about, never refused.
import { toHex } from "./settings.ts";

type Rgb = [number, number, number];
/** The sides' colours as the HUD draws them (score header, tags, map pins). */
export const TEAM_COLOURS: Record<"blue" | "red", Rgb> = { blue: [94, 166, 236], red: [242, 84, 74] };
/** The least relative luminance an accent is drawn at: below it a line on the dark backings does not read. */
export const MIN_LUMA = 0.18;
/** Picks within this CIE76 distance of a team colour are warned about. */
const CLASH_DE = 28;

const lin = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
export const luma = (c: readonly number[]) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);

const hsv = (c: readonly number[]): [number, number, number] => {
  const [r, g, b] = c.map((v) => v / 255),
    max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    d = max - min;
  const h = d === 0 ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, max === 0 ? 0 : d / max, max];
};
const rgb = (h: number, s: number, v: number): Rgb => {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [f(5), f(3), f(1)];
};

/** The accent as drawn: `c` itself when it reads, else its hue brought up in brightness, then toward white, until it does. */
export function liftAccent(c: readonly number[]): Rgb {
  const pick: Rgb = [c[0], c[1], c[2]];
  if (luma(pick) >= MIN_LUMA) return pick;
  const [h, s, v] = hsv(pick);
  let lo = v,
    hi = 1;
  if (luma(rgb(h, s, 1)) >= MIN_LUMA) {
    for (let i = 0; i < 20; i++) {
      const m = (lo + hi) / 2;
      if (luma(rgb(h, s, m)) >= MIN_LUMA) hi = m;
      else lo = m;
    }
    return rgb(h, s, hi);
  }
  let s0 = 0,
    s1 = s;
  for (let i = 0; i < 20; i++) {
    const m = (s0 + s1) / 2;
    if (luma(rgb(h, m, 1)) >= MIN_LUMA) s0 = m;
    else s1 = m;
  }
  return rgb(h, s0, 1);
}

const lab = (c: readonly number[]) => {
  const [r, g, b] = c.map(lin),
    f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047),
    y = f(0.2126 * r + 0.7152 * g + 0.0722 * b),
    z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
const deltaE = (a: readonly number[], b: readonly number[]) => {
  const p = lab(a),
    q = lab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};

/** The team colour an accent (as drawn) is close enough to be mistaken for, or null. */
export function accentClash(c: readonly number[]): "blue" | "red" | null {
  const d = liftAccent(c),
    b = deltaE(d, TEAM_COLOURS.blue),
    r = deltaE(d, TEAM_COLOURS.red);
  if (Math.min(b, r) >= CLASH_DE) return null;
  return b <= r ? "blue" : "red";
}

export const accentHex = (c: readonly number[]) => toHex(liftAccent(c));
