// The HUD: DOM over the canvas, laid out in 1672x941 pixels on flat blocks, one zoomed stage a
// corner so each block keeps to its corner at any aspect. Built once; a frame writes transforms and opacity for the
// compass strip and the minimap, and a text, class or style only when what it shows changes.
import type { Stance } from "../sim/types.ts";
import type { FireMode, WeaponDef } from "../sim/weapons.ts";
import { WEAPONS } from "../sim/weapons.ts";
import { PORT_WEAPONS } from "../core/loadouts.ts";
import type { FeedLine, FeedName } from "../net/fight.ts";
import type { Strip } from "../net/scoreboard.ts";
import { accentHex } from "../core/accent.ts";
import { PLATE_HP } from "../sim/numbers.ts";
import { LOW_HEALTH, ammoTag, isBusy, secondsLeft, sweeper, type Status } from "./statusHud.ts";
import { loadMapPicture, mapRetry, squareFailed } from "./mapPicture.ts";
import {
  CARDINAL,
  compassNamed,
  CX,
  CY,
  FEED_FITS,
  FEED_GUN,
  FEED_LINE_W,
  FEED_TOP,
  feedFits,
  feedLineW,
  inkBox,
  type Ink,
  MAP_BOX,
  REF_H,
  REF_W,
  armourSegments,
  armourStrip,
  blockAt,
  compassMark,
  feedPicture,
  healthShare,
  hudScale,
  mapMatrix,
  mapPin,
  zooms,
  plane,
  type Plane,
} from "./visorMath.ts";
import { cssHue, paletteInUse } from "./palette.ts";

/** What one frame shows: the player's status and the rest the caller fills in place before draw(). */
interface Visor extends Status {
  stance: Stance;
  gun: string;
  mode: FireMode | "single";
  /** The camera's bearing, degrees clockwise from north, and the player's world x and z. */
  bearing: number;
  x: number;
  z: number;
  net: string;
  accent: readonly number[];
  /** Whose status this is: '' the player's own; else the death cam's killer, whose armour and rounds are not known. */
  whose: string;
  /** The HUD scale setting (HUD_SCALE_RANGE), the map's own size over it (MAP_SCALE_RANGE) and whether its distance bar shows. */
  hudScale: number;
  mapScale: number;
  /** The view's width across, degrees: the map's view cone (none at 0). */
  fov: number;
}

const f2 = (n: number) => n.toFixed(2);
const INK = "#f7f8f8";
/** What lies under the words over the world: they read on a bright sky too. */
const TINT = "rgb(8 9 10 / .58)";
/** The open sea round the picture's squares: its deep water's grey. */
const SEA_FILL = "#101010";

/** The player's arrow on the maps. */
const ME_ARROW = "M0 -12L8.5 9.5L0 3L-8.5 9.5Z";
/** The map picture's squares (/hud/map/tiles.json). */
export interface MapPicture {
  x0: number;
  z0: number;
  m: number;
  k: number;
  pad: number;
  ext: string;
  tiles: [number, number, number][];
}
/** Square `i`, `j`'s box in picture px: each file holds `pad` metres of its neighbours' picture round it, so squares
 *  overlap and no gap between two shows the backing. */
const squareBox = (p: MapPicture, i: number, j: number) => {
  const T = p.m * p.k,
    q = p.pad * p.k;
  return { l: i * T - q, t: j * T - q, w: T + 2 * q };
};
// The layers from the back: the picture; the full-screen tints and the hurt arcs (.hf-tint, 2), which stain the world and
// nothing drawn over it; the HUD's blocks (.hf-v, 4); the breath bar (5); the match note and the death screen (6).
const CSS = `
.hf-v{position:fixed;inset:0;z-index:4;pointer-events:none;overflow:hidden;--acc:#dcab55;font:500 16px/1 var(--sans);color:${INK};-webkit-font-smoothing:antialiased}
.hf-v .st,.hf-tint .st{position:absolute;left:0;top:0;width:0;height:0}
.hf-v .z,.hf-tint .z{position:absolute;left:0;top:0;width:${REF_W}px;height:${REF_H}px;perspective:1347px;perspective-origin:${CX}px ${CY}px}
.hf-v .pl,.hf-tint .pl{position:absolute;top:0;width:0;height:${REF_H}px;transform-origin:0 0}
.hf-v .a,.hf-tint .a{position:absolute;white-space:nowrap;line-height:1}
.hf-v svg,.hf-tint svg{overflow:visible;display:block}
.hf-v .sh{text-shadow:0 0 2px rgb(0 0 0 / .6)}
.hf-v .n{font-family:var(--mono)}
.hf-v .soft{color:#b4b8c0}
.hf-v .tk{position:absolute;left:0;width:1px;background:rgba(236,240,243,.07);opacity:0}
.hf-v .tk.mj{background:rgba(236,240,243,.44)}
.hf-v .cl{position:absolute;left:0;top:${f2(25.5 - 0.2 * 15.3)}px;opacity:0;font-size:max(14.6px,calc(12px / var(--hf-s,1)));font-family:var(--mono);font-weight:400}
.hf-v .cl.cd{font-size:max(15px,calc(12px / var(--hf-s,1)))}
.hf-v .low .hpn{color:${cssHue("hpLow")}}
.hf-v .hpf{position:absolute;left:0;top:0;bottom:0;width:100%;transform-origin:0 0;background:#fff}
.hf-v .hpt{position:absolute;left:0;top:0;bottom:0;width:100%;transform-origin:0 0;background:rgba(255,190,140,.5);transition:transform .45s ease-in .3s}
.hf-v .low .hpf{background:${cssHue("hpLowTop")}}
.hf-v .magf{position:absolute;inset:0;transform-origin:0 0;background:#fff}
.hf-v .mag.red{color:${cssHue("hpLow")}}
.hf-v .spare::before{content:'/';font-weight:400}
.hf-v .spare.dry{color:#ff8f84}
.hf-v .flash{opacity:0;background:radial-gradient(ellipse 50% 50% at 50% 50%,rgba(240,64,40,.8),rgba(240,64,40,.3) 55%,rgba(235,62,40,0))}
.hf-tint{position:fixed;inset:0;z-index:2;pointer-events:none;overflow:hidden}
.hf-tint .edge{position:absolute;inset:0;opacity:0;background:radial-gradient(ellipse 72% 72% at 50% 50%,transparent 58%,rgba(205,26,14,.5))}
.hf-v .rs,.hf-v .busy .mb,.hf-v .tagged .md{display:none}
.hf-v .busy .rs{display:block}
.hf-v .feed{position:absolute;right:${REF_W - 1661}px;top:${FEED_TOP}px;display:flex;flex-direction:column;align-items:flex-end;gap:4px}
.hf-v .feed>div{position:relative;display:flex;align-items:center;gap:8px;height:33px;padding:0 10px;box-sizing:border-box;background:${TINT};font-weight:500;font-size:max(15px,calc(14px / var(--hf-s,1)));max-width:var(--feed-w,${FEED_LINE_W}px)}
/* one's own kill and one's own death each have a line at the edge */
.hf-v .feed>div.killer,.hf-v .feed>div.victim{background:rgb(8 9 10 / .85);box-shadow:inset -2px 0 0 ${cssHue("ownLine")}}
.hf-v .feed>div.victim{box-shadow:inset -2px 0 0 ${cssHue("hpLow")}}
${Array.from({ length: FEED_FITS[1] - FEED_FITS[0] + 1 }, (_, i) => FEED_FITS[0] + i)
  .map((n) => `.hf-v .feed[data-n="${n}"]>div:nth-last-child(n+${n + 1} of :not(.out))`)
  .join(",")}{display:none}
/* a line too long for its room has its names drawn smaller (fitFeed's --fit), not under 11 px on screen; past that floor
   (.cut) they keep the line's own size and the longest is cut first (fitFeed's caps) */
.hf-v .feed bdi{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:pre;font-size:max(calc(11px / var(--hf-s,1)),calc(var(--fit,1) * 1em))}
.hf-v .feed .made{opacity:.75}
.hf-v .feed .you{color:var(--acc)}
.hf-v .feed .pic{flex:none;position:relative;width:0;height:${FEED_GUN.h}px;max-width:${FEED_GUN.w}px;overflow:hidden}.hf-v .feed .pic>img{position:absolute;left:0;top:0;filter:brightness(0) invert(1)}
.hf-v .feed i.hs{flex:none;height:max(14px,calc(12px / var(--hf-s,1)));background:#fff;mask:var(--ic) center/contain no-repeat}
/* head shot: a skull with a hit spark */
.hf-v .feed i.hs{aspect-ratio:21/16;--ic:url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 21 16'><path fill-rule='evenodd' d='M8 1C4.1 1 1.5 3.6 1.5 7c0 2 .9 3.4 2.5 4.3V15h2v-2h1v2h2v-2h1v2h2v-3.7c1.6-.9 2.5-2.3 2.5-4.3C14.5 3.6 11.9 1 8 1zM3.6 7a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0-3.8 0zM8.6 7a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0-3.8 0zM8 9.2l-1 1.6h2z'/><path d='M18 0l.7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7z'/></svg>")}
.hf-tint .crit{position:absolute;inset:0;display:none;background:radial-gradient(ellipse 75% 75% at 50% 50%,transparent 60%,${cssHue("crit")})}
.hf-v .score{display:none}
.hf-v .score.up{display:block}
.hf-v .score .lead{display:none;position:absolute;left:0;right:0;bottom:0;height:2px;background:var(--acc)}
.hf-v .score .ahead .lead{display:block}
.hf-v .score .c0{color:var(--acc)}
.hf-v [data-r=goal]::first-letter{text-transform:uppercase}
.hf-v [data-r=goal]:empty{display:none}
.hf-v .behind.sh{opacity:.72}
.hf-v .tag{display:none}
`;

// One panel's markup, each piece placed in the HUD's px and pushed as HTML.
class Panel {
  kids: string[] = [];
  constructor(readonly P: Plane) {}
  add(html: string) {
    this.kids.push(html);
    return this;
  }
  el(X: number, Y: number, W: number, H: number, inner: string, style = "", cls = "a", r = "") {
    const b = this.P.box(X, Y, W, H);
    return this.add(
      `<div class="${cls}"${r ? ` data-r="${r}"` : ""} style="left:${f2(b.l)}px;top:${f2(b.t)}px;width:${f2(b.w)}px;height:${f2(b.h)}px;${style}">${inner}</div>`,
    );
  }
  tx(X: number, capTop: number, capH: number, text: string, style = "", cls = "a sh", r = "") {
    const fs = capH / 0.7,
      k = 1 / this.P.s(X);
    return this.add(
      `<div class="${cls}"${r ? ` data-r="${r}"` : ""} style="left:${f2(this.P.u(X))}px;top:${f2(this.P.y(X, capTop - 0.2 * fs))}px;font-size:max(${f2(fs * k)}px,calc(12px / var(--hf-s,1)));${style}">${text}</div>`,
    );
  }
  svg(inner: string) {
    return this.add(`<svg class="a" style="left:0;top:0" width="1" height="1">${inner}</svg>`);
  }
  html() {
    return this.P.deg
      ? `<div class="pl" style="left:${this.P.ax}px;transform:rotateY(${this.P.deg}deg)">${this.kids.join("")}</div>`
      : `<div class="pl" style="left:${this.P.ax}px">${this.kids.join("")}</div>`;
  }
}

const EDGE = 40,
  /** The blocks at the foot: as wide as the map, and as high as the two rows and the bar in them. */
  WIDE = 231,
  FOOT = 836,
  TALL = 66;
const MAP = plane(EDGE, 0),
  LP = plane(EDGE, 0),
  RP = plane(REF_W - EDGE - WIDE, 0),
  FLAT = plane(0, 0);
/** How the player stands, as a mark of a few lines. */
const FIG: Record<"stand" | "crouch", string> = {
  stand: "M-2 -15.5a2 2 0 1 0 4 0a2 2 0 1 0-4 0M0 -13V0M0 0L-4 11M0 0L4 11M-5 -9H5",
  crouch: "M-3.5 -7.5a2 2 0 1 0 4 0a2 2 0 1 0-4 0M-1 -5L1 3M1 3L-5 5L-3 11M1 3L6 6L5 11M-6 -2H4",
};

function topLeft(): string {
  const net = new Panel(FLAT),
    m = new Panel(MAP);
  // Under the minimap: the full line wraps there instead of running across the compass.
  net.tx(
    EDGE,
    245,
    7.4,
    "",
    `font-size:max(10.6px,calc(12px / var(--hf-s,1)));box-sizing:border-box;min-width:${WIDE}px;white-space:pre;line-height:1.6;color:#b4b8c0;padding:9px 12px;background:${TINT}`,
    "a n",
    "net",
  );
  const { W, H, AX, AY, y0 } = MAP_BOX;
  m.add(`<div class="a" style="left:0;top:${y0}px;width:${f2(W)}px;height:${H}px;overflow:hidden;background:${SEA_FILL}">
    <div data-r="plan" style="position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform"></div>
    <svg width="${f2(W)}" height="${H}" style="position:absolute;left:0;top:0">
      <g><path data-r="cone" transform="translate(${f2(AX)} ${f2(AY)})" fill="rgba(247,248,248,.1)" stroke="rgba(247,248,248,.5)" stroke-width="1" stroke-linejoin="round"/></g>
    </svg>
    <svg width="${f2(W)}" height="${H}" style="position:absolute;left:0;top:0"><g transform="translate(${f2(AX)} ${f2(AY)})"><path d="${ME_ARROW}" style="fill:var(--acc)" stroke="#08090a" stroke-width="2" stroke-linejoin="round"/></g></svg>
    <div data-r="north" class="a" style="left:0;top:0;width:1.3em;height:1.3em;line-height:1.3em;text-align:center;background:#08090a;font-size:max(${f2(13.7)}px,calc(12px / var(--hf-s,1)));font-weight:500;margin:-.65em 0 0 -.65em">N</div></div>`);
  m.add(
    `<div class="a" style="left:0;top:${y0}px;width:${f2(W)}px;height:${H}px;box-shadow:inset 0 0 0 1px rgb(247 248 248 / .28)"></div>`,
  );
  return net.html() + m.html();
}

function topCentre(): string {
  const p = new Panel(FLAT);
  p.el(420, 0, 832, 51, "", "background:linear-gradient(90deg,rgb(8 9 10 / 0),rgb(8 9 10 / .5) 14%,rgb(8 9 10 / .5) 86%,rgb(8 9 10 / 0))");
  let marks = "";
  for (let d = 0; d < 360; d += 10) {
    const major = compassNamed(d);
    marks += `<i class="tk${major ? " mj" : ""}" data-r="t${d}" style="top:${major ? 45 : 46.5}px;height:${major ? 5 : 3.5}px"></i>`;
    if (major) marks += `<div class="cl sh${CARDINAL[d] ? " cd" : ""}" data-r="l${d}">${CARDINAL[d] ?? d}</div>`;
  }
  p.add(marks);
  // The heading is read off the strip under this arrow.
  p.svg(
    `<path d="M836 6V15M836 42V51" stroke="#fff" stroke-width="1.5"/>`,
  );
  // The score header: the player and the leader, the clock between them, how the match is won under it.
  const s = new Panel(FLAT);
  const cell = (x: number, w: number, inner = "", r = "") => s.el(x, 62, w, 40, inner, `background:${TINT}`, "a", r);
  cell(653, 124, '<div class="lead"></div>', "m0");
  cell(778, 128);
  cell(907, 120, '<div class="lead"></div>', "m1");
  s.tx(669, 77, 11, "", "font-weight:400", "a sh c0", "sl0");
  s.tx(736, 75, 15.5, "", "", "a sh n c0", "sn0");
  s.tx(923, 77, 11, "", "font-weight:400", "a sh", "sl1");
  s.tx(986, 75, 15.5, "", "", "a sh n", "sn1");
  s.add(
    `<div class="a sh n" data-r="clock" style="left:842px;top:${f2(72.5 - 0.2 * 26)}px;transform:translateX(-50%);font-size:26px;letter-spacing:-.03em"></div>`,
  );
  s.add(
    `<div class="a sh" data-r="goal" style="left:840px;top:103px;transform:translateX(-50%);padding:6px 10px;background:${TINT};font-size:max(14px,calc(12px / var(--hf-s,1)));font-weight:400"></div>`,
  );
  return p.html() + `<div class="score" data-r="score">${s.html()}</div>`;
}

/** A block at the foot of the screen. */
const block = (P: Plane) => new Panel(P).el(P.ax, FOOT, WIDE, TALL, "", `background:${TINT}`);

function bottomLeft(): string {
  const p = block(LP);
  p.el(EDGE, FOOT, WIDE, TALL, "", "", "a flash", "flash");
  p.tx(EDGE + 14, 850, 28, "", "letter-spacing:-.04em", "a sh n hpn", "hp");
  for (const [stance, path] of Object.entries(FIG))
    p.el(
      EDGE + WIDE - 26,
      864,
      0,
      0,
      `<svg width="1" height="1"><path d="${path}" fill="none" stroke="#b4b8c0" stroke-width="1.75"/></svg>`,
      stance === "stand" ? "" : "display:none",
      "a",
      `f-${stance}`,
    );
  p.el(
    EDGE,
    891,
    WIDE,
    4,
    '<i class="hpt" data-r="trail"></i><i class="hpf" data-r="fill"></i>',
    "overflow:hidden;background:rgb(247 248 248 / .18)",
  );
  p.el(EDGE, 898, WIDE, 4, "", "", "a", "arm");
  return p.html();
}

function bottomRight(): string {
  const p = block(RP),
    x = RP.ax;
  p.tx(x + 14, 850, 10.5, "", "font-weight:500", "a sh", "name");
  p.tx(x + 14, 871, 9.5, "", "font-weight:400", "a sh soft md mb", "mode");
  p.tx(x + 14, 871, 9.5, "", "", "a sh tag", "tag");
  p.tx(x + 104, 871, 9.5, "", "font-weight:400", "a sh n rs", "rsec");
  p.el(
    x,
    846,
    WIDE - 14,
    38,
    '<span class="n mag" data-r="mag" style="font-size:40px;letter-spacing:-.04em"></span><span class="n spare soft" data-r="spare" style="font-size:18px;margin-left:6px"></span>',
    "display:flex;align-items:baseline;justify-content:flex-end",
    "a sh",
    "count",
  );
  p.el(
    x,
    898,
    WIDE,
    4,
    '<i data-r="load" class="mb magf"></i><i data-r="rfill" class="rs magf" style="background:var(--acc);transform:scaleX(0)"></i>',
    "overflow:hidden;background:rgb(247 248 248 / .18)",
  );
  return p.html();
}

function centre(): string {
  const r0 = 153,
    r1 = 174,
    span = (62 * Math.PI) / 180,
    a = -Math.PI / 2;
  const q = (ang: number, r: number) => `${(r * Math.cos(ang)).toFixed(1)} ${(r * Math.sin(ang)).toFixed(1)}`;
  let o = "";
  for (let i = 0; i < 3; i++)
    o += `<div class="a" data-r="h${i}" style="left:${CX}px;top:${CY}px;width:0;height:0;opacity:0">
    <div style="position:absolute;left:-1100px;top:-1100px;width:2200px;height:2200px;background:radial-gradient(ellipse 42% 28% at 50% 29%,rgba(200,24,12,.24),rgba(200,24,12,0) 60%)"></div>
    <svg class="a" style="left:0;top:0" width="1" height="1"><path d="M${q(a - span / 2, r0)} A${r0} ${r0} 0 0 1 ${q(a + span / 2, r0)} L${q(a + span * 0.36, r1)} A${r1} ${r1} 0 0 0 ${q(a - span * 0.36, r1)}Z" fill="rgba(255,64,40,.55)"/>
    <path d="M${q(a - span * 0.42, r0)} A${r0} ${r0} 0 0 1 ${q(a + span * 0.42, r0)}" fill="none" stroke="#ffd2c8" stroke-width="2"/></svg></div>`;
  return `<div class="pl" style="left:0">${o}</div>`;
}

const UNTOLD = -2;
const FLASH: Keyframe[] = [{ opacity: 1 }, { opacity: 0 }],
  FLASH_MS = { duration: 600, easing: "ease-out" };

const TAGS: Record<string, [string, string]> = {
  Reloading: ["Reloading", INK],
  Switching: ["Switching", INK],
  Drawing: ["Drawing", INK],
  Reload: ["Reload", "var(--acc)"],
  Low: ["Low ammo", "#ff8f84"],
  Last: ["Last magazine", "#ff8f84"],
  "No ammo": ["No ammo", "#ff8f84"],
};

/** The HUD in the death cam's killer view, written over `v`: the killer's gun, stance, reload and magazine (`ammo`, NaN when
 *  not known) as the replay draws them; `w` null for no gun in hand. Their health, armour and spare rounds are not told:
 *  shown as none and unknown. */
export function killerStatus(
  v: Visor,
  whose: string,
  k: { stance: Stance; reload: number },
  w: WeaponDef | null,
  reloadTime: number,
  ammo = NaN,
) {
  v.whose = whose;
  v.up = true;
  v.health = NaN;
  v.armor = 0;
  v.carrier = 0;
  v.stance = k.stance;
  v.name = w?.name ?? "";
  v.gun = w?.id ?? "";
  v.mode = w?.mode ?? "semi";
  v.mag = w?.mag ?? 0;
  v.ammo = w ? ammo : NaN;
  v.spare = NaN;
  v.reloading = k.reload < 0 ? 0 : (1 - k.reload) * reloadTime;
}

const SHORT_NAME = 8;
/** The HUD. Fill `view` and call draw() once a frame; the fight screen online feeds strip(), feedLine() and hurt(). */
export function visorHud() {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const root = document.createElement("div");
  root.className = "hf-v";
  root.id = "hf-ammo";
  // A HUD picture that does not load is a page error, not a blank slot (image errors do not bubble: caught on the way down).
  const lost = (e: Event) => {
    const t = e.target as HTMLImageElement | null;
    // A map square's failure is told by its retries (squareFailed).
    if (t?.tagName === "IMG" && !t.dataset.square) throw new Error(`HUD picture did not load: ${t.src}`);
  };
  root.addEventListener("error", lost, true);
  const stage = (html: string, id: string, into = root) => {
    const s = document.createElement("div");
    s.className = "st";
    s.id = id;
    s.innerHTML = `<div class="z">${html}</div>`;
    into.append(s);
    return s;
  };
  const tl = stage(topLeft(), "hf-v-map"),
    tc = stage(topCentre(), "hf-v-top");
  const tr = stage(
      `<div class="pl" style="left:0;width:${REF_W}px"><div class="feed" data-r="feed"></div></div>`,
      "hf-v-feed",
    ),
    bl = stage(bottomLeft(), "hf-v-hp");
  const br = stage(bottomRight(), "hf-v-gun");
  const tint = document.createElement("div"),
    crit = document.createElement("div"),
    edge = document.createElement("div");
  tint.className = "hf-tint";
  crit.className = "crit";
  edge.className = "edge";
  tint.append(crit, edge);
  const mid = stage(centre(), "hf-v-mid", tint);
  document.body.append(tint, root);
  const R: Record<string, HTMLElement> = {};
  for (const host of [root, tint]) for (const e of host.querySelectorAll<HTMLElement>("[data-r]")) R[e.dataset.r!] = e;
  // Each stage's anchor, as shares of the window, and whether the HUD scale applies (the hurt arcs keep to the crosshair).
  const stages: [HTMLElement, number, number, boolean][] = [
    [tl, 0, 0, true],
    [tc, 0.5, 0, true],
    [tr, 1, 0, true],
    [bl, 0, 1, true],
    [br, 1, 1, true],
    [mid, 0.5, 0.5, false],
  ];

  const view: Visor = {
    up: false,
    name: "",
    mag: 0,
    ammo: 0,
    spare: 0,
    reloading: 0,
    health: 0,
    armor: 0,
    carrier: 1,
    stance: "stand",
    gun: "",
    mode: "semi",
    bearing: 0,
    x: 0,
    z: 0,
    net: "",
    accent: [220, 171, 85],
    whose: "",
    hudScale: 1,
    mapScale: 1,
    fov: 0,
  };
  const sweep = sweeper();
  let W = -1,
    H = -1,
    cone = -1,
    want = NaN,
    mapK = NaN,
    acc0 = -1,
    acc1 = -1,
    acc2 = -1,
    mapX = NaN,
    mapZ = NaN,
    mapB = NaN,
    secQ = -1,
    armQ = -1,
    up: boolean | null = null,
    hpShown = -1,
    low: boolean | null = null,
    stance = "stand",
    name = "",
    tag = "",
    mag = -1,
    spare = -2,
    red: boolean | null = null,
    dry: boolean | null = null;
  // Feed lines are fitted by their width: again once the font has loaded.
  const fontsIn = () => {
    for (const d of R.feed.children) fitFeed(d as HTMLElement);
  };
  void document.fonts?.ready.then(fontsIn);
  document.fonts?.addEventListener?.("loadingdone", fontsIn);
  let whose = false,
    shownCount = true,
    busy: boolean | null = null,
    fillQ = -1,
    mode = "",
    bear = -1,
    north = "",
    net: string | null = null,
    critUp = false;
  const labelOp = new Float64Array(360).fill(-1);
  let painted = paletteInUse();
  const setText = (e: HTMLElement, t: string) => {
    if (e.textContent !== t) e.textContent = t;
  };

  const place = () => {
    W = innerWidth;
    H = innerHeight;
    const s = hudScale(W, H),
      [k, km] = zooms(W, H, want, mapK);
    for (const [e, ax, ay, scaled] of stages) {
      const z = scaled ? (e === tl ? km : k) : s,
        [x, y] = blockAt(W, H, z, ax, ay);
      e.style.transform = `translate(${f2(x)}px,${f2(y)}px)`;
      (e.firstChild as HTMLElement).style.zoom = String(z);
    }
    // Other screens place their parts by the HUD blocks' size: the scaled one.
    document.documentElement.style.setProperty("--hf-s", k.toFixed(4));
    R.feed.dataset.n = String(feedFits(H, k));
    R.feed.style.setProperty("--feed-w", `${feedLineW(W, k)}px`);
    for (const d of R.feed.children) fitFeed(d as HTMLElement);
    // The map's block is zoomed by its own size: its text floors are against that zoom, or a map smaller than the HUD
    // takes its words under the floor.
    tl.style.setProperty("--hf-s", km.toFixed(4));
    mapB = NaN;
  };
  // The map: the island's picture from above in squares, the nine about the player loaded, in
  // one element the browser turns and moves by its transform, so no frame draws the picture again.
  // A new square loads hidden and shows once decoded; the old ones go when no wanted square is still loading. The picture
  // always follows the player: after a jump the backing shows until the new squares decode.
  const plan = R.plan as HTMLElement,
    shown = new Map<string, HTMLImageElement>(),
    loading = new Map<string, HTMLImageElement>();
  let wanted = new Set<string>();
  const settle = () => {
    for (const key of wanted) if (loading.has(key)) return;
    for (const [key, img] of shown)
      if (!wanted.has(key)) {
        img.remove();
        shown.delete(key);
      }
    if ([...wanted].every((k) => shown.has(k))) squares.clear();
  };
  let pic: MapPicture | null = null,
    has = new Set<string>(),
    at = "";
  const squares = mapRetry();
  loadMapPicture((j) => {
    pic = j;
    has = new Set(j.tiles.map(([i, k]) => `${i}-${k}`));
    mapB = NaN;
  });
  const drawPlan = (x: number, z: number, b: number) => {
    if (!pic) return;
    const { x0, z0, m, k } = pic,
      i = Math.floor((x - x0) / m),
      j = Math.floor((z - z0) / m),
      here = `${i}-${j}`;
    if (here !== at) {
      at = here;
      wanted = new Set<string>();
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          const key = `${i + di}-${j + dj}`;
          if (has.has(key)) wanted.add(key);
        }
      for (const [key, img] of loading)
        if (!wanted.has(key)) {
          img.remove();
          loading.delete(key);
        }
      for (const key of wanted) {
        if (shown.has(key) || loading.has(key)) continue;
        const [ti, tj] = key.split("-").map(Number),
          img = document.createElement("img");
        img.dataset.square = key;
        img.src = `/hud/map/${key}.${pic.ext}`;
        img.alt = "";
        img.decoding = "async";
        const q = squareBox(pic, ti, tj);
        img.style.cssText = `position:absolute;left:${q.l}px;top:${q.t}px;width:${q.w}px;height:${q.w}px`;
        img.style.visibility = "hidden";
        plan.append(img);
        loading.set(key, img);
        img.decode().then(
          () => {
            if (loading.get(key) !== img) return;
            loading.delete(key);
            shown.set(key, img);
            img.style.visibility = "";
            settle();
            mapB = NaN;
          },
          () => {
            if (loading.get(key) !== img) return;
            loading.delete(key);
            img.remove();
            settle();
            squareFailed(squares, img, () => {
              at = "";
              mapB = NaN;
            });
          },
        );
      }
      settle();
    }
    // Picture px to map box px: mapMatrix after the picture's registration.
    const [a, c, e, f, g, h] = mapMatrix(x, z, b);
    plan.style.transform = `matrix(${a / k},${c / k},${e / k},${f / k},${f2(a * x0 + e * z0 + g)},${f2(c * x0 + f * z0 + h)})`;
  };
  const draw = () => {
    const v = view;
    // What code paints once and keeps (the armour strip) is repainted under a new palette.
    if (paletteInUse() !== painted) {
      painted = paletteInUse();
      armQ = -1;
    }
    if (innerWidth !== W || innerHeight !== H || !Object.is(v.hudScale, want) || !Object.is(v.mapScale, mapK)) {
      want = v.hudScale;
      mapK = v.mapScale;
      place();
    }
    const a = v.accent;
    if (a[0] !== acc0 || a[1] !== acc1 || a[2] !== acc2) {
      acc0 = a[0];
      acc1 = a[1];
      acc2 = a[2];
      root.style.setProperty("--acc", accentHex(a));
    }
    if (v.net !== net) {
      net = v.net;
      setText(R.net, net);
      R.net.style.display = net ? "" : "none";
    }
    // The compass: each mark placed and faded by its angle off the bearing, written only when the bearing moves.
    const b = Math.round(v.bearing * 10) / 10;
    if (b !== bear) {
      bear = b;
      for (let d = 0; d < 360; d += 10) {
        const m = compassMark(d, b),
          t = R[`t${d}`],
          l = R[`l${d}`];
        if (m.fade > 0 || t.style.opacity !== "0") {
          t.style.opacity = m.fade.toFixed(3);
          if (m.fade > 0) t.style.transform = `translateX(${f2(m.x)}px)`;
        }
        if (l) {
          const op = m.label ? Math.round(m.fade * 1000) / 1000 : 0;
          if (op !== labelOp[d]) l.style.opacity = String((labelOp[d] = op));
          if (m.label) l.style.transform = `translateX(${f2(m.x)}px) translateX(-50%)`;
        }
      }
    }
    // The minimap: the picture turned about the player, north on the rim.
    const mx = Math.round(v.x * 20),
      mz = Math.round(v.z * 20);
    const fov = Math.round(v.fov);
    if (fov !== cone) {
      cone = fov;
      const half = (fov * Math.PI) / 360,
        r = MAP_BOX.AY * 0.7,
        sx = f2(Math.sin(half) * r),
        sy = f2(-Math.cos(half) * r);
      R.cone.setAttribute("d", fov > 0 ? `M0 0L-${sx} ${sy}A${f2(r)} ${f2(r)} 0 0 1 ${sx} ${sy}Z` : "");
    }
    if (mx !== mapX || mz !== mapZ || b !== mapB) {
      mapX = mx;
      mapZ = mz;
      mapB = b;
      drawPlan(v.x, v.z, b);
      const n = mapPin(v.x, v.z - 1e4, v.x, v.z, b, 12),
        nk = `translate(${f2(n.x)}px,${f2(n.y)}px)`;
      // The mark is a dark disc centred on its place, so it reads over the map's white lines.
      if (nk !== north) {
        north = nk;
        R.north.style.transform = nk;
      }
    }
    if (v.up !== up) {
      up = v.up;
      root.style.zIndex = up ? "" : "7";
      bl.style.display = br.style.display = up ? "" : "none";
      if (!up) hpShown = armQ = -1;
    }
    if (!up) {
      sweep(v, "");
      if (critUp) {
        critUp = false;
        crit.style.display = "none";
      }
      return;
    }

    // A watched player's health not told yet (NaN): an empty number and bar.
    const health = Number.isNaN(v.health) ? UNTOLD : Math.max(0, Math.ceil(v.health)),
      armour = Math.round((v.armor * 20) / PLATE_HP),
      aq = armour + 1000 * v.carrier;
    // A drop in health or armour on the same carrier flashes the block; a life's first frame, a rise and
    // a carrier change do not.
    const hit = armQ >= 0 && Math.floor(armQ / 1000) === v.carrier && armour < armQ % 1000;
    if ((hpShown >= 0 && health >= 0 && health < hpShown) || hit) R.flash.animate(FLASH, FLASH_MS);
    if (health !== hpShown) {
      R.hp.textContent = health < 0 ? "" : String(health);
      const k = `scaleX(${healthShare(health)})`;
      R.fill.style.transform = k;
      // A life's first frame is not a hit: the trail starts where the bar does.
      if (hpShown < 0 || health > hpShown) {
        R.trail.style.transition = "none";
        R.trail.style.transform = k;
        void R.trail.offsetWidth;
        R.trail.style.transition = "";
      } else R.trail.style.transform = k;
      hpShown = health;
      const l = health >= 0 && health <= LOW_HEALTH;
      if (l !== low) {
        low = l;
        bl.classList.toggle("low", l);
      }
    }
    // The killer's armour and spare rounds are not sent: neither is shown, rather than a dash standing in for a number;
    // its magazine is when known.
    if (!!v.whose !== whose) {
      whose = !!v.whose;
      R.arm.style.visibility = whose ? "hidden" : "";
      R.spare.style.display = whose ? "none" : "";
    }
    const countUp = !whose || !Number.isNaN(v.ammo);
    if (countUp !== shownCount) {
      shownCount = countUp;
      R.count.style.visibility = countUp ? "" : "hidden";
    }
    // The low-health edge says the player is hurt: not shown for the killer's health.
    const c = health <= LOW_HEALTH && !whose;
    if (c !== critUp) {
      critUp = c;
      crit.style.display = c ? "block" : "none";
    }
    if (aq !== armQ) {
      armQ = aq;
      R.arm.style.background = armourStrip(armourSegments(v.armor, v.carrier), WIDE);
    }
    const s = v.stance === "crouch" ? "crouch" : "stand";
    if (s !== stance) {
      R[`f-${stance}`].style.display = "none";
      R[`f-${s}`].style.display = "";
      stance = s;
    }

    // The last magazine (no spare, rounds left) is named in the tag when nothing more pressing is.
    const t = ammoTag(v),
      tt = t || (v.spare === 0 && v.ammo > 0 ? "Last" : "");
    if (v.name !== name || tt !== tag) {
      name = v.name;
      tag = tt;
      R.name.textContent = name;
      const g = TAGS[tt];
      br.classList.toggle("tagged", !!g);
      R.tag.style.display = g ? "block" : "none";
      if (g) {
        R.tag.style.color = g[1];
        R.tag.textContent = g[0];
      }
    }
    if (!Object.is(v.ammo, mag)) {
      setText(R.mag, Number.isNaN((mag = v.ammo)) ? "–" : String(mag));
      R.load.style.transform = `scaleX(${f2(Math.min(1, mag / v.mag) || 0)})`;
    }
    const r = v.ammo <= 0 || t === "Low";
    if (r !== red) {
      red = r;
      R.mag.classList.toggle("red", r);
    }
    if (!Object.is(v.spare, spare))
      setText(R.spare, (spare = v.spare) === Infinity ? "∞" : Number.isNaN(spare) ? "–" : String(spare));
    const d = v.spare === 0;
    if (d !== dry) {
      dry = d;
      R.spare.classList.toggle("dry", d);
    }
    const sw = sweep(v, t),
      nowBusy = isBusy(t);
    if (nowBusy !== busy) {
      busy = nowBusy;
      br.classList.toggle("busy", nowBusy);
    }
    const qf = Math.round(sw * 40) / 40;
    if (qf !== fillQ) {
      fillQ = qf;
      R.rfill.style.transform = `scaleX(${qf})`;
    }
    const left = secondsLeft(v, t),
      sq = Number.isNaN(left) ? -1 : Math.round(left * 10);
    if (sq !== secQ) setText(R.rsec, (secQ = sq) < 0 ? "" : `${(sq / 10).toFixed(1)} s`);
    if (v.mode !== mode) {
      mode = v.mode;
      setText(R.mode, mode[0].toUpperCase() + mode.slice(1));
    }
  };

  /** The score header from the strip (scoreboard.ts stripOf), hidden for null. */
  const strip = (st: Strip | null) => {
    R.score.classList.toggle("up", !!st);
    if (!st) return;
    [st.left, st.right].forEach((text, i) => {
      const at = text.lastIndexOf(" ");
      R[`sl${i}`].textContent = text.slice(0, at);
      R[`sn${i}`].textContent = text.slice(at + 1);
      const behind = st.lead === 1 - i;
      R[`m${i}`].classList.toggle("ahead", st.lead === i);
      R[`sl${i}`].classList.toggle("behind", behind);
      R[`sn${i}`].classList.toggle("behind", behind);
    });
    R.clock.textContent = st.mid;
    R.goal.textContent = st.goal;
  };
  // Each gun picture's drawn part, measured once: the feed sizes a gun by it, not by its picture's box.
  const inks = new Map<string, Promise<Ink>>(),
    inked = new Map<string, Ink>();
  const inkOf = (img: HTMLImageElement) => {
    let p = inks.get(img.src);
    if (!p)
      inks.set(
        img.src,
        (p = img.decode().then(() => {
          const w = img.naturalWidth,
            h = img.naturalHeight,
            g = new OffscreenCanvas(w, h).getContext("2d")!;
          g.drawImage(img, 0, 0);
          const k = { w, h, box: inkBox(g.getImageData(0, 0, w, h).data, w, h) };
          inked.set(img.src, k);
          return k;
        })),
      );
    return p;
  };
  // Measured before the first kill, so a line is put up at its full width and never widens under names shown whole.
  for (const w of PORT_WEAPONS) {
    const src = feedPicture(w.id);
    if (src) {
      const img = document.createElement("img");
      img.src = src;
      void inkOf(img);
    }
  }
  const fitGun = (box: HTMLElement, img: HTMLImageElement, { w, h, box: [l, t, r, b] }: Ink) => {
    const k = Math.min(FEED_GUN.h / (b - t), FEED_GUN.w / (r - l));
    box.style.width = `${f2((r - l) * k)}px`;
    img.style.width = `${f2(w * k)}px`;
    img.style.height = `${f2(h * k)}px`;
    img.style.left = `${f2(-l * k)}px`;
    img.style.top = `${f2(FEED_GUN.h / 2 - ((t + b) / 2) * k)}px`;
  };
  // Widths to the fraction of a pixel: whole-pixel ones leave a shrunk name over its room by under one, and cut.
  const textRange = document.createRange(),
    textW = (b: Element) => {
      textRange.selectNodeContents(b);
      return textRange.getBoundingClientRect().width;
    };
  const cutNames = (names: Element[]) => names.some((b) => textW(b) > b.getBoundingClientRect().width + 0.01);
  /** Draws a feed line's names as much smaller as keeps them whole in the line's widest, once it is in the page; a line
   *  not drawn (hidden past the lines the window fits) keeps its fit until it is. */
  const fitFeed = (d: HTMLElement) => {
    if (!d.getClientRects().length) return;
    // Screen px to a CSS px of the line's own: it is 33 px tall.
    const z = d.getBoundingClientRect().height / d.offsetHeight;
    const names = [...d.querySelectorAll("bdi")],
      base = parseFloat(getComputedStyle(d).fontSize);
    d.style.removeProperty("--fit");
    d.classList.remove("cut");
    for (const b of names) b.style.maxWidth = "";
    if (!cutNames(names)) return;
    let drawn = 0,
      full = 0,
      floor = false;
    for (const b of names) {
      drawn += b.getBoundingClientRect().width;
      full += textW(b);
    }
    // Text does not shrink in exact proportion to its size: a step smaller until nothing is cut, or the floor is reached.
    for (let fit = drawn / full, i = 0; i < 8; i++, fit *= 0.985) {
      d.style.setProperty("--fit", fit.toFixed(4));
      if (!cutNames(names)) return;
      if ((floor = parseFloat(getComputedStyle(names[0]).fontSize) > fit * base + 0.01)) break;
    }
    // Past the floor the names keep the line's own size, like their neighbours', and the longest give way first: short
    // names (flexShrink 0) whole, then the shortest of the rest whole while each name left keeps three letters' room,
    // and one cap for those left that fills the room.
    if (floor) d.style.removeProperty("--fit");
    d.classList.add("cut");
    const w = names.map(textW),
      short = names.map((b) => b.style.flexShrink === "0"),
      least = 3 * base * z;
    let room = names.reduce((a, b) => a + b.getBoundingClientRect().width, 0),
      cap = Infinity,
      capped: number[] = [];
    for (const [i, x] of w.entries()) if (short[i]) room -= x;
    // By place in width order, not by width: of two names alike, the one kept whole stays whole.
    const long = w
      .map((_, i) => i)
      .filter((i) => !short[i])
      .sort((a, b) => w[a] - w[b]);
    for (const [j, i] of long.entries()) {
      const x = w[i],
        left = long.length - j;
      if (x > room / left && (left === 1 || x + (left - 1) * least > room)) {
        cap = Math.max(0, room / left);
        capped = long.slice(j);
        break;
      }
      room -= x;
    }
    for (const i of capped) names[i].style.maxWidth = `${f2(cap / z - 0.01)}px`;
  };
  /** A kill feed line, for the fight screen to add to `feedBox` (then fitFeed) and take from it. */
  const feedLine = (l: FeedLine): HTMLElement => {
    const d = document.createElement("div");
    if (l.mine) d.className = l.mine;
    const nm = (n: FeedName, mine: boolean, cls = "") => {
      const e = document.createElement("bdi");
      // A short name is never the one cut: the longer names give way.
      e.className = `${mine ? "you" : ""}${n.made ? " made" : ""} ${cls}`.trim();
      if (n.text.length <= SHORT_NAME) e.style.flexShrink = "0";
      e.textContent = n.text;
      d.append(e);
    };
    nm(l.killer, l.mine === "killer");
    const w = WEAPONS[l.weapon],
      box = document.createElement("span"),
      img = document.createElement("img");
    box.className = "pic";
    img.src = feedPicture(w.id);
    img.alt = w.name;
    box.append(img);
    d.append(box);
    const k = inked.get(img.src);
    if (k) fitGun(box, img, k);
    else
      void inkOf(img).then((k) => {
        fitGun(box, img, k);
        fitFeed(d);
      });
    if (l.head) {
      const i = document.createElement("i");
      i.className = "hs";
      d.append(i);
    }
    nm(l.victim, l.mine === "victim", "v");
    return d;
  };
  const hurtOp = [-1, -1, -1],
    hurtTurn = [NaN, NaN, NaN],
    arcs = [R.h0, R.h1, R.h2];
  let edgeQ = -1;
  /** Hurt arc `i`: its strength 0 to 1 and its turn, degrees clockwise from the top; the red edge follows the strongest. */
  const hurt = (i: number, k: number, turn: number) => {
    const e = arcs[i];
    if (!e) return;
    const q = Math.round(k * 20);
    if (q !== hurtOp[i]) e.style.opacity = String((hurtOp[i] = q) / 20);
    if (k > 0 && turn !== hurtTurn[i]) {
      hurtTurn[i] = turn;
      e.style.transform = `rotate(${turn}deg)`;
    }
    const most = Math.max(hurtOp[0], hurtOp[1], hurtOp[2], 0);
    if (most !== edgeQ) edge.style.opacity = String((edgeQ = most) / 20);
  };
  return { view, draw, strip, feedLine, fitFeed, feedBox: R.feed, hurt };
}
export type VisorHud = ReturnType<typeof visorHud>;
