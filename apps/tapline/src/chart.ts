import { COLUMN, COLUMNS, columnAt, exactly, leastOf, type Pair } from "./market.ts";

/** Seconds of past price shown to the left of now. */
export const PAST = 14;
/** Rows asked for, which is more than any board shows. */
export const ROWS = 17;
/** About how many show. */
const SHOW = 9;
/** Pixels that a row has at least: under a finger, or under a mouse. */
const LOWEST = matchMediaOf("(pointer: coarse)") ? 44 : 26;
/** The tests have no browser. */
function matchMediaOf(query: string) {
  return typeof matchMedia === "function" && matchMedia(query).matches;
}
/** The board rests while the price is within this part of its height from the middle, so that squares hold still under a finger. */
const REST = 0.18;
/** How fast it goes to the price then, in radians a second: it is there in two and a half seconds, without a jerk. */
const PULL = 2.5;
export interface Mark {
  column: number;
  row: number;
  stake: number;
  payout: number;
  /** "hit": the line touched it, and the session has yet to pay. */
  state: "sending" | "open" | "hit" | "won" | "lost" | "back";
  /** When it was seen to be placed. */
  opened?: number;
  /** When it took the look of its end, to fade it out. */
  ended?: number;
  /** When the session settled it. Until then it stays. */
  sure?: number;
  /** When it turned out not to have been taken, to fade it out. */
  dropped?: number;
  /** What its square says then. */
  why?: string;
}

/** Another player's tap. */
export interface Other {
  player: string;
  colour: string;
  column: number;
  row: number;
  stake: number;
  /** When this page heard of it. */
  at: number;
  /** When the line touched it. */
  hit?: number;
}

export interface Board {
  column: number;
  row: number;
  pays: number[];
}

export interface Scene {
  /** The engine's clock, in milliseconds. */
  now: number;
  prices: { at: number; price: number }[];
  board?: Board;
  marks: Iterable<Mark>;
  marked: (column: number, row: number) => boolean;
  /** Milliseconds before a column starts at which its sales end. */
  lead: number;
  /** Those on one square together. */
  others?: Iterable<Other[]>;
  /** What a tap costs now, in dollars, to say what the square under the mouse would pay. */
  stake?: number;
  /** Shows someone new a square to tap. */
  hint?: boolean;
  /** Seconds until squares are sold again, in a break that has an end. */
  back?: number;
}

/** The first column still on sale that many milliseconds before it starts. */
export const firstOnSale = (now: number, lead: number) => Math.ceil((now + lead) / 1000 / COLUMN);

export function payAt(board: Board | undefined, column: number, row: number) {
  return covers(board, column, row) ? (board!.pays[(column - board!.column) * ROWS + row - board!.row] ?? 0) : 0;
}

/** Whether a board says anything of a square, if only that it is not on sale. */
const covers = (board: Board | undefined, column: number, row: number) =>
  !!board && row >= board.row && row < board.row + ROWS && column >= board.column && column < board.column + COLUMNS;

export interface Squares {
  /** The canvas these are for. */
  all: number;
  /** Of a square and what is around it, in whole pixels of the screen. */
  width: number;
  height: number;
  /** Where now is, from the left. */
  now: number;
}

/** The size of the squares on a canvas of `all` by `tall`, `right` and `low` of which are for prices and times. It hangs on nothing
 * that changes while somebody plays. A little more or less height, as when a phone's address bar goes, shows more or
 * fewer rows of the size that they `had`. `dots` are the screen's in a pixel. */
export function squaresOn(all: number, tall: number, right: number, low: number, dots: number, had?: Squares): Squares {
  const small = all < 640;
  // Narrow screens show fewer seconds, so a square stays big enough to tap.
  const future = small ? 25 : COLUMNS * COLUMN;
  const past = small ? 4 : PAST;
  const whole = (size: number) => Math.max(1, Math.floor(size * dots)) / dots;
  const width = whole(((all - right) * COLUMN) / (past + future));
  const wanted = Math.max(LOWEST, (tall - low) / SHOW);
  const height = had?.all === all && Math.abs(wanted / had.height - 1) < 0.2 ? had.height : whole(wanted);
  return { all, width, height, now: whole(all - right - (width * future) / COLUMN) };
}

/** The price in the middle of the board, the one it is on its way to, and its speed. */
export interface View {
  middle: number;
  centre: number;
  speed: number;
}

/** Takes the board to the price once that is far from its middle. `height` is what it shows from top to bottom, and
 * `passed` the seconds since the last time. */
export function follow(view: View, price: number, height: number, passed: number) {
  if (Math.abs(price - view.centre) > REST * height) view.centre = price;
  // After a pause, or a jump that leaves nothing of what was shown, there is no way to go.
  if (passed > 0.25 || Math.abs(price - view.middle) > 1.5 * height) Object.assign(view, { middle: price, centre: price, speed: 0 });
  // In small steps, as a slow screen would overshoot.
  for (let left = passed; left > 0; left -= 0.02) {
    const time = Math.min(left, 0.02);
    view.speed += (PULL * PULL * (view.centre - view.middle) - 2 * PULL * view.speed) * time;
    view.middle += view.speed * time;
  }
}

/** No line is drawn over more milliseconds than this without a price. At rest they are a second apart. */
const HOLE = 3000;

/** Milliseconds in which the tip of the line goes most of the way over a tick of the price. */
const EASE = 250;

/** Where the tip of the line is `passed` milliseconds later. It smooths ticks to and fro, and is quick over what is much of a row.
 * It is always between prices that were there, so that it touches no square that the price did not. */
export function eased(tip: number, price: number, row: number, passed: number) {
  const gap = price - tip;
  return tip + gap * (1 - Math.exp((-passed / EASE) * (1 + (10 * Math.abs(gap)) / row)));
}

const NAMES = ["paper", "ink", "faint", "rule", "edge", "mark", "on-mark", "win", "loss", "panel", "cell", "cell-high"] as const;
type Name = (typeof NAMES)[number];
/** Shades between a square that hardly ever wins and one that mostly does. */
const SHADES = 24;
/** What fades does so in this many milliseconds. */
const FADE = 260;
/** A tap that was not taken says so this long. */
const TOLD_MS = 1300;
const FONT = '"Geist Mono Variable", monospace';
/** Pixels around a square that its picture has room for. */
const AROUND = 4;
/** Others' marks in one square. Any more are a number. */
const SHOWN = 3;

const within = (n: number) => Math.min(1, Math.max(0, n));

/** `part` of the way from one colour to another, both as "#rrggbb". */
function mix(from: string, to: string, part: number) {
  const at = (colour: string, i: number) => parseInt(colour.slice(1 + 2 * i, 3 + 2 * i), 16);
  return `rgb(${[0, 1, 2].map((i) => Math.round(at(from, i) + (at(to, i) - at(from, i)) * part)).join()})`;
}

interface Cell {
  column: number;
  row: number;
  /** 0 for one that is not on sale beside those that are: it shows a dash. */
  pays: number;
  label: string;
  /** How much of it shows, from 0 to 1. */
  shown: number;
}

const NONE = "–";
/** What a longer break shows: every square, all alike and without its odds. */
const EMPTY: Board = { column: 0, row: 0, pays: Array<number>(ROWS * COLUMNS).fill(800) };

export class Chart {
  private canvas: HTMLCanvasElement;
  /** Row height in dollars. */
  step: number;
  /** What stands before a stake and what it pays. Nothing if these are points. */
  sign = "$";
  /** Kept, as to make one for every price would take a fifth of a frame's drawing. */
  private rowFormat: Intl.NumberFormat;
  private priceFormat: Intl.NumberFormat;
  private pen: CanvasRenderingContext2D;
  private tip = 0;
  /** Holds one square while it fades. */
  private spare?: CanvasRenderingContext2D;
  private view: View = { middle: 0, centre: 0, speed: 0 };
  private squaresAre?: Squares;
  /** What was drawn last, to draw it again on a canvas of a new size. */
  private scene?: Scene;
  /** The last board that sold anything, which shows greyed while nothing is sold. */
  private sold?: Board;
  /** How far the squares are greyed. */
  private grey = 0;
  private cells = new Map<string, Cell>();
  private hover?: { x: number; y: number };
  private aim?: { column: number; row: number };
  private pushed = false;
  private told = 0;
  private board?: Board;
  private now = 0;
  private lead = 0;
  private drawn = 0;
  private box = { width: 0, height: 0 };
  /** Room for the price now, which has more figures than those of the rows. */
  private tag = 0;
  private colours: Record<Name, string>;
  private shades: string[];
  /** Those of the odds: the likelier a square, the brighter. */
  private inks: string[];
  /** The square shown to someone new. */
  private hinted?: { column: number; row: number };
  /** Width of one figure in a font of one pixel, once it is known. */
  private wide = 0;

  /** `tapped` gets the odds that were on the square, or read out: the player goes by those, and not by what they are now. */
  constructor(canvas: HTMLCanvasElement, { row, digits }: Pair, tapped: (column: number, row: number, seen: number) => void) {
    this.canvas = canvas;
    this.step = Number(row) / 1e8;
    this.rowFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: this.step < 1 ? 5 : 0, maximumFractionDigits: 8 });
    this.priceFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    this.pen = canvas.getContext("2d")!;
    const style = getComputedStyle(canvas);
    this.colours = Object.fromEntries(NAMES.map((name) => [name, style.getPropertyValue(`--${name}`).trim()])) as Record<Name, string>;
    this.shades = Array.from({ length: SHADES + 1 }, (_, i) => mix(this.colours.cell, this.colours["cell-high"], i / SHADES));
    this.inks = Array.from({ length: SHADES + 1 }, (_, i) => mix(this.colours.faint, this.colours.ink, within((1.7 * i) / SHADES)));
    // Read once here and not in each frame, where it would have the browser lay the page out.
    new ResizeObserver(() => {
      this.box = { width: canvas.clientWidth, height: canvas.clientHeight };
      // Or the browser would stretch the old picture to the new size until the next frame.
      if (this.scene) this.draw(this.scene);
    }).observe(canvas);
    this.box = { width: canvas.clientWidth, height: canvas.clientHeight };
    void document.fonts.load(`400 12px ${FONT}`).then(() => (this.wide = this.tag = 0));
    // Unlike "pointerdown", never a right-click, a swipe or a pinch.
    canvas.addEventListener("click", (e) => {
      if (!this.isOnBoard(e.offsetX, e.offsetY)) return;
      const { column, row } = this.boxAt(e.offsetX, e.offsetY);
      tapped(column, row, payAt(this.board, column, row));
    });
    canvas.addEventListener("pointermove", (e) => {
      this.hover = e.pointerType === "mouse" && this.isOnBoard(e.offsetX, e.offsetY) ? { x: e.offsetX, y: e.offsetY } : undefined;
      canvas.style.cursor = this.hover && this.payUnder(this.hover) ? "pointer" : "default";
    });
    canvas.addEventListener("pointerleave", () => {
      this.hover = undefined;
    });
    // Reached only where the canvas can take focus.
    canvas.addEventListener("keydown", (e) => {
      const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      const first = firstOnSale(this.now, this.lead);
      const at = this.aimed ?? { column: first, row: Math.floor(this.view.middle / this.step) };
      if (move) {
        this.aim = {
          column: Math.min(columnAt(this.now) + COLUMNS, Math.max(first, at.column + move[0]!)),
          row: Math.min(Math.floor(this.view.middle / this.step + this.rows / 2), Math.max(Math.floor(this.view.middle / this.step - this.rows / 2), this.bottom, at.row + move[1]!)),
        };
      } else if (this.aim && (e.key === "Enter" || e.key === " ")) {
        // A held key must not go on buying as the squares move past.
        // Nor may a press buy another column than the one read out, whose sales have ended meanwhile.
        // Nor at odds far from those that were read out.
        const pays = payAt(this.board, at.column, at.row);
        if (this.aim.column !== at.column || pays < leastOf(this.told) || pays > 1.1 * this.told) (this.aim = at), (this.pushed = true);
        else if (!e.repeat) tapped(at.column, at.row, this.told);
      } else return;
      e.preventDefault();
    });
    canvas.addEventListener("blur", () => {
      this.aim = undefined;
    });
  }

  /** The square picked with the arrow keys; it stays among those on sale. */
  get aimed() {
    return this.aim && { ...this.aim, column: Math.max(this.aim.column, firstOnSale(this.now, this.lead)) };
  }

  /** Whether a press found that the picked square was not as it was read out, and bought nothing. */
  moved() {
    const { pushed } = this;
    this.pushed = false;
    return pushed;
  }

  /** The picked square in words, for a screen reader. */
  describe(board: Board | undefined) {
    if (!this.aimed) return "";
    const { column, row } = this.aimed;
    const pays = payAt(board, column, row);
    this.told = pays;
    const says = pays ? `pays ${(pays / 100).toFixed(2)} times` : "not on sale";
    const ahead = column - columnAt(this.now);
    return `$${this.label(row)}, ${ahead} ${ahead === 1 ? "column" : "columns"} ahead: ${says}.`;
  }

  /** The middle of a square, from the canvas's corner. */
  middleOf(column: number, row: number) {
    return { x: this.x((column + 0.5) * COLUMN * 1000), y: this.y((row + 0.5) * this.step) };
  }

  /** What is left for the squares once the prices to their right and the times below have their place. */
  private get size() {
    const { width: all, height: tall } = this.box;
    const small = all < 640;
    const [right, low] = [Math.max(small ? 58 : 76, this.tag), small ? 22 : 28];
    const squares = (this.squaresAre = squaresOn(all, tall, right, low, devicePixelRatio, this.squaresAre));
    return { width: all - right, height: tall - low, small, squares };
  }

  /** Rows that fit. */
  private get rows() {
    const { height, squares } = this.size;
    return height / squares.height;
  }

  private isOnBoard(x: number, y: number) {
    const { width, height } = this.size;
    return x < width && y < height;
  }

  /** From the left, where the columns stand: whole pixels apart, and moved by whole pixels. */
  private x(ms: number) {
    const { now, width } = this.size.squares;
    const wide = width / COLUMN / 1000;
    return now + ms * wide - Math.round(this.now * wide * devicePixelRatio) / devicePixelRatio;
  }

  private y(price: number) {
    const { height, squares } = this.size;
    const dots = devicePixelRatio;
    const at = (rows: number) => rows * squares.height;
    return Math.round((height / 2) * dots) / dots + Math.round(at(this.view.middle / this.step) * dots) / dots - at(price / this.step);
  }

  private boxAt(x: number, y: number) {
    const { squares } = this.size;
    return {
      column: Math.floor((x - this.x(0)) / squares.width),
      row: Math.floor((this.y(0) - y) / squares.height),
    };
  }

  private payUnder({ x, y }: { x: number; y: number }) {
    const { column, row } = this.boxAt(x, y);
    return column < firstOnSale(this.now, this.lead) ? 0 : payAt(this.board, column, row);
  }

  /** The price at the tip of the line as it was drawn last. */
  get shown() {
    return this.tip;
  }

  /** The lowest price of a row, in dollars. */
  label(row: number) {
    return this.rowFormat.format(row * this.step);
  }

  /** The lowest row to ask for. */
  get bottom() {
    return Math.floor(this.view.middle / this.step - ROWS / 2) + 1;
  }

  private font(size: number, weight = 400) {
    this.pen.font = `${weight} ${size}px ${FONT}`;
  }

  /** How wide one figure is; they all are as wide as each other. */
  private figure(size: number) {
    if (!this.wide) {
      this.font(100);
      this.wide = this.pen.measureText("0").width / 100;
    }
    return this.wide * size;
  }

  draw(scene: Scene) {
    const { now, prices, board, marked, lead, stake, hint, back } = scene;
    // Kept as lists, as a map's values can be gone through only once.
    const [mine, others] = [[...scene.marks], [...(scene.others ?? [])]];
    this.scene = { ...scene, marks: mine, others };
    this.board = board;
    this.lead = lead;
    const { canvas, pen, colours } = this;
    const { width: all, height: tall } = this.box;
    const scale = devicePixelRatio;
    if (canvas.width !== Math.round(all * scale) || canvas.height !== Math.round(tall * scale)) {
      canvas.width = Math.round(all * scale);
      canvas.height = Math.round(tall * scale);
    }
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    pen.clearRect(0, 0, all, tall);
    const last = prices.at(-1);
    // Nor is there anything to draw on a board that is hidden.
    if (!last || !all || !tall) return;
    this.now = now;
    const at = performance.now();
    const passed = at - this.drawn;
    /** How far a fade goes in this frame. */
    const step = Math.min(1, passed / FADE);
    this.drawn = at;
    // After a pause there is nothing to smooth.
    this.tip = passed > 250 ? last.price : eased(this.tip, last.price, this.step, passed);
    follow(this.view, this.tip, this.rows * this.step, passed / 1000);
    const { label, tagged } = this.priced(this.tip);
    const { width, height, small, squares } = this.size;
    const { width: columnWidth, height: rowHeight } = squares;
    const first = this.boxAt(0, height);
    const end = this.boxAt(width, 0);
    /** Unlike the squares the line moves by parts of a pixel, and now stays where it is. */
    const when = (ms: number) => squares.now + ((ms - now) / 1000 / COLUMN) * columnWidth;
    const tip = { x: squares.now, y: this.y(this.tip) };
    const gate = when(now + lead);

    pen.save();
    pen.beginPath();
    pen.rect(0, 0, width, height);
    pen.clip();
    this.grid(first, end, tip.x, this.x(firstOnSale(now, lead) * COLUMN * 1000), width, height);
    // In half pixels: a size that is new in every frame has all its letters made again.
    const text = Math.round(2 * Math.max(11, Math.min(16, columnWidth / 7.4, rowHeight / 3))) / 2;
    this.squares(first, end, columnWidth, rowHeight, text, width, step, marked, mine, at, stake, back);
    this.closing(tip.x, gate, height);
    if (back !== undefined) this.countdown(back, (gate + width) / 2, height);
    this.hint(hint, last.price, columnWidth, rowHeight, text, at);
    for (const mark of mine) this.mark(mark, columnWidth, rowHeight, text, at);
    for (const there of others) this.others(there, columnWidth, rowHeight, at);
    this.fade(width, height);

    pen.lineWidth = small ? 2 : 2.5;
    pen.lineJoin = "round";
    const trail = pen.createLinearGradient(0, 0, tip.x, 0);
    trail.addColorStop(0, `${colours.ink}30`);
    trail.addColorStop(0.7, colours.ink);
    pen.strokeStyle = trail;
    pen.beginPath();
    let before = prices[0]!.at;
    for (const { at, price } of prices) {
      // The newest come from the tip to where they were.
      const part = within((now - at) / (2 * EASE));
      pen[at - before > HOLE ? "moveTo" : "lineTo"](when(at), this.y(this.tip + (price - this.tip) * part));
      before = at;
    }
    if (now - before <= HOLE) pen.lineTo(tip.x, tip.y);
    pen.stroke();
    pen.fillStyle = colours.ink;
    pen.beginPath();
    pen.arc(tip.x, tip.y, small ? 4 : 5, 0, 7);
    pen.fill();
    pen.globalAlpha = 0.35;
    pen.lineWidth = 1;
    pen.strokeStyle = colours.ink;
    pen.beginPath();
    pen.arc(tip.x, tip.y, small ? 8 : 10, 0, 7);
    pen.stroke();
    pen.globalAlpha = 1;
    // The line runs over a square that it touched, and the dark words stand on both.
    for (const mark of mine) if (mark.state === "hit" || mark.state === "won") this.whole(mark, columnWidth, rowHeight, at, () => this.caption(mark, columnWidth, rowHeight, text, at));
    pen.restore();
    this.scales(first, end, label, tagged, tip.y, tip.x, gate);
  }

  /** Whole behind the line, and gone where the squares begin. */
  private grid(first: { column: number; row: number }, end: { column: number; row: number }, from: number, to: number, width: number, height: number) {
    const { pen, colours } = this;
    const fade = pen.createLinearGradient(from, 0, Math.max(from + 1, to), 0);
    fade.addColorStop(0, colours.rule);
    fade.addColorStop(1, `${colours.rule}00`);
    pen.lineWidth = 1;
    pen.strokeStyle = fade;
    pen.beginPath();
    for (let c = first.column; c <= end.column; c++) {
      const x = Math.round(this.x(c * COLUMN * 1000)) + 0.5;
      if (x >= to) break;
      pen.moveTo(x, 0);
      pen.lineTo(x, height);
    }
    for (let r = first.row; r <= end.row + 1; r++) {
      const y = Math.round(this.y(r * this.step)) + 0.5;
      pen.moveTo(0, y);
      pen.lineTo(Math.min(width, to), y);
    }
    pen.stroke();
  }

  /** Large, in the middle of the squares. */
  private countdown(seconds: number, x: number, height: number) {
    const { pen, colours } = this;
    this.font(Math.min(88, height / 5), 350);
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.fillStyle = colours.ink;
    pen.fillText(String(seconds), x, height / 2);
  }

  /** The board runs out into the ground at its edges. */
  private fade(width: number, height: number) {
    const { pen, colours } = this;
    const edge = (x: number, y: number, toX: number, toY: number, ...box: [number, number, number, number]) => {
      const fade = pen.createLinearGradient(x, y, toX, toY);
      fade.addColorStop(0, colours.paper);
      fade.addColorStop(1, `${colours.paper}00`);
      pen.fillStyle = fade;
      pen.fillRect(...box);
    };
    const [side, low] = [Math.min(110, width / 9), Math.min(56, height / 9)];
    edge(width, 0, width - side, 0, width - side, 0, side, height);
    edge(0, 0, 0, low, 0, 0, width, low);
    edge(0, height, 0, height - low, 0, height - low, width, low);
  }

  /** Now, and the line at which sales end: a square closes as its left side gets there. Between them nothing is sold. */
  private closing(now: number, gate: number, height: number) {
    const { pen, colours } = this;
    pen.save();
    pen.beginPath();
    pen.rect(now, 0, gate - now, height);
    pen.clip();
    pen.lineWidth = 1;
    pen.strokeStyle = colours.rule;
    pen.beginPath();
    for (let y = -(gate - now); y < height; y += 7) {
      pen.moveTo(now, y + gate - now);
      pen.lineTo(gate, y);
    }
    pen.stroke();
    pen.restore();
    pen.strokeStyle = colours.edge;
    pen.setLineDash([2, 5]);
    pen.beginPath();
    pen.moveTo(now, 0);
    pen.lineTo(now, height);
    pen.stroke();
    pen.setLineDash([]);
    pen.beginPath();
    pen.moveTo(Math.round(gate) - 0.5, 0);
    pen.lineTo(Math.round(gate) - 0.5, height);
    pen.stroke();
  }

  /** The four corners of a square. */
  private corners(x: number, y: number, width: number, height: number) {
    const { pen } = this;
    const [left, top, right, bottom] = [x + 2.5, y + 2.5, x + width - 2.5, y + height - 2.5];
    const long = Math.min(12, width / 5, height / 4);
    pen.lineWidth = 1.5;
    pen.beginPath();
    for (const [cx, sx] of [[left, 1], [right, -1]] as const) {
      for (const [cy, sy] of [[top, 1], [bottom, -1]] as const) {
        pen.moveTo(cx + sx * long, cy);
        pen.lineTo(cx, cy);
        pen.lineTo(cx, cy + sy * long);
      }
    }
    pen.stroke();
  }

  /** Marks one square level with the line, and another once that one closes. */
  private hint(on: boolean | undefined, price: number, width: number, height: number, text: number, at: number) {
    const { pen, colours, now, lead } = this;
    if (!on || this.hover || this.aim) return;
    const next = firstOnSale(now, lead);
    const level = Math.floor(price / this.step);
    if (!this.hinted || this.hinted.column < next || Math.abs(this.hinted.row - level) > 1) this.hinted = { column: next + 1, row: level };
    const { column, row } = this.hinted;
    if (!payAt(this.board, column, row)) return;
    const x = this.x(column * COLUMN * 1000);
    const y = this.y((row + 1) * this.step);
    pen.strokeStyle = pen.fillStyle = colours.mark;
    pen.globalAlpha = this.calm.matches ? 1 : 0.78 + 0.22 * Math.cos(at / 420);
    this.corners(x, y, width, height);
    if (height > 4.4 * text) this.under("tap", x, y, width, height, text);
    pen.globalAlpha = 1;
  }

  /** A few small words below the figure of a square. */
  private under(words: string, x: number, y: number, width: number, height: number, text: number) {
    const { pen } = this;
    const size = Math.max(10, text * 0.72);
    this.font(size);
    pen.textAlign = "left";
    pen.textBaseline = "middle";
    pen.fillText(words, Math.max(4, x + (width - words.length * this.figure(size)) / 2), y + height / 2 + text * 1.2);
  }

  /** What is on sale, each square in the shade of its chance. One that is not any more fades. */
  private squares(
    first: { row: number }, end: { column: number; row: number },
    columnWidth: number, rowHeight: number, text: number, width: number, step: number,
    marked: Scene["marked"], mine: Mark[], at: number, stake?: number, back?: number,
  ) {
    const { pen, colours, board, now } = this;
    // Before a longer break the squares go column by column. During it, all of them show where they will be.
    if (back !== undefined) this.sold = EMPTY;
    else if (board?.pays.some(Boolean)) this.sold = board;
    const { sold, bottom } = this;
    const shut = sold && sold !== board ? sold : undefined;
    this.grey = within(this.grey + (shut ? step : -step));
    const opens = firstOnSale(now, this.lead);
    const next = columnAt(now) + 1;
    for (const cell of this.cells.values()) cell.shown -= step;
    for (let c = opens; c <= end.column; c++) {
      for (let r = first.row; r <= end.row; r++) {
        const pays = shut ? payAt(shut, c - next + shut.column, r - bottom + shut.row) : payAt(board, c, r);
        // What this page has not asked for yet may be on sale.
        if (!pays && !(shut ? covers(shut, c - next + shut.column, r - bottom + shut.row) : sold && covers(board, c, r))) continue;
        const key = `${c}/${r}`;
        let cell = this.cells.get(key);
        if (!cell) this.cells.set(key, (cell = { column: c, row: r, pays: 0, label: NONE, shown: 0 }));
        if (cell.pays !== pays) Object.assign(cell, { pays, label: pays ? (pays / 100).toFixed(2) : NONE });
        cell.shown = Math.min(1, cell.shown + 2 * step);
      }
    }
    /** Squares that still say why a tap on them was not taken. */
    const told = new Set(mine.filter(({ dropped }) => dropped && at - dropped < TOLD_MS + FADE).map(({ column, row }) => `${column}/${row}`));
    const over = this.aimed ?? (this.hover && this.boxAt(this.hover.x, this.hover.y));
    const figure = this.figure(text);
    const isOver = (c: number, r: number) => over?.column === c && over.row === r;
    const picked = over && (this.aimed || (over.column >= opens && !shut && payAt(board, over.column, over.row) && !marked(over.column, over.row)));
    /** Room for what a tap would pay below the odds. */
    const says = picked && stake && rowHeight > 4.4 * text && payAt(board, over.column, over.row);
    const seen: [Cell, number, number, number][] = [];
    for (const [key, cell] of this.cells) {
      if (cell.shown <= 0) {
        this.cells.delete(key);
        continue;
      }
      // Nothing shows through a bet that fades. The square comes back once it is gone.
      if (marked(cell.column, cell.row) || told.has(key)) {
        cell.shown = Math.min(cell.shown, step);
        continue;
      }
      const x = this.x(cell.column * COLUMN * 1000);
      const y = this.y((cell.row + 1) * this.step);
      if (y > this.size.height || y + rowHeight < 0) continue;
      const heat = Math.round((cell.pays && within(1.15 * Math.sqrt(100 / cell.pays) - 0.2)) * (1 - 0.7 * this.grey) * SHADES);
      seen.push([cell, x, y, heat]);
      pen.globalAlpha = cell.shown * (cell.pays ? 1 : 0.6);
      pen.fillStyle = this.shades[picked && isOver(cell.column, cell.row) ? SHADES : heat]!;
      pen.beginPath();
      pen.roundRect(x + 1, y + 1, columnWidth - 2, rowHeight - 2, 3);
      pen.fill();
    }
    pen.globalAlpha = 1;
    pen.strokeStyle = colours.mark;
    if (picked) this.corners(this.x(over.column * COLUMN * 1000), this.y((over.row + 1) * this.step), columnWidth, rowHeight);
    pen.fillStyle = colours.mark;
    if (says) this.under(`${this.sign}${exactly((stake * says) / 100)}`, this.x(over.column * COLUMN * 1000), this.y((over.row + 1) * this.step), columnWidth, rowHeight, text);
    this.font(text);
    pen.textAlign = "left";
    pen.textBaseline = "middle";
    for (const sign of [false, true]) {
      if (sign) pen.fillStyle = colours.faint;
      for (const [cell, x, y, heat] of seen) {
        if (sign && !cell.pays) continue;
        const from = x + (columnWidth - (cell.label.length + (cell.pays ? 1 : 0)) * figure) / 2;
        const middle = y + rowHeight / 2;
        // Rather gone than cut off at the edge.
        const alpha = cell.shown * within((middle - 6) / 8) * within((this.size.height - 6 - middle) / 8) * within((width - from - (cell.label.length + 1) * figure) / 14) * (1 - 0.7 * this.grey) * (sold === EMPTY ? 0 : 1) * (sign ? 0.8 : cell.pays ? 1 : 0.5);
        if (alpha <= 0) continue;
        pen.globalAlpha = alpha;
        if (!sign) pen.fillStyle = picked && isOver(cell.column, cell.row) ? colours.ink : this.inks[heat]!;
        pen.fillText(sign ? "×" : cell.label, sign ? from + cell.label.length * figure : from, middle);
      }
    }
    pen.globalAlpha = 1;
  }

  /** The price now in words, and their width. Once there has been room for a longer one it stays. */
  private priced(price: number) {
    const small = this.box.width < 640;
    const label = (small && this.step >= 1 ? this.rowFormat : this.priceFormat).format(small && this.step >= 1 ? Math.round(price) : price);
    const tagged = Math.ceil(label.length * this.figure(small ? 10 : 11)) + 10;
    this.tag = Math.max(this.tag, tagged + 6);
    return { label, tagged };
  }

  /** Prices to the right of the squares, times below them. */
  private scales(first: { column: number; row: number }, end: { column: number; row: number }, label: string, tagged: number, tip: number, from: number, gate: number) {
    const { pen, colours } = this;
    const { width, height, small } = this.size;
    const size = small ? 10 : 11;
    const now = Math.min(height - 9, Math.max(9, tip));
    this.font(size);
    pen.textAlign = "left";
    pen.textBaseline = "middle";
    pen.strokeStyle = colours.rule;
    pen.lineWidth = 1;
    pen.beginPath();
    pen.moveTo(width + 0.5, 0);
    pen.lineTo(width + 0.5, height + 0.5);
    pen.moveTo(0, height + 0.5);
    pen.lineTo(this.box.width, height + 0.5);
    pen.fillStyle = colours.faint;
    /** In low rows every other price goes. */
    const odd = within((this.size.squares.height - 18) / 4);
    for (let r = first.row; r <= end.row + 1; r++) {
      const y = this.y(r * this.step);
      const alpha = within((y - 6) / 8) * within((height - 6 - y) / 8) * within((Math.abs(y - now) - 13) / 6) * (r % 2 ? odd : 1);
      if (alpha <= 0) continue;
      pen.globalAlpha = alpha;
      pen.fillText(this.label(r), width + 8, y);
    }
    const every = spread(this.x(COLUMN * 1000) - this.x(0), 9 * this.figure(size));
    for (let c = Math.floor(first.column / every) * every; c <= end.column; c += every) {
      const x = this.x(c * COLUMN * 1000);
      const alpha = within(x / 20) * within((width - x - 9 * this.figure(size)) / 20) * within(Math.max(from - 34 - x - 9 * this.figure(size), x - gate - 46) / 20);
      if (alpha <= 0) continue;
      pen.globalAlpha = alpha;
      pen.moveTo(Math.round(x) + 0.5, height);
      pen.lineTo(Math.round(x) + 0.5, height + 5);
      pen.fillText(this.time(c), x + 5, height + (small ? 11 : 14));
    }
    pen.globalAlpha = 1;
    pen.stroke();
    // Small dots where the two lines meet the times.
    for (const x of [from, gate, width]) {
      pen.beginPath();
      pen.arc(Math.round(x) + (x === width ? 0.5 : -0.5), height + 0.5, 1.75, 0, 7);
      pen.fill();
    }
    // In the middle of their lines, or to either side if those are close together.
    const apart = gate - from > 8 * this.figure(size);
    pen.fillText("now", from - this.figure(size) * (apart ? 1.5 : 3), height + (small ? 11 : 14));
    pen.fillText("closes", gate - (apart ? this.figure(size) * 3 : 0), height + (small ? 11 : 14));

    pen.fillStyle = colours.panel;
    pen.strokeStyle = colours.ink;
    pen.beginPath();
    pen.roundRect(width + 2.5, now - 9.5, tagged, 19, 3);
    pen.fill();
    pen.stroke();
    pen.fillStyle = colours.ink;
    pen.fillText(label, width + 8, now + 0.5);
  }

  private times = new Map<number, string>();
  private time(column: number) {
    let text = this.times.get(column);
    if (!text) {
      if (this.times.size > 100) this.times.clear();
      this.times.set(column, (text = new Date(column * COLUMN * 1000).toLocaleTimeString("en-GB")));
    }
    return text;
  }

  private calm = matchMedia("(prefers-reduced-motion: reduce)");

  /** One of the player's own: an outline while it is sent, solid once it is placed, and an outline again when its column
   * goes off sale, that lets the line be seen coming. */
  private mark(mark: Mark, width: number, height: number, text: number, at: number) {
    this.whole(mark, width, height, at, () => this.solid(mark, width, height, text, at));
  }

  /** Draws all there is of a square of the player's, and fades it as one picture: layers that fade each for themselves show through each other. */
  private whole(mark: Mark, width: number, height: number, at: number, draw: () => void) {
    const { x, y, alpha } = this.looks(mark, at);
    if (!alpha) return;
    if (alpha === 1) return draw();
    const { pen } = this;
    const dots = devicePixelRatio;
    const [wide, tall] = [Math.round((width + 2 * AROUND) * dots), Math.round((height + 2 * AROUND) * dots)];
    this.spare ??= document.createElement("canvas").getContext("2d")!;
    // This empties it too.
    Object.assign(this.spare.canvas, { width: wide, height: tall });
    this.spare.setTransform(dots, 0, 0, dots, (AROUND - x) * dots, (AROUND - y) * dots);
    this.pen = this.spare;
    draw();
    this.pen = pen;
    pen.globalAlpha = alpha;
    pen.drawImage(this.spare.canvas, x - AROUND, y - AROUND, wide / dots, tall / dots);
    pen.globalAlpha = 1;
  }

  private solid(mark: Mark, width: number, height: number, text: number, at: number) {
    const { state, ended, dropped } = mark;
    const { pen, colours } = this;
    const { x, y, won, tone, solid } = this.looks(mark, at);
    const age = ended ? at - ended : 0;
    const box = (out: number) => {
      pen.beginPath();
      pen.roundRect(x + 2.25 - out, y + 2.25 - out, width - 4.5 + 2 * out, height - 4.5 + 2 * out, 3);
    };
    box(0);
    // The lines below must not run through the words.
    if (solid < 1) {
      pen.fillStyle = colours.panel;
      pen.globalAlpha = 0.85;
      pen.fill();
    }
    pen.globalAlpha = 0.12 + 0.88 * solid;
    pen.fillStyle = tone;
    pen.fill();
    pen.globalAlpha = state === "lost" || dropped ? 0.55 : 1;
    pen.strokeStyle = tone;
    pen.lineWidth = 1.5;
    if (state === "sending" && !dropped) pen.setLineDash([4, 4]);
    pen.stroke();
    pen.setLineDash([]);
    // A frame runs out from a square that was hit.
    if (won && age < 700 && !this.calm.matches) {
      const part = 1 - (1 - age / 700) ** 3;
      pen.globalAlpha = 1 - part;
      box(26 * part);
      pen.stroke();
    }
    pen.globalAlpha = 1;
    if (!won) this.caption(mark, width, height, text, at);
  }

  private looks({ column, row, state, opened, ended, sure, dropped }: Mark, at: number) {
    const { colours } = this;
    const gone = dropped ? within((at - dropped - TOLD_MS) / FADE) : sure ? within((at - Math.max(sure, ended! + 1000) - 1400) / 600) : 0;
    const won = state === "hit" || state === "won";
    const placed = opened ? within((at - opened) / 160) : state === "sending" ? 0 : 1;
    return {
      x: this.x(column * COLUMN * 1000),
      y: this.y((row + 1) * this.step),
      alpha: 1 - gone,
      won,
      tone: dropped ? colours.faint : won ? colours.win : state === "lost" ? colours.loss : state === "back" ? colours.faint : colours.mark,
      /** Goes from solid to outline as its column's sales end. */
      solid: won ? 1 : ended || dropped ? 0 : placed * (1 - within((this.now + this.lead - column * COLUMN * 1000) / FADE)),
    };
  }

  /** What a square of the player's says: the sum, and what it is. */
  private caption(mark: Mark, width: number, height: number, text: number, at: number) {
    const { stake, payout, state, dropped, why } = mark;
    const { pen, colours } = this;
    const { x, y, won, tone, solid } = this.looks(mark, at);
    const { sign } = this;
    const sum = dropped ? `${sign}${exactly(stake)}` : won ? `+${sign}${exactly(payout)}` : state === "lost" ? `−${sign}${stake.toFixed(2)}` : `${sign}${exactly(state === "back" ? stake : payout)}`;
    const words = dropped ? (why ?? "refused") : { sending: "sending", open: `for ${sign}${stake < 1 ? stake.toFixed(2) : stake}`, hit: "touched", won: "paid", lost: "missed", back: "returned" }[state];
    const hasWords = height > 3.2 * text;
    const size = Math.min(text, (width - 8) / (sum.length * 0.62));
    const left = x + (width - sum.length * this.figure(size)) / 2;
    const small = Math.min(Math.max(10, text * 0.72), (width - 9) / (words.length * 0.61));
    const say = (colour: string, much: number) => {
      if (!much) return;
      pen.globalAlpha = much;
      pen.fillStyle = colour;
      this.font(size, 600);
      pen.textAlign = "left";
      pen.textBaseline = "middle";
      pen.fillText(sum, left, y + height / 2 - (hasWords ? text * 0.5 : 0));
      if (!hasWords) return;
      this.font(small, 500);
      const across = words.length * this.figure(small);
      pen.fillText(words, x + (width - across) / 2, y + height / 2 + text * 0.75);
    };
    if (won) say(colours["on-mark"], 1);
    else say(colours["on-mark"], solid), say(tone, 1 - solid);
    pen.globalAlpha = 1;
  }

  /** Those of others on one square, in its corner. They stay when its sales end, and go when its column does. */
  private others(there: Other[], width: number, height: number, at: number) {
    const { column, row } = there[0]!;
    const { pen, colours } = this;
    const x = this.x(column * COLUMN * 1000);
    const y = this.y((row + 1) * this.step);
    const gone = within((this.now - (column + 1) * COLUMN * 1000) / 600);
    if (gone >= 1 || x + width < 0 || x > this.size.width || y > this.size.height || y + height < 0) return;
    const side = width < 60 ? 5 : 6;
    const inset = width < 60 ? 5 : 7;
    // In a low row more would run into the odds.
    const room = height < 52 ? 2 : SHOWN;
    for (let i = 0; i < Math.min(room, there.length); i++) {
      const one = there[i]!;
      const left = x + inset + i * (side + 3);
      pen.globalAlpha = within((at - one.at) / FADE) * (1 - gone);
      // Or it would be lost on a square that the player has too.
      pen.fillStyle = colours.panel;
      pen.fillRect(left - 1, y + inset - 1, side + 2, side + 2);
      pen.fillStyle = one.hit ? colours.win : one.colour;
      pen.fillRect(left, y + inset, side, side);
      const age = one.hit ? at - one.hit : 600;
      if (age < 600 && !this.calm.matches) {
        const out = 9 * (1 - (1 - age / 600) ** 3);
        pen.globalAlpha *= 1 - age / 600;
        pen.lineWidth = 1;
        pen.strokeStyle = colours.win;
        pen.strokeRect(left - out, y + inset - out, side + 2 * out, side + 2 * out);
      }
    }
    if (there.length > room && room === SHOWN) {
      this.font(8);
      pen.globalAlpha = 1 - gone;
      pen.textAlign = "left";
      pen.textBaseline = "middle";
      const more = `+${there.length - SHOWN}`;
      const left = x + inset + SHOWN * (side + 3);
      pen.fillStyle = colours.panel;
      pen.fillRect(left - 1, y + inset - 2, more.length * this.figure(8) + 2, side + 4);
      pen.fillStyle = colours.ink;
      pen.fillText(more, left, y + inset + side / 2 + 0.5);
    }
    pen.globalAlpha = 1;
  }
}

/** The fewest columns from one time below the board to the next that leave each its room. */
function spread(column: number, label: number) {
  return [2, 4, 6].find((every) => every * column > label + 24) ?? 12;
}
