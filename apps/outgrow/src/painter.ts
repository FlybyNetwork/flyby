import { ARENA, beats, HITS, LEAVE_MS, radius, SEATS, type Spot, VIRUS } from "./rules.ts";
import type { Scene, Shown } from "./sight.ts";

/** The one colour, for what is this player's, or for who leads when nobody here plays. */
export const HOT = "#7df07a";
const GROUND = "#08090a", OUT = "#0f1011", GRID = "#141619", WALL = "#4c5058", LINE = "#8a8f98", INK = "#f7f8f8", SOFT = "#b4b8c0";
/** The grid of the ground, in 16ths of a unit from the middle of one hexagon to the next. */
const CELL = 64 * 16;
export const letter = (seat: number) => String.fromCharCode(65 + seat);

type Pen = Pick<CanvasRenderingContext2D, "moveTo" | "lineTo">;
/** Each seat's own hatching in a square of 1, by which cells are told apart. The second eight are the first ones closer. */
const HATCHES: ((g: Pen) => void)[] = [
  (g) => { g.moveTo(-0.5, 0.5); g.lineTo(0.5, -0.5); g.moveTo(0, 1); g.lineTo(1, 0); g.moveTo(0.5, 1.5); g.lineTo(1.5, 0.5); },
  (g) => { g.moveTo(0, 0.5); g.lineTo(1, 0.5); },
  (g) => { g.moveTo(0.5, 0.36); g.lineTo(0.5, 0.64); g.moveTo(0.36, 0.5); g.lineTo(0.64, 0.5); },
  (g) => { g.moveTo(-0.5, 0.5); g.lineTo(0.5, 1.5); g.moveTo(0, 0); g.lineTo(1, 1); g.moveTo(0.5, -0.5); g.lineTo(1.5, 0.5); },
  (g) => { g.moveTo(0, 0.5); g.lineTo(1, 0.5); g.moveTo(0.5, 0); g.lineTo(0.5, 1); },
  (g) => { g.moveTo(0.5, 0); g.lineTo(0.5, 1); },
  (g) => { g.moveTo(0, 0); g.lineTo(1, 1); g.moveTo(0, 1); g.lineTo(1, 0); },
  (g) => { g.moveTo(0, 0.25); g.lineTo(0.55, 0.25); g.moveTo(0.5, 0.75); g.lineTo(1.05, 0.75); g.moveTo(-0.05, 0.75); g.lineTo(0.05, 0.75); },
];
const PITCH = [8, 6, 9, 8, 10, 6, 12, 9];

/** A seat's hatching: one square of it to repeat, or `size` points of it. */
export function swatch(seat: number, size: number, scale: number, line: string, ground: string) {
  const canvas = document.createElement("canvas"), pitch = Math.round(PITCH[seat % 8]! * scale * (seat < 8 ? 1 : 1.7));
  canvas.width = canvas.height = size ? Math.round(size * scale) : pitch;
  const g = canvas.getContext("2d")!;
  g.fillStyle = ground;
  g.fillRect(0, 0, canvas.width, canvas.width);
  g.strokeStyle = line;
  g.lineWidth = scale / pitch;
  for (let y = 0; y < canvas.width; y += pitch) {
    for (let x = 0; x < canvas.width; x += pitch) {
      g.setTransform(pitch, 0, 0, pitch, x, y);
      g.beginPath();
      HATCHES[seat % 8]!(g);
      g.stroke();
    }
  }
  return canvas;
}

/** A hexagon with flat sides above and below, as the arena is, or with a point above. */
function hexagon(g: CanvasRenderingContext2D, { x, y }: Spot, apothem: number, isPointed = false) {
  for (let i = 0; i <= 6; i++) {
    const angle = (i * Math.PI) / 3 + (isPointed ? Math.PI / 6 : 0), far = (apothem * 2) / Math.sqrt(3);
    g[i ? "lineTo" : "moveTo"](x + Math.cos(angle) * far, y + Math.sin(angle) * far);
  }
  g.closePath();
}

export interface Look {
  /** Whose cells are the green ones. */
  hot?: number;
  /** Where the pointer shows, from the middle of the screen in points. */
  touch?: { from: Spot; to: Spot };
  side: number;
  /** What is written on a cell. */
  worth(p: Shown): string;
}

/** A ring that runs out from a place, with what came of it written above. */
interface Wave { at: Spot; from: number; to: number; ms: number; since: number; text?: string; isHot: boolean }

export class Painter {
  /** Points of the page to a 16th of a unit. */
  scale = 1 / 16;
  at: Spot = { x: 0, y: 0 };
  /** Where on the screen that is, from its middle in points. */
  middle: Spot = { x: 0, y: 0 };
  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private dots = 1;
  private fills: CanvasPattern[] = [];
  private hotFill?: CanvasPattern;
  private isPlaced = false;
  private waves: Wave[] = [];
  private drawnAt = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.g = canvas.getContext("2d", { alpha: false })!;
    new ResizeObserver(() => this.fit()).observe(canvas);
    this.fit();
  }

  private fit() {
    const { clientWidth: wide, clientHeight: high } = this.canvas;
    // A phone draws nine points for each otherwise, and nobody sees the difference.
    this.dots = Math.min(devicePixelRatio, 2);
    this.canvas.width = Math.round(wide * this.dots);
    this.canvas.height = Math.round(high * this.dots);
    this.fills = Array.from({ length: SEATS }, (_, seat) => this.g.createPattern(swatch(seat, 0, this.dots, "#5c616b", "#121316"), "repeat")!);
    this.hotFill = this.g.createPattern(swatch(0, 0, this.dots, "#2c5a2f", "#10210f"), "repeat")!;
  }

  /** Jumps to the next place that it is to look at. */
  cut() {
    this.isPlaced = false;
  }

  /** Marks a place on the ground, in the green of this player or in white. */
  wave(at: Spot, from: number, to: number, { ms = 500, text, isHot = false }: { ms?: number; text?: string; isHot?: boolean } = {}) {
    this.waves.push({ at, from, to, ms, text, isHot, since: performance.now() });
  }

  /** Looks at `at`, so that what is `big` across leaves enough around it. Everyone sees as much, whatever the shape of their screen. */
  look(at: Spot, big: number, now: number) {
    const { clientWidth: wide, clientHeight: high } = this.canvas;
    const sees = 1000 * 16 * Math.max(1, Math.min(4, big / radius(50_000_000))) ** 0.55;
    const scale = Math.sqrt(wide * high) / sees, part = this.isPlaced ? 1 - Math.exp(-Math.min(100, now - this.drawnAt) / 350) : 1;
    this.scale += (scale - this.scale) * part;
    this.at = at;
    this.isPlaced = true;
    this.drawnAt = now;
  }

  draw({ pieces, viruses, shots, dots, swallowed }: Scene, look: Look) {
    const { g, at, scale } = this, { width, height } = this.canvas, s = scale * this.dots, px = this.dots / s;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = OUT;
    g.fillRect(0, 0, width, height);
    const { middle } = this;
    g.setTransform(s, 0, 0, s, width / 2 + middle.x * this.dots - at.x * s, height / 2 + middle.y * this.dots - at.y * s);
    const half = { x: width / 2 / s + Math.abs(middle.x / scale), y: height / 2 / s + Math.abs(middle.y / scale) };
    const sees = (spot: Spot, far: number) => Math.abs(spot.x - at.x) < half.x + far && Math.abs(spot.y - at.y) < half.y + far;

    g.beginPath();
    hexagon(g, { x: 0, y: 0 }, look.side);
    g.fillStyle = GROUND;
    g.fill();
    g.save();
    g.clip();
    this.grid(half, px);
    g.restore();
    // Where it reached before it drew in.
    if (look.side < ARENA) {
      g.beginPath();
      hexagon(g, { x: 0, y: 0 }, ARENA);
      g.strokeStyle = GRID;
      g.lineWidth = px;
      g.stroke();
    }
    g.beginPath();
    hexagon(g, { x: 0, y: 0 }, look.side);
    g.strokeStyle = look.side < ARENA ? INK : WALL;
    g.lineWidth = 1.5 * px;
    g.stroke();

    g.fillStyle = SOFT;
    g.beginPath();
    for (const dot of dots) {
      if (!sees(dot.at, 400)) continue;
      const r = dotSize(dot.worth);
      g.moveTo(dot.at.x + r, dot.at.y);
      g.arc(dot.at.x, dot.at.y, r, 0, 2 * Math.PI);
    }
    g.fill();
    g.fillStyle = INK;
    g.beginPath();
    for (const shot of shots) {
      g.moveTo(shot.x + 112, shot.y);
      g.arc(shot.x, shot.y, 112, 0, 2 * Math.PI);
    }
    g.fill();
    for (const one of swallowed) {
      const r = (one.radius || 72) * (1 - one.part);
      g.beginPath();
      g.arc(one.at.x, one.at.y, r, 0, 2 * Math.PI);
      if (one.radius) {
        g.strokeStyle = LINE;
        g.lineWidth = 1.5 * px;
        g.stroke();
      } else {
        g.fillStyle = SOFT;
        g.fill();
      }
    }
    // Under a virus one can hide, so those smaller than it come first.
    const isBig = (p: Shown) => p.radius > VIRUS, isHot = (p: Shown) => p.seat === look.hot;
    const own = Math.max(0, ...pieces.filter((p) => isHot(p) && !p.safe).map((p) => p.worth));
    const cell = (p: Shown) => this.cell(p, look, px, own > 0 && !isHot(p) && !p.safe && beats(p.worth, own));
    for (const p of pieces) if (!isBig(p) && !isHot(p) && sees(p.at, p.radius)) cell(p);
    for (const virus of viruses) if (sees(virus.at, 2 * VIRUS)) this.virus(virus, px);
    for (const p of pieces) {
      if (isBig(p) ? !sees(p.at, p.radius) : !isHot(p)) continue;
      // Whoever hides there still sees themselves, and that they are hidden.
      const isHidden = !isBig(p) && viruses.some((v) => Math.hypot(v.at.x - p.at.x, v.at.y - p.at.y) < VIRUS);
      g.globalAlpha = isHidden ? 0.6 : 1;
      cell(p);
      g.globalAlpha = 1;
    }
    this.ripple(px);
    if (look.touch) this.touch(look.touch);
  }

  private ripple(px: number) {
    const { g } = this, now = performance.now();
    this.waves = this.waves.filter(({ since, ms }) => now - since < ms + 700);
    for (const { at, from, to, ms, since, text, isHot } of this.waves) {
      const part = Math.min(1, (now - since) / ms), out = 1 - (1 - part) ** 3;
      if (part < 1) {
        g.globalAlpha = 1 - part;
        g.beginPath();
        g.arc(at.x, at.y, from + (to - from) * out, 0, 2 * Math.PI);
        g.strokeStyle = isHot ? HOT : INK;
        g.lineWidth = 1.5 * px;
        g.stroke();
      }
      if (text) {
        const all = Math.min(1, (now - since) / (ms + 700));
        g.globalAlpha = Math.min(1, 3 * (1 - all));
        g.textAlign = "center";
        g.font = `500 ${22 * px}px "Geist Mono Variable", ui-monospace, monospace`;
        g.lineWidth = 5 * px;
        g.strokeStyle = GROUND;
        const y = at.y - Math.max(from, 40 * px) - (14 + 26 * (1 - (1 - all) ** 3)) * px;
        g.strokeText(text, at.x, y);
        g.fillStyle = isHot ? HOT : INK;
        g.fillText(text, at.x, y);
      }
    }
    g.globalAlpha = 1;
  }

  /** Hexagons, which stand still on the ground. */
  private grid(half: Spot, px: number) {
    const { g, at } = this, long = CELL / Math.sqrt(3), step = 1.5 * long;
    g.beginPath();
    const from = Math.floor((at.x - half.x) / step) - 1, to = Math.ceil((at.x + half.x) / step) + 1;
    for (let i = from; i <= to; i++) {
      const x = i * step, shift = i & 1 ? CELL / 2 : 0;
      const top = Math.floor((at.y - half.y - shift) / CELL) - 1, end = Math.ceil((at.y + half.y - shift) / CELL) + 1;
      for (let j = top; j <= end; j++) {
        // Three sides of each, as the other three are its neighbours'.
        const y = j * CELL + shift;
        g.moveTo(x - long / 2, y - CELL / 2);
        g.lineTo(x + long / 2, y - CELL / 2);
        g.lineTo(x + long, y);
        g.lineTo(x + long / 2, y + CELL / 2);
      }
    }
    g.strokeStyle = GRID;
    g.lineWidth = px;
    g.stroke();
  }

  /** `eats`: whether it can eat even this player's biggest cell, now. */
  private cell(p: Shown, { hot, worth }: Look, px: number, eats: boolean) {
    const { g } = this, isHot = p.seat === hot, { x, y } = p.at, s = this.scale * this.dots;
    g.save();
    g.translate(x, y);
    g.beginPath();
    g.arc(0, 0, p.radius, 0, 2 * Math.PI);
    const fill = isHot ? this.hotFill! : this.fills[p.seat]!;
    // The hatching keeps its size, whatever the cell's is, and goes with it.
    fill.setTransform({ a: 1 / s, d: 1 / s });
    g.fillStyle = fill;
    g.fill();
    g.strokeStyle = isHot ? HOT : eats ? INK : LINE;
    g.lineWidth = (isHot ? 2 : eats ? 2.75 : 1.25) * px;
    if (p.safe) g.setLineDash([6 * px, 5 * px]);
    g.stroke();
    g.setLineDash([]);
    if (p.radius > 24 * px) {
      g.beginPath();
      g.arc(0, 0, p.radius - 5 * px, 0, 2 * Math.PI);
      g.strokeStyle = isHot ? "#3d7a3c" : "#34363c";
      g.lineWidth = px;
      g.stroke();
    }
    if (p.leaving !== undefined) {
      // A mark for every tenth, and a ring that closes in on the cell.
      const part = Math.min(1, p.leaving / LEAVE_MS), far = p.radius + (6 + 16 * (1 - part)) * px;
      g.strokeStyle = isHot ? HOT : INK;
      g.lineWidth = 7 * px;
      g.setLineDash([1.5 * px, (2 * Math.PI * far) / 30 - 1.5 * px]);
      g.globalAlpha *= 0.45;
      g.beginPath();
      g.arc(0, 0, far, -Math.PI / 2, 1.5 * Math.PI);
      g.stroke();
      g.globalAlpha /= 0.45;
      g.beginPath();
      g.arc(0, 0, far, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * part);
      g.stroke();
      g.setLineDash([]);
    }
    const size = Math.max(11 * px, p.radius * 0.42);
    if (p.radius > (isHot ? 18 : 13) * px) {
      const text = isHot ? worth(p) : letter(p.seat), more = !isHot && p.radius > 22 * px ? worth(p) : "";
      g.textAlign = "center";
      g.textBaseline = "middle";
      const write = (what: string, high: number, y: number, color: string) => {
        g.font = `500 ${high}px "Geist Mono Variable", ui-monospace, monospace`;
        g.lineWidth = 4 * px;
        g.strokeStyle = isHot ? "#10210f" : "#121316";
        g.lineJoin = "round";
        g.strokeText(what, 0, y);
        g.fillStyle = color;
        g.fillText(what, 0, y);
      };
      write(text, size, more ? -size * 0.28 : 0, isHot ? HOT : INK);
      if (more) write(more, Math.max(9 * px, size * 0.6), size * 0.6, eats ? INK : SOFT);
    }
    g.restore();
  }

  private virus({ at, hits }: Scene["viruses"][number], px: number) {
    const { g } = this;
    g.beginPath();
    hexagon(g, at, VIRUS, true);
    g.fillStyle = "#0b0c0ecc";
    g.fill();
    g.strokeStyle = SOFT;
    g.lineWidth = 1.5 * px;
    g.stroke();
    // One more ring for each shot that it has taken.
    for (let i = 0; i <= Math.min(hits, HITS - 1); i++) {
      g.beginPath();
      hexagon(g, at, VIRUS * (0.84 - i * 0.14), true);
      g.strokeStyle = i ? INK : WALL;
      g.lineWidth = px;
      g.stroke();
    }
  }

  private touch({ from, to }: NonNullable<Look["touch"]>) {
    const { g } = this;
    g.setTransform(this.dots, 0, 0, this.dots, 0, 0);
    g.strokeStyle = WALL;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(from.x, from.y, 44, 0, 2 * Math.PI);
    g.stroke();
    const far = Math.hypot(to.x - from.x, to.y - from.y), part = Math.min(1, 44 / Math.max(1, far));
    g.fillStyle = SOFT;
    g.beginPath();
    g.arc(from.x + (to.x - from.x) * part, from.y + (to.y - from.y) * part, 14, 0, 2 * Math.PI);
    g.fill();
  }
}

/** The whole arena in a small square: where everyone is, and who is this player. */
export class Minimap {
  private g: CanvasRenderingContext2D;
  private size: number;

  constructor(canvas: HTMLCanvasElement) {
    this.size = canvas.width = canvas.height = Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2)) || 200;
    this.g = canvas.getContext("2d")!;
  }

  draw(pieces: Shown[], viruses: Scene["viruses"], side: number, hot?: number) {
    const { g, size } = this, s = size / (2.36 * ARENA), px = (size / 100) / s;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, size, size);
    g.setTransform(s, 0, 0, s, size / 2, size / 2);
    g.lineWidth = px;
    g.strokeStyle = "#34363c";
    g.fillStyle = "#0f1011cc";
    g.beginPath();
    hexagon(g, { x: 0, y: 0 }, ARENA);
    g.fill();
    g.stroke();
    if (side < ARENA) {
      g.strokeStyle = INK;
      g.beginPath();
      hexagon(g, { x: 0, y: 0 }, side);
      g.stroke();
    }
    g.fillStyle = WALL;
    for (const { at } of viruses) g.fillRect(at.x - px, at.y - px, 2 * px, 2 * px);
    for (const p of pieces) {
      g.fillStyle = p.seat === hot ? HOT : LINE;
      g.beginPath();
      g.arc(p.at.x, p.at.y, Math.max(p.radius, (p.seat === hot ? 2.6 : 1.8) * px), 0, 2 * Math.PI);
      g.fill();
    }
  }
}

/** A dot is as big as its worth, but never too small to see. */
const dotSize = (worth: number) => Math.min(12 * 16, 4.5 * 16 + radius(worth) / 6);
