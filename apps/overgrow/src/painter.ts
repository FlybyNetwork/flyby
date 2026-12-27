import { around, BEAT_MS, SEATS, SIDE, sizes } from "./garden.ts";
import { middles, node, outline, WIDE } from "./zones.ts";

export const letter = (seat: number) => String.fromCharCode(65 + seat);

/** The one colour, for what is this player's, or for who leads when nobody here plays. */
export const HOT = "#7df07a";
const RED = "#f2555a", GROUND = "#08090a", LIT = "#b4b8c0", INK = "#f7f8f8", LINE = "#6f747d";
/** Each seat's own hatching in a square of 1, by which zones are told apart. */
const HATCHES: ((g: Pick<CanvasRenderingContext2D, "moveTo" | "lineTo">) => void)[] = [
  (g) => { g.moveTo(-0.5, 0.5); g.lineTo(0.5, -0.5); g.moveTo(0, 1); g.lineTo(1, 0); g.moveTo(0.5, 1.5); g.lineTo(1.5, 0.5); },
  (g) => { g.moveTo(0, 0.5); g.lineTo(1, 0.5); },
  (g) => { g.moveTo(0.5, 0.36); g.lineTo(0.5, 0.64); g.moveTo(0.36, 0.5); g.lineTo(0.64, 0.5); },
  (g) => { g.moveTo(-0.5, 0.5); g.lineTo(0.5, 1.5); g.moveTo(0, 0); g.lineTo(1, 1); g.moveTo(0.5, -0.5); g.lineTo(1.5, 0.5); },
  (g) => { g.moveTo(0, 0.5); g.lineTo(1, 0.5); g.moveTo(0.5, 0); g.lineTo(0.5, 1); },
  (g) => { g.moveTo(0.5, 0); g.lineTo(0.5, 1); },
  (g) => { g.moveTo(0, 0); g.lineTo(1, 1); g.moveTo(0, 1); g.lineTo(1, 0); },
  (g) => { g.moveTo(0, 0.25); g.lineTo(0.55, 0.25); g.moveTo(0.5, 0.75); g.lineTo(1.05, 0.75); g.moveTo(-0.05, 0.75); g.lineTo(0.05, 0.75); },
];
/** One square of hatching, in points of the page. Those with fewer lines are closer. */
const PITCH = [8, 6, 9, 8, 10, 6, 12, 9];

const GROWS_MS = 260;
/** An own seed without an answer is drawn for this long. */
const UNHEARD_MS = 1500;
const RING_MS = 600, GAIN_MS = 900, WAVE_MS = 2600, REFUSED_MS = 1100;
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const eased = (part: number) => 1 - (1 - Math.max(0, Math.min(1, part))) ** 2;

interface Hope {
  seat: number;
  cell: number;
  /** The cells it takes. */
  takes: number[];
  gain: number;
  at: number;
  taken?: number;
}

/** A square of a seat's hatching, for a list or to fill a zone with. */
export function swatch(seat: number, size: number, scale: number, line: string, ground: string) {
  const canvas = document.createElement("canvas");
  const pitch = Math.round(PITCH[seat]! * scale);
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
      HATCHES[seat]!(g);
      g.stroke();
    }
  }
  return canvas;
}

/** Draws the board: what each seat holds as a zone with an outline, which moves on evenly as cells change hands. */
export class Painter {
  /** Where a seed would go, when one is being aimed. */
  aim: number | undefined;
  /** Where a seed waits for the next round. */
  kept: number | undefined;
  mine: number | undefined;
  /** How far the next seed is, from 0 to 1. */
  ready = 1;
  /** Whether the round is over, and who has won it. */
  over: { seat?: number } | undefined;
  private canvas: HTMLCanvasElement;
  private now = new Uint8Array(SIDE * SIDE);
  private was = new Uint8Array(SIDE * SIDE);
  private since = new Float64Array(SIDE * SIDE).fill(Number.NEGATIVE_INFINITY);
  private seeds: { seat: number; cell: number; at: number }[] = [];
  /** Own seeds that the board does not show yet. */
  private hopes = new Set<Hope>();
  /** Where the last own seed went. */
  private sown?: number;
  private gains: Hope[] = [];
  private refused?: { cell: number; at: number };
  private wave: { seat: number; from: number; at: number } | undefined;
  private held = Array.from({ length: SEATS }, () => new Float32Array(WIDE * WIDE));
  private zones: Path2D[] = [];
  /** Whether all of what moves has come to rest: until then the zones are traced anew for each frame. */
  private isStill = false;
  private sizes: number[] = Array(SEATS).fill(0);
  private leads: number | undefined;
  /** How much each seat is in the one colour, and how much it is there at all. */
  private heat = new Float32Array(SEATS);
  private light = new Float32Array(SEATS).fill(1);
  private names: { cell?: number; x: number; y: number; shown: number }[] = Array.from({ length: SEATS }, () => ({ x: 0, y: 0, shown: 0 }));
  /** The hatching of each seat. */
  private fills: CanvasPattern[] = [];
  private lattice: HTMLCanvasElement | undefined;
  private drawnAt = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    new ResizeObserver(() => {
      const size = Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2));
      if (!size || size === canvas.width) return;
      canvas.width = canvas.height = size;
      this.fills = [];
    }).observe(canvas);
    const frame = () => {
      this.draw(performance.now());
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  /** The seat that stands out: this player's, or whose lead it is when nobody here plays. */
  get watched() {
    return this.mine ?? this.leads;
  }

  show(cells: Uint8Array) {
    const at = performance.now();
    const grown = new Map([...this.hopes].flatMap(({ takes, seat, at }) => takes.map((cell) => [cell, { plant: seat + 1, at }] as const)));
    // A board that is wiped goes from the top down.
    const isWiped = !cells.some(Boolean) && this.now.some(Boolean) && !calm.matches;
    cells.forEach((plant, cell) => {
      if (plant === this.now[cell]) return;
      this.was[cell] = this.now[cell]!;
      this.now[cell] = plant;
      // What was drawn growing since the press goes on from there.
      const hoped = grown.get(cell);
      this.since[cell] = hoped?.plant === plant ? hoped.at : isWiped ? at + Math.floor(cell / SIDE) * 18 : at;
    });
    for (const hope of this.hopes) {
      // Neighbours grow into a cell or two of it by themselves, also on a board from just before it.
      const has = 2 * hope.takes.filter((cell) => cells[cell] === hope.seat + 1).length >= hope.takes.length;
      // What becomes of it from there on is for the board to say, answer or not.
      if (has || at > (hope.taken ?? hope.at + UNHEARD_MS) + 2 * BEAT_MS) this.hopes.delete(hope);
    }
    this.moved();
    this.sizes = sizes(cells);
    const most = Math.max(...this.sizes);
    // Not back and forth between two that are level.
    if (!most) this.leads = undefined;
    else if (this.leads === undefined || most > this.sizes[this.leads]! + 6) this.leads = this.sizes.indexOf(most);
    middles(cells, SEATS, this.names.map(({ cell }) => cell)).forEach((cell, seat) => {
      const name = this.names[seat]!;
      if (cell !== undefined && name.shown < 0.05) [name.x, name.y] = [cell % SIDE, Math.floor(cell / SIDE)];
      name.cell = cell;
    });
  }

  /** Shows an own seed before the session has it, with the cells it takes. Returns what to call once
   * the session has answered: the board shows it from the next beat on if it was taken, else it goes. */
  sow(seat: number, cell: number, takes: number[]) {
    const gain = takes.length, hope: Hope = { seat, cell, takes, gain, at: performance.now() };
    this.hopes.add(hope);
    this.sown = cell;
    this.seeds.push(hope);
    if (gain) this.gains.push(hope);
    this.moved();
    return (taken: boolean) => {
      if (taken) return void (hope.taken = performance.now());
      this.hopes.delete(hope);
      this.gains = this.gains.filter((gain) => gain !== hope);
      this.moved();
    };
  }

  /** A wave through what the winner holds. */
  cheer(seat: number) {
    const from = this.names[seat]!.cell;
    if (!calm.matches && from !== undefined) this.wave = { seat, from, at: performance.now() };
  }

  seed(seat: number, cell: number) {
    // An own one is shown since it was planted.
    if (seat === this.mine && cell === this.sown) return;
    this.seeds.push({ seat, cell, at: performance.now() });
    // They go as they are drawn, which a hidden page never does.
    if (this.seeds.length > this.now.length) this.seeds.shift();
  }

  /** A press that could not count. */
  refuse(cell: number) {
    this.refused = { cell, at: performance.now() };
  }

  cellAt(event: MouseEvent) {
    const box = this.canvas.getBoundingClientRect();
    const along = (at: number, size: number) =>
      Math.min(SIDE - 1, Math.max(0, Math.floor((at / size) * SIDE)));
    return along(event.clientY - box.top, box.height) * SIDE + along(event.clientX - box.left, box.width);
  }

  private moved() {
    this.isStill = false;
  }

  /** The zones as they are at `time`, part of the way from one beat to the next. */
  private trace(time: number) {
    if (this.isStill) return;
    const part = (since: number) => (calm.matches ? 1 : eased((time - since) / GROWS_MS));
    let last = 0;
    for (const held of this.held) held.fill(0);
    const { now, was, since } = this;
    for (let cell = 0; cell < now.length; cell++) {
      const grown = part(since[cell]!), at = node(cell);
      if (now[cell]) this.held[now[cell]! - 1]![at] = grown;
      if (was[cell] && grown < 1) this.held[was[cell]! - 1]![at] = 1 - grown;
      last = Math.max(last, since[cell]!);
    }
    for (const { seat, takes, at: planted } of this.hopes) {
      const grown = part(planted);
      last = Math.max(last, planted);
      for (const cell of takes) {
        const at = node(cell);
        this.held.forEach((held, n) => (held[at] = n === seat ? Math.max(held[at]!, grown) : Math.min(held[at]!, 1 - grown)));
      }
    }
    const crossed = (one: number) => (tile: number) => this.held.some((held, seat) =>
      seat !== one && Math.min(...(this.held[one]![tile]! > 0.5 ? [held[tile + 1]!, held[tile + WIDE]!] : [held[tile]!, held[tile + WIDE + 1]!])) > 0.5);
    this.zones = this.held.map((held, seat) => {
      const path = new Path2D();
      outline(held, path, crossed(seat));
      return path;
    });
    this.isStill = time >= last + GROWS_MS;
  }

  /** What is the same in every frame, made once for a size. */
  private dress(g: CanvasRenderingContext2D, s: number, scale: number) {
    this.fills = PITCH.map((_, seat) => g.createPattern(swatch(seat, 0, scale, "#4c5058", "#101113"), "repeat")!);
    // The hatching keeps its size, whatever a cell's is.
    for (const fill of this.fills) fill.setTransform({ a: 1 / s, d: 1 / s });
    this.lattice = document.createElement("canvas");
    this.lattice.width = this.lattice.height = this.canvas.width;
    const l = this.lattice.getContext("2d")!;
    l.fillStyle = GROUND;
    l.fillRect(0, 0, this.canvas.width, this.canvas.width);
    l.strokeStyle = "#1c1e22";
    l.lineWidth = scale;
    l.beginPath();
    for (let i = 0; i < SIDE; i++) {
      const at = Math.round((i + 0.5) * s);
      l.moveTo(at, 0.5 * s);
      l.lineTo(at, this.canvas.width - 0.5 * s);
      l.moveTo(0.5 * s, at);
      l.lineTo(this.canvas.width - 0.5 * s, at);
    }
    l.stroke();
    l.fillStyle = "#34363c";
    for (let cell = 0; cell < SIDE * SIDE; cell++) {
      l.fillRect(Math.round(((cell % SIDE) + 0.5) * s) - scale, Math.round((Math.floor(cell / SIDE) + 0.5) * s) - scale, 2 * scale, 2 * scale);
    }
  }

  private draw(time: number) {
    const g = this.canvas.getContext("2d")!;
    const wide = this.canvas.width, s = wide / SIDE, scale = Math.min(devicePixelRatio, 2);
    if (!this.fills.length) this.dress(g, s, scale);
    const near = calm.matches ? 1 : 1 - Math.exp((this.drawnAt - time) / 160);
    this.drawnAt = time;
    this.trace(time);
    g.drawImage(this.lattice!, 0, 0);

    const { watched } = this;
    const inOrder = this.zones.map((_, seat) => seat).sort((a, b) => +(a === watched) - +(b === watched));
    for (const seat of inOrder) {
      const isHot = seat === watched;
      this.heat[seat]! += (+isHot - this.heat[seat]!) * near;
      this.light[seat]! += ((!this.over || this.over.seat === seat ? 1 : 0.35) - this.light[seat]!) * near;
      const heat = this.heat[seat]!, light = this.light[seat]!, zone = this.zones[seat]!;
      g.setTransform(s, 0, 0, s, 0, 0);
      for (const [fill, line, much, width] of [
        [this.fills[seat]!, this.over?.seat === seat ? INK : LINE, 1 - heat, 1.25],
        ["#173a1c", HOT, heat, 2],
      ] as const) {
        if (much < 0.02) continue;
        g.globalAlpha = much * light;
        g.fillStyle = fill;
        g.fill(zone, "evenodd");
        g.strokeStyle = line;
        g.lineWidth = (width * scale) / s;
        g.stroke(zone);
      }
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    if (watched !== undefined) this.nodes(g, s, scale, watched);
    this.signals(g, s, scale, time, watched);
    this.ripple(g, s, time);

    const square = (cell: number, reach: number) =>
      g.strokeRect(((cell % SIDE) + 0.5 - reach) * s, (Math.floor(cell / SIDE) + 0.5 - reach) * s, 2 * reach * s, 2 * reach * s);
    this.seeds = this.seeds.filter((seed) => time - seed.at < RING_MS);
    for (const { seat, cell, at: planted } of this.seeds) {
      const part = (time - planted) / RING_MS;
      g.strokeStyle = seat === watched ? HOT : INK;
      g.globalAlpha = (1 - part) * (seat === this.mine ? 1 : 0.6);
      g.lineWidth = 1.5 * scale;
      square(cell, calm.matches ? 1.5 : 1.5 + 1.2 * eased(part));
    }
    g.globalAlpha = 1;
    this.label(g, s, scale, near);
    this.target(g, s, scale, time, square);
    if (this.refused && time - this.refused.at < REFUSED_MS) {
      const { cell, at } = this.refused, fade = Math.min(1, 3 - (3 * (time - at)) / REFUSED_MS);
      g.strokeStyle = RED;
      g.lineWidth = 2 * scale;
      g.globalAlpha = 0.45 * fade;
      square(cell, 1.5);
      // As much of it as there is of the next seed.
      g.globalAlpha = fade;
      g.setLineDash([this.ready * 12 * s, 12 * s]);
      square(cell, 1.5);
      g.setLineDash([]);
      g.globalAlpha = 1;
    }
    this.gained(g, s, scale, time);
  }

  /** The lattice shows through what stands out. */
  private nodes(g: CanvasRenderingContext2D, s: number, scale: number, seat: number) {
    g.fillStyle = HOT;
    g.globalAlpha = 0.55 * this.heat[seat]! * this.light[seat]!;
    this.held[seat]!.forEach((held, at) => {
      if (held > 0.9) g.fillRect(Math.round(((at % WIDE) - 0.5) * s) - scale, Math.round((Math.floor(at / WIDE) - 0.5) * s) - scale, 2 * scale, 2 * scale);
    });
    g.globalAlpha = 1;
  }

  /** Growth runs along the lattice, from a neighbour that already had the seat to the cell that it takes. */
  private signals(g: CanvasRenderingContext2D, s: number, scale: number, time: number, watched: number | undefined) {
    if (calm.matches) return;
    g.lineWidth = 1.5 * scale;
    for (let seat = 0; seat < SEATS; seat++) {
      g.beginPath();
      for (let cell = 0; cell < this.now.length; cell++) {
        const part = (time - this.since[cell]!) / (1.6 * GROWS_MS);
        if (this.now[cell] !== seat + 1 || part < 0 || part >= 1) continue;
        const from = around(cell, 1).find((near) => this.now[near] === seat + 1 && this.since[near]! < this.since[cell]!);
        if (from === undefined) continue;
        const head = Math.min(1, part * 1.6), tail = Math.max(0, part * 1.6 - 0.6);
        const [x, y, a, b] = [(from % SIDE) + 0.5, Math.floor(from / SIDE) + 0.5, cell % SIDE, Math.floor(cell / SIDE)];
        const [dx, dy] = [a + 0.5 - x, b + 0.5 - y];
        g.moveTo((x + dx * tail) * s, (y + dy * tail) * s);
        g.lineTo((x + dx * head) * s, (y + dy * head) * s);
      }
      g.strokeStyle = seat === watched ? HOT : LIT;
      g.stroke();
    }
  }

  private ripple(g: CanvasRenderingContext2D, s: number, time: number) {
    if (!this.wave) return;
    const { seat, from, at } = this.wave, far = ((time - at) / 1000) * 20;
    if (time - at > WAVE_MS) return void (this.wave = undefined);
    g.fillStyle = seat === this.mine ? HOT : INK;
    for (let cell = 0; cell < this.now.length; cell++) {
      if (this.now[cell] !== seat + 1) continue;
      // As far as growth has to go: a step to any of the eight around.
      const steps = Math.max(Math.abs((cell % SIDE) - (from % SIDE)), Math.abs(Math.floor(cell / SIDE) - Math.floor(from / SIDE)));
      const bright = 1 - Math.abs(((far - steps + 100) % 8) - 1.5) / 1.5;
      if (far < steps - 2 || bright <= 0) continue;
      g.globalAlpha = bright * Math.min(1, (WAVE_MS - time + at) / 600);
      g.fillRect(((cell % SIDE) + 0.4) * s, (Math.floor(cell / SIDE) + 0.4) * s, 0.2 * s, 0.2 * s);
    }
    g.globalAlpha = 1;
  }

  private label(g: CanvasRenderingContext2D, s: number, scale: number, near: number) {
    const usual = Math.min(22 * scale, Math.max(17 * scale, s * 0.72));
    g.textAlign = "center";
    g.textBaseline = "middle";
    this.names.forEach((name, seat) => {
      const size = this.sizes[seat]!, isMine = seat === this.mine, won = this.over?.seat === seat;
      name.shown += (+(name.cell !== undefined && size > 7) - name.shown) * near;
      if (name.cell !== undefined) {
        name.x += ((name.cell % SIDE) - name.x) * near * 0.5;
        name.y += (Math.floor(name.cell / SIDE) - name.y) * near * 0.5;
      }
      if (name.shown < 0.05) return;
      const high = usual * (won ? 1.6 : 1);
      g.font = `600 ${high * 0.62}px "Geist Mono Variable", monospace`;
      const text = won ? `${isMine ? "You" : letter(seat)} won` : isMine ? "You" : letter(seat);
      const across = Math.max(high, g.measureText(text).width + high * 0.7);
      const x = Math.min(this.canvas.width - across / 2 - 3 * scale, Math.max(across / 2 + 3 * scale, (name.x + 0.5) * s)), y = (name.y + 0.5) * s;
      g.globalAlpha = name.shown * (won || isMine ? 1 : 0.5 + this.light[seat]! / 2);
      g.fillStyle = isMine ? HOT : won ? INK : GROUND;
      g.strokeStyle = isMine ? HOT : won ? INK : LINE;
      g.lineWidth = scale;
      g.beginPath();
      g.roundRect(Math.round(x - across / 2) + scale / 2, Math.round(y - high / 2) + scale / 2, Math.round(across), Math.round(high), 3 * scale);
      g.fill();
      g.stroke();
      g.fillStyle = isMine || won ? GROUND : INK;
      g.fillText(text, x, y + scale);
    });
    g.globalAlpha = 1;
  }

  /** The nine cells a seed would take. Its frame closes as the next seed gets ready. */
  private target(g: CanvasRenderingContext2D, s: number, scale: number, time: number, square: (cell: number, reach: number) => void) {
    g.lineWidth = 2 * scale;
    if (this.kept !== undefined) {
      g.strokeStyle = HOT;
      g.setLineDash([s / 4, s / 4]);
      g.lineDashOffset = calm.matches ? 0 : (-time / 60) * scale;
      square(this.kept, 1.5);
      g.setLineDash([]);
    }
    if (this.aim === undefined) return;
    if (this.ready < 1) {
      g.strokeStyle = LINE;
      g.globalAlpha = 0.5;
      square(this.aim, 1.5);
      g.globalAlpha = 1;
      g.setLineDash([this.ready * 12 * s, 12 * s]);
    }
    g.strokeStyle = INK;
    square(this.aim, 1.5);
    g.setLineDash([]);
    if (this.mine === undefined || this.over || this.ready < 1) return;
    const gain = around(this.aim, 1).filter((cell) => this.now[cell] !== this.mine! + 1).length;
    const [x, y] = [((this.aim % SIDE) + 2) * s, (Math.floor(this.aim / SIDE) - 1) * s];
    const isLeft = x + 2 * s > this.canvas.width;
    g.font = `600 ${13 * scale}px "Geist Mono Variable", monospace`;
    g.textAlign = isLeft ? "right" : "left";
    g.lineJoin = "round";
    g.lineWidth = 4 * scale;
    g.strokeStyle = GROUND;
    g.fillStyle = INK;
    const at = [isLeft ? x - 3 * s - 6 * scale : x + 6 * scale, Math.max(y, 0) + 8 * scale] as const;
    g.strokeText(`+${gain}`, ...at);
    g.fillText(`+${gain}`, ...at);
    g.textAlign = "center";
  }

  private gained(g: CanvasRenderingContext2D, s: number, scale: number, time: number) {
    this.gains = this.gains.filter((gain) => time - gain.at < GAIN_MS);
    g.lineJoin = "round";
    g.font = `600 ${Math.max(18 * scale, s * 0.9)}px "Geist Mono Variable", monospace`;
    for (const { cell, gain, at: planted } of this.gains) {
      const part = (time - planted) / GAIN_MS;
      g.globalAlpha = Math.min(1, 3 - 3 * part);
      g.lineWidth = 5 * scale;
      g.strokeStyle = GROUND;
      g.fillStyle = INK;
      // Inside the board also at its edge.
      const from = Math.max((Math.floor(cell / SIDE) + 0.5) * s - s * (calm.matches ? 0 : 1.6 * eased(part)), s);
      const across = Math.min(this.canvas.width - 1.4 * s, Math.max(1.4 * s, ((cell % SIDE) + 0.5) * s));
      g.strokeText(`+${gain}`, across, from);
      g.fillText(`+${gain}`, across, from);
      g.globalAlpha = 1;
    }
  }
}
