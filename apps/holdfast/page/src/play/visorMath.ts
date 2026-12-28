// The HUD's pure parts: its projection onto tilted panels (laid out in 1672x941 pixels), the bars, the compass strip and
// the minimap's registration.
import { MAX_HEALTH, PLATE_HP } from "../sim/numbers.ts";
import { FEED_LINES_RANGE, HUD_SCALE_RANGE, MAP_SCALE_RANGE } from "../core/settings.ts";
import { activeWeapons } from "./armouryActive.ts";
import { packedPicture } from "../core/packs.ts";
import { hue } from "./palette.ts";

export const REF_W = 1672,
  REF_H = 941,
  FL = 1347,
  CX = 836,
  CY = 470.5;

/** The stage's zoom for a `w` by `h` window: the whole HUD frame fits, corner blocks anchored to their corners. */
export const hudScale = (w: number, h: number) => Math.min(w / REF_W, h / REF_H);

/** A panel turned `deg` about a vertical axis at HUD x `ax`: u(X) is the panel's own x for a HUD x, y(X, Y)
 *  its y, s(X) the perspective's shrink there (text is set 1/s larger so it lands at its own size). */
export interface Plane {
  ax: number;
  deg: number;
  u(X: number): number;
  s(X: number): number;
  y(X: number, Y: number): number;
  box(X: number, Y: number, W: number, H: number): { l: number; t: number; w: number; h: number };
  pts(list: readonly (readonly [number, number])[]): string;
}
export function plane(ax: number, deg: number, ox = 0, oy = 0): Plane {
  const p = (deg * Math.PI) / 180,
    sn = Math.sin(p),
    cs = Math.cos(p);
  const u = (X: number) => (FL * (ax - X - ox)) / ((X + ox - CX) * sn - FL * cs);
  const s = (X: number) => FL / (FL + u(X) * sn);
  const y = (X: number, Y: number) => CY + (Y + oy - CY) / s(X);
  return {
    ax,
    deg,
    u,
    s,
    y,
    box: (X, Y, W, H) => ({ l: u(X), t: y(X, Y), w: u(X + W) - u(X), h: y(X, Y + H) - y(X, Y) }),
    pts: (list) => list.map(([X, Y]) => `${u(X).toFixed(2)},${y(X, Y).toFixed(2)}`).join(" "),
  };
}

/** Health as the bar's share, 0 to 1. */
export const healthShare = (health: number) => Math.max(0, Math.min(1, health / MAX_HEALTH));
/** Armour as one share a segment, a segment for each of the carrier's `n` slots (a plate of PLATE_HP), each to a twentieth. */
export function armourSegments(armour: number, n: number, each = PLATE_HP): number[] {
  return Array.from(
    { length: n },
    (_, i) => Math.round(Math.max(0, Math.min(1, (armour - i * each) / each)) * 20) / 20,
  );
}
/** The armour row painted as one strip, `w` px wide with `gap` between segments (separate boxes on a tilted panel
 *  each snap to their own pixel row and read as a staircase). */
export function armourStrip(fills: readonly number[], w: number, gap = 2.5): string {
  const n = fills.length,
    aw = (w - gap * (n - 1)) / n,
    stops: string[] = [];
  for (let i = 0; i < n; i++) {
    const f = fills[i],
      a = i * (aw + gap),
      m = a + aw * f,
      e = a + aw,
      empty = f > 0 ? "rgba(10,14,20,.5)" : "rgba(120,130,142,.28)";
    stops.push(
      `${hue("plate")} ${a.toFixed(2)}px`,
      `${hue("plate")} ${m.toFixed(2)}px`,
      `${empty} ${m.toFixed(2)}px`,
      `${empty} ${e.toFixed(2)}px`,
    );
    if (i < n - 1) stops.push(`transparent ${e.toFixed(2)}px`, `transparent ${(e + gap).toFixed(2)}px`);
  }
  return `linear-gradient(90deg,${stops.join(",")})`;
}

/** The compass strip's spacing: degrees off the bearing to px off the centre, closer at the ends. */
const CT = [
  [-90, -352],
  [-75, -318],
  [-60, -266],
  [-45, -211],
  [-30, -149],
  [-15, -80],
  [0, 0],
  [15, 71],
  [30, 137],
  [45, 194],
  [60, 253],
  [75, 309],
  [90, 352],
];
export function compassX(dd: number): number {
  if (dd <= CT[0][0]) return CX + CT[0][1];
  for (let i = 1; i < CT.length; i++)
    if (dd <= CT[i][0]) {
      const [a, x0] = CT[i - 1],
        [b, x1] = CT[i];
      return CX + x0 + ((x1 - x0) * (dd - a)) / (b - a);
    }
  return CX + 352;
}
export const CARDINAL: Record<number, string> = { 0: "N", 90: "E", 180: "S", 270: "W" };
/** Whether the compass names bearing `deg`: every 20 degrees, and east and west between them. */
export const compassNamed = (deg: number) => deg % 20 === 0 || deg in CARDINAL;
/** Degrees from `a` to `b`, in (-180, 180]. */
export const turnTo = (a: number, b: number) => {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  return d === -180 ? 180 : d;
};
/** One mark on the strip, the one at `deg` (a multiple of 5): where it goes (HUD x), how strongly (0 hidden) and
 *  whether its label shows (majors every 15, none near the bearing box). */
export function compassMark(deg: number, bearing: number): { x: number; fade: number; label: boolean } {
  const dd = turnTo(bearing, deg);
  if (Math.abs(dd) > 82) return { x: 0, fade: 0, label: false };
  const fade = Math.max(0, Math.min(1, (80 - Math.abs(dd)) / 22)) ** 1.5;
  return { x: compassX(dd), fade, label: compassNamed(deg) && fade > 0.02 };
}
/** The bearing, degrees clockwise from north (-z), of a view direction's x and z. */
export const bearingOf = (dx: number, dz: number) => ((((Math.atan2(dx, -dz) * 180) / Math.PI) % 360) + 360) % 360;

/** The ground the map box shows across its width, m. */
export const MAP_ACROSS = 120;
/** The map box on its panel: its size, the player arrow's place in it, and the screen px a world metre takes. */
export const MAP_BOX = { W: 0, H: 193, AX: 0, AY: 0, k: 0, y0: 55 };
{
  const P = plane(47, 26.56);
  MAP_BOX.W = P.u(278);
  MAP_BOX.AX = P.u(163.3);
  MAP_BOX.AY = P.y(163.3, 171.7) - MAP_BOX.y0;
  MAP_BOX.k = MAP_BOX.W / MAP_ACROSS;
}
/** The map's canvas matrix (a, b, c, d, e, f) from world metres to map box px for a player at (`x`, `z`) facing
 *  `bearing`: turned about the player, the arrow fixed; it puts a point where mapPin does. */
export function mapMatrix(x: number, z: number, bearing: number): [number, number, number, number, number, number] {
  const th = (-bearing * Math.PI) / 180,
    k = MAP_BOX.k,
    cs = Math.cos(th) * k,
    sn = Math.sin(th) * k;
  return [cs, sn, -sn, cs, MAP_BOX.AX - x * cs + z * sn, MAP_BOX.AY - x * sn - z * cs];
}
/** Where in the map box a world point (`mx`, `mz`) goes for a player at (`x`, `z`) facing `bearing`, held `margin` px
 *  inside the box's edge; `edge` is whether it was held. */
export function mapPin(
  mx: number,
  mz: number,
  x: number,
  z: number,
  bearing: number,
  margin = 6,
): { x: number; y: number; edge: boolean } {
  const th = (-bearing * Math.PI) / 180,
    cs = Math.cos(th),
    sn = Math.sin(th),
    dx = (mx - x) * MAP_BOX.k,
    dz = (mz - z) * MAP_BOX.k;
  const X = MAP_BOX.AX + dx * cs - dz * sn,
    Y = MAP_BOX.AY + dx * sn + dz * cs,
    W = MAP_BOX.W,
    H = MAP_BOX.H;
  const ex = X - W / 2,
    ey = Y - H / 2,
    k = Math.max(Math.abs(ex) / (W / 2 - margin), Math.abs(ey) / (H / 2 - margin));
  return k > 1 ? { x: W / 2 + ex / k, y: H / 2 + ey / k, edge: true } : { x: X, y: Y, edge: false };
}

/** A gun's HUD picture by its id, from the active roster and its pack; '' when it has none
 *  (named instead). */
export const gunPicture = (id: string) => {
  const hud = activeWeapons.find((w) => w.id === id)?.hud;
  return hud ? packedPicture(hud) : "";
};
/** The kill feed's level picture for each shipped gun (/hud/feed/<id>.png); any other gun keeps its slot picture. */
const FEED_PICS: Readonly<Record<string, string>> = { g17: "/hud/feed/g17.png", warden: "/hud/feed/warden.png" };
export const feedPicture = (id: string) => {
  const f = Object.hasOwn(FEED_PICS, id) ? FEED_PICS[id] : undefined;
  return f ? packedPicture(f) : gunPicture(id);
};
/** A kill feed line's widest in HUD px in the narrowest room (feedLineW): past it the names are drawn smaller,
 *  then cut, so the feed clears the score header whatever the text floor makes of an em (visorMath.test.ts). */
export const FEED_LINE_W = 490;
/** The score header's box in HUD px, under the compass. */
const SCORE_HEADER = [653, 51, 1027, 128] as const;
/** A kill feed line's widest in HUD px in a window `w` px wide at HUD zoom `z`: the room right of the score
 *  header, so a wide window keeps long names whole; FEED_LINE_W at least, 620 at most. */
export const feedLineW = (w: number, z: number) =>
  Math.max(FEED_LINE_W, Math.min(620, Math.floor((w / 2 - 4) / z - (REF_W - 1661) - (SCORE_HEADER[2] - CX))));
/** The kill feed's first line's top in HUD px: clear of the compass strip's foot (51 px). */
export const FEED_TOP = 64;
/** The kill feed's gun picture in HUD px: every gun's drawn part this tall, no wider than `w`,
 *  so a longer gun's picture runs wider. */
export const FEED_GUN = { h: 17, w: 88 } as const;
/** A picture `w` by `h` px and its drawn part, [l, t, r, b) px of its own. */
export interface Ink {
  w: number;
  h: number;
  box: readonly [number, number, number, number];
}
/** A picture's drawn part from its RGBA bytes: the box of the pixels past a tenth opaque, the whole picture when none is. */
export function inkBox(rgba: ArrayLike<number>, w: number, h: number): Ink["box"] {
  let l = w,
    t = h,
    r = 0,
    b = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (rgba[4 * (y * w + x) + 3] > 25) {
        l = Math.min(l, x);
        r = Math.max(r, x + 1);
        t = Math.min(t, y);
        b = y + 1;
      }
  return r > l ? [l, t, r, b] : [0, 0, w, h];
}
/** The fewest and most kill feed lines a window lists; visorHud's CSS hides the lines past each. */
export const FEED_FITS = [3, FEED_LINES_RANGE[1]] as const;
/** Kill feed lines a window `h` px tall shows at HUD zoom `z`: as many as keep the feed's foot (lines 33 px tall and 4
 *  apart from FEED_TOP down, as visorHud's CSS) within 30% of the height, within FEED_FITS. */
export const feedFits = (h: number, z: number) =>
  Math.min(FEED_FITS[1], Math.max(FEED_FITS[0], Math.floor(((0.3 * h) / z - FEED_TOP + 4) / 37)));
/** The HUD's zoom floor and the map's own: under them the smallest words and the map's arrow and N stop being
 *  readable. Neither goes past what the largest settings give, which visorMath.test.ts holds clear on every window. */
export const HUD_MIN_Z = 0.8,
  MAP_MIN_Z = 0.85;
/** The share of its frame's size the HUD takes at scale 1. */
export const HUD_BASE = 0.8;
/** The zoom of the HUD blocks and of the map for a `w` by `h` window at HUD scale `k` and map size `map`. */
export function zooms(w: number, h: number, k: number, map: number): [hud: number, map: number] {
  const s = hudScale(w, h) * HUD_BASE,
    most = s * HUD_SCALE_RANGE[1],
    z = Math.min(most, Math.max(HUD_MIN_Z, s * k));
  return [z, Math.min(most * MAP_SCALE_RANGE[1], Math.max(MAP_MIN_Z, z * map))];
}
/** A block's frame offset on screen for zoom `z`: the HUD frame's (`ax`, `ay`) point on the window's. */
export const blockAt = (w: number, h: number, z: number, ax: number, ay: number): [number, number] => [
  (w - REF_W * z) * ax,
  (h - REF_H * z) * ay,
];
