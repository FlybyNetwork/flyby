import type { Heard } from "../audio/sfx.ts";
import type { V3 } from "../audio/steps.ts";

/** How long a caption stays, and the last part of that over which it fades, ms. */
export const CAPTION_MS = 3000,
  CAPTION_FADE_MS = 800;
/** The most captions shown at once: a new one pushes out the oldest. */
export const CAPTIONS_AT_ONCE = 4;
/** A caption closer than this many metres says near, past it far. */
const NEAR_M: Record<Heard["kind"], number> = { shot: 40, steps: 8, impact: 8, area: 0 };
/** A sound of the same kind within this many metres of one shown refreshes that caption rather than adding one. */
const SAME_M = 6;
const ARROWS = ["↑", "↗", "→", "↘", "↓", "↙", "←", "↖"];

/** Where `from` lies from ears at `ear` facing `facing`, in degrees round from ahead: 90 right, -90 left, 180 behind. */
export function bearing(ear: V3, facing: V3, from: V3): number {
  const dx = from[0] - ear[0],
    dz = from[2] - ear[2],
    len = Math.hypot(facing[0], facing[2]) || 1,
    fx = facing[0] / len,
    fz = facing[2] / len;
  return (Math.atan2(dx * -fz + dz * fx, dx * fx + dz * fz) * 180) / Math.PI;
}
/** The arrow for a bearing, one of eight. */
const arrowOf = (deg: number) => ARROWS[((Math.round(deg / 45) % 8) + 8) % 8];

/** What a caption says for a sound heard `metres` off. */
function wordsOf(h: Heard, metres: number): string {
  if (h.kind === "area") return h.words ?? "";
  const near = metres < NEAR_M[h.kind] ? "near" : "far";
  if (h.kind === "shot") return `Gunfire, ${near}`;
  if (h.kind === "steps") return `Footsteps, ${near}${h.muffled ? ", behind cover" : ""}`;
  return `Bullet impact, ${near}`;
}

interface Shown {
  kind: Heard["kind"];
  text: string;
  from: V3;
  until: number;
}
interface CaptionLine {
  arrow: string;
  text: string;
  alpha: number;
}

/** The sound captions: the sounds of others the player hears (Sfx.heardBy), a few at once, each with the way it came from,
 *  turning with the view, and fading. */
export class Captions {
  /** The player's own seat as sounds name it (Heard.who): never captioned. */
  self = "";
  private shown: Shown[] = [];
  private live = false;
  get on(): boolean {
    return this.live;
  }
  /** Turned off, what is shown goes at once. */
  set on(v: boolean) {
    this.live = v;
    if (!v) this.clear();
  }
  /** Drops every caption: the death cam's cut. */
  clear(): void {
    this.shown = [];
  }
  private ear: V3 = [0, 0, 0];
  private facing: V3 = [0, 0, -1];

  /** Where the ears are and which way they face, each frame. */
  hear(ear: V3, facing: V3): void {
    this.ear = ear;
    this.facing = facing;
  }

  add(h: Heard, now: number): void {
    if (!this.live || h.who === this.self) return;
    const e = this.ear,
      text = wordsOf(h, Math.hypot(h.from[0] - e[0], h.from[1] - e[1], h.from[2] - e[2]));
    // An area cue comes from nowhere: the same words again refresh its caption.
    const same = this.shown.find(
      (s) =>
        s.kind === h.kind &&
        (h.kind === "area" ? s.text === text : Math.hypot(s.from[0] - h.from[0], s.from[2] - h.from[2]) < SAME_M),
    );
    if (same) this.shown.splice(this.shown.indexOf(same), 1);
    this.shown.push({ kind: h.kind, text, from: h.from, until: now + CAPTION_MS });
    if (this.shown.length > CAPTIONS_AT_ONCE) this.shown.shift();
  }

  /** The captions to show at `now`, oldest first. */
  lines(now: number): CaptionLine[] {
    this.shown = this.shown.filter((s) => s.until > now);
    return this.shown.map((s) => ({
      arrow: s.kind === "area" ? "!" : arrowOf(bearing(this.ear, this.facing, s.from)),
      text: s.text,
      alpha: Math.min(1, (s.until - now) / CAPTION_FADE_MS),
    }));
  }
}

const CSS = `.hf-cap{position:fixed;left:50%;top:calc(50% + 150px);transform:translateX(-50%);z-index:4;pointer-events:none;display:flex;flex-direction:column;align-items:center;gap:4px;font:600 15px/1.2 BS,system-ui,sans-serif;color:#f2f4f6}
.hf-cap div{display:flex;align-items:center;gap:8px;padding:4px 12px 4px 8px;background:rgba(8,10,12,.72);border-radius:3px;white-space:nowrap}
.hf-cap b{width:18px;text-align:center;font:800 17px/1 system-ui,sans-serif}`;

/** Draws `captions` under the crosshair, clear of it; draw() each frame. */
export function captionLayer(captions: Captions, root: HTMLElement = document.body): { draw(now: number): void } {
  if (!document.getElementById("hf-cap-css")) {
    const s = document.createElement("style");
    s.id = "hf-cap-css";
    s.textContent = CSS;
    document.head.append(s);
  }
  const el = document.createElement("div");
  el.className = "hf-cap";
  root.append(el);
  let last = "";
  return {
    draw(now) {
      const lines = captions.lines(now),
        key = lines.map((l) => `${l.arrow}${l.text}${l.alpha.toFixed(2)}`).join("|");
      if (key === last) return;
      last = key;
      while (el.children.length > lines.length) el.lastElementChild!.remove();
      while (el.children.length < lines.length) {
        const d = document.createElement("div");
        d.append(document.createElement("b"), document.createElement("span"));
        el.append(d);
      }
      lines.forEach((l, i) => {
        const d = el.children[i] as HTMLElement;
        d.style.opacity = String(l.alpha);
        d.children[0].textContent = l.arrow;
        d.children[1].textContent = l.text;
      });
    },
  };
}
