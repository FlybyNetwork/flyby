import { COLUMN, COLUMNS, columnAt, exactly, type Heights, MOST_PAYOUT, leastFor, mostAsked, type Pair, STAKES } from "./market.ts";
import { landsAt, type Market, mostAt } from "./odds.ts";

/** Seconds of past price shown to the left of now. */
export const PAST = 14;
/** Rows asked for, which is more than any board shows. */
export const ROWS = 17;
/** About how many show. */
const SHOW = 9;
/** "$1 for $2.90" stands on one line if its letters are this high or higher, in pixels. */
const LEAST_LINE = 12;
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
export interface Tap {
  stake: number;
  /** By the odds that were shown, until it counts. */
  payout: number;
  /** When the session was heard to have it, in milliseconds. */
  came?: number;
  /** When the session answered that it has it, which may be known first. */
  taken?: number;
}

/** All that the player tapped on one square. */
export interface Mark {
  column: number;
  row: number;
  /** Of all taps on it, and what they pay together. */
  stake: number;
  payout: number;
  /** What counts of that already, and the taps that do not yet. */
  counts: Tap;
  waits: Tap[];
  /** "hit": the line touched it, and the session has yet to pay. */
  state: "sending" | "open" | "hit" | "won" | "lost" | "back";
  /** When the player tapped it first, and when they last put more on it. */
  sent?: number;
  added?: number;
  /** When the session was heard to have the last of those that wait. It is "sending" until one counts. */
  came?: number;
  /** When the last was heard to count. */
  opened?: number;
  /** What it showed until then. */
  was?: number;
  /** When this page last asked for what the keeper should have done. */
  urged?: number;
  /** When it took the look of its end, to fade it out. */
  ended?: number;
  /** When the session settled it. Until then it stays. */
  sure?: number;
  /** Of its last tap that counts: the odds the square showed, and those it counted at. */
  landed?: { seen: number; pays: number };
  /** When it turned out not to have been taken, to fade it out. */
  dropped?: number;
  /** What its square says then, or while it takes long. */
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

/** A column's rows, from `row` up, and what each of them pays. Its height is zero if it is not open. */
export interface Line {
  height: number;
  row: number;
  pays: number[];
}

/** The columns from `column` on. */
export interface Board {
  column: number;
  lines: Line[];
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

/** Why the contract would refuse a tap that asks for `least`, as far as this page knows: it closed, or `pays` too little now. */
export const refusedFor = (column: number, first: number, pays: number, least: number) =>
  column < first ? "ColumnClosed" : least > mostAsked(pays) ? "OddsMoved" : undefined;

/** Undefined for a square that a board says nothing of, and zero for one that is not on sale. */
function saysOf(board: Board | undefined, column: number, row: number) {
  const line = board?.lines[column - board.column];
  return line?.height ? line.pays[row - line.row] : undefined;
}

/** The board with the odds of a newer price, by the contract's rules. A square that has just gone above the most shows the
 * most, as a tap on it counts at that. */
export const renewed = ({ column, lines }: Board, market: Market, now: number, pair: Pair): Board => ({
  column,
  lines: lines.map((line, i) => {
    const wait = (column + i) * COLUMN * 1000 - now;
    if (wait <= 0 || !line.pays.some(Boolean)) return line;
    const rows = { ...pair, row: BigInt(line.height) };
    const most = mostAt(wait, pair.most);
    const pays = line.pays.map((had, j) => {
      const now = landsAt(market, column + i, wait, line.row + j, rows);
      return now <= most ? now : had && most;
    });
    return { ...line, pays };
  }),
});

export const payAt = (board: Board | undefined, column: number, row: number) => saysOf(board, column, row) ?? 0;

export const isSelling = (board: Board) => board.lines.some(({ pays }) => pays.some(Boolean));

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

/** Milliseconds for which a price of a second that is over may still be on its way. */
const LATE = 250;

type Point = Scene["prices"][number];

/** The line through these prices until `now`, in pieces, as the contract counts them second by second. The price in force as a second
 * starts belongs to it too, if one comes in it. A second in which none came has no line. */
export function piecesOf(prices: Point[], now: number) {
  const last = prices.at(-1)!;
  /** The end of the second after that price. */
  const end = (Math.floor(last.at / 1000) + 2) * 1000 - 1;
  const pieces: Point[][] = [];
  let before: Point | undefined;
  for (const point of now < end + LATE ? [...prices, { at: Math.max(last.at, Math.min(now, end)), price: last.price }] : prices) {
    const second = Math.floor(point.at / 1000);
    const passed = before && second - Math.floor(before.at / 1000);
    if (passed !== 0) {
      if (before) pieces.at(-1)!.push({ at: Math.floor(before.at / 1000) * 1000 + 999, price: before.price });
      if (passed === 1) pieces.at(-1)!.push({ at: second * 1000, price: before!.price });
      else pieces.push([]);
    }
    pieces.at(-1)!.push(before = point);
  }
  if (now >= end + LATE) pieces.at(-1)!.push({ at: end - 1000, price: last.price });
  return pieces;
}

/** This price, or the nearest that the piece has in the column at `ms`: a smoothed line must not touch what the prices didn't. */
function inColumn(piece: Point[], ms: number, price: number) {
  const its = piece.filter(({ at }) => columnAt(at) === columnAt(ms)).map((point) => point.price);
  return its.length ? Math.min(Math.max(...its), Math.max(Math.min(...its), price)) : piece.at(-1)!.price;
}

/** Milliseconds in which the tip of the line goes most of the way over a tick of the price. */
const EASE = 250;

/** Where the tip of the line is `passed` milliseconds later. It smooths ticks to and fro, and is quick over what is much of a row.
 * It is always between prices that were there, so that it touches no square that the price did not. */
export function eased(tip: number, price: number, row: number, passed: number) {
  const gap = price - tip;
  return tip + gap * (1 - Math.exp((-passed / EASE) * (1 + (10 * Math.abs(gap)) / row)));
}

const NAMES = ["paper", "ink", "faint", "rule", "edge", "mark", "on-mark", "far", "win", "loss", "panel", "cell", "cell-high"] as const;
type Name = (typeof NAMES)[number];
/** Shades between a square that hardly ever wins and one that mostly does. */
const SHADES = 24;
/** What fades does so in this many milliseconds. */
const FADE = 260;
/** A tap that was not taken says so this long. */
const TOLD_MS = 1300;
/** How long the sum on a square takes to get to what the tap landed at, and a square stays lit. */
const COUNTS_MS = 400;
const FLASH_MS = 900;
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
/** How much of a long shot a square is: nothing at 10 times the stake, all of it at 100. */
const farOf = (pays: number) => within(Math.log10(Math.max(pays, 1) / 1000));
/** What a longer break shows: every square, all alike and without its odds. */
const EMPTY: Board = { column: 0, lines: Array<Line>(COLUMNS).fill({ height: 1, row: 0, pays: Array<number>(ROWS).fill(800) }) };
/** Milliseconds in which the board gets most of the way to another scale. */
const ZOOM = 350;

export class Chart {
  private canvas: HTMLCanvasElement;
  /** The lowest rows of all columns on sale, in dollars, so that no square is too low for a finger. */
  private row: number;
  /** Dollars in the height of a square: `row`, or on its way to that. */
  private step: number;
  private heights: Heights;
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
  /** When squares lit up. */
  private flashes = new Map<string, number>();
  /** Width of one figure in a font of one pixel, once it is known. */
  private wide = 0;

  /** `tapped` gets the odds that were on the square, or read out: the player goes by those, and not by what they are now.
   * `leastOf` gives the least that the player takes instead. */
  constructor(canvas: HTMLCanvasElement, { row, digits }: Pair, heights: Heights, tapped: (column: number, row: number, seen: number) => void, leastOf = (seen: number) => leastFor(seen)) {
    this.canvas = canvas;
    this.heights = heights;
    this.row = this.step = Number(row) / 1e8;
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
      const at = this.aimed ?? { column: first, row: Math.floor(this.view.middle / this.high(first)) };
      if (move) {
        const column = Math.min(columnAt(this.now) + COLUMNS, Math.max(first, at.column + move[0]!));
        const high = this.high(column);
        // Beside it, by the price in its middle, as the rows there may be of another height.
        const row = Math.floor(((at.row + 0.5) * this.high(at.column)) / high) + move[1]!;
        const [middle, half] = [this.view.middle / high, (this.rows * this.step) / high / 2];
        this.aim = { column, row: Math.min(Math.floor(middle + half), Math.max(Math.floor(middle - half), 0, row)) };
      } else if (this.aim && (e.key === "Enter" || e.key === " ")) {
        // A held key must not go on buying as the squares move past.
        // Nor may a press buy another column than the one read out, whose sales have ended meanwhile.
        // Nor at odds that the contract would refuse by those that were read out, or that never were.
        const pays = payAt(this.board, at.column, at.row);
        if (this.aim.column !== at.column || leastOf(this.told) > mostAsked(pays) || (!this.told && pays)) (this.aim = at), (this.pushed = true);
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
    return `$${this.label(row * this.high(column))}, ${ahead} ${ahead === 1 ? "column" : "columns"} ahead: ${says}.`;
  }

  /** Lights up the odds of a square, as a tap on it did not count at those before. It `pays` this now, which the player is told. */
  flash(column: number, row: number, pays: number) {
    if (this.aimed?.column === column && this.aimed.row === row) this.told = pays;
    this.flashes.set(`${column}/${row}`, performance.now());
  }

  private isOnSale(column: number) {
    return column >= firstOnSale(this.now, this.lead);
  }

  /** The middle of a square, from the canvas's corner. */
  middleOf(column: number, row: number) {
    return { x: this.x((column + 0.5) * COLUMN * 1000), y: this.y((row + 0.5) * this.high(column)) };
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
    const column = Math.floor((x - this.x(0)) / this.size.squares.width);
    return {
      column,
      row: Math.floor(this.priceAt(y) / this.high(column)),
    };
  }

  private priceAt(y: number) {
    return ((this.y(0) - y) / this.size.squares.height) * this.step;
  }

  /** The height of a column's rows in dollars, and below in pixels. */
  private high(column: number) {
    return this.heights.at(column) / 1e8;
  }

  private tall(column: number) {
    return (this.size.squares.height * this.high(column)) / this.step;
  }

  private payUnder({ x, y }: { x: number; y: number }) {
    const { column, row } = this.boxAt(x, y);
    return column < firstOnSale(this.now, this.lead) ? 0 : payAt(this.board, column, row);
  }

  /** The price at the tip of the line as it was drawn last. */
  get shown() {
    return this.tip;
  }

  /** A price where a row begins. */
  private label(price: number) {
    return this.rowFormat.format(price);
  }

  /** The price that the board is around, in the feed's units. */
  get middle() {
    return Math.max(0, Math.round(this.view.middle * 1e8));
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
    const opens = firstOnSale(now, lead);
    this.row = Math.min(...Array.from({ length: Math.max(1, columnAt(now) + COLUMNS + 1 - opens) }, (_, i) => this.high(opens + i)));
    const isThere = passed > 250 || !this.cells.size || Math.abs(this.step / this.row - 1) < 0.002;
    this.step = isThere ? this.row : this.row + (this.step - this.row) * Math.exp(-passed / ZOOM);
    const pieces = piecesOf(prices, now);
    this.tip = passed > 250 || this.calm.matches ? last.price : inColumn(pieces.at(-1)!, now, eased(this.tip, last.price, this.step, passed));
    follow(this.view, this.tip, this.rows * this.step, passed / 1000);
    const { label, tagged } = this.priced(this.tip);
    const { width, height, small, squares } = this.size;
    const { width: columnWidth, height: rowHeight } = squares;
    const [first, end] = [this.boxAt(0, 0).column, this.boxAt(width, 0).column];
    /** Unlike the squares the line moves by parts of a pixel, and now stays where it is. */
    const when = (ms: number) => squares.now + ((ms - now) / 1000 / COLUMN) * columnWidth;
    const tip = { x: squares.now, y: this.y(this.tip) };
    const gate = when(now + lead);

    pen.save();
    pen.beginPath();
    pen.rect(0, 0, width, height);
    pen.clip();
    this.grid(first, end, tip.x, this.x(opens * COLUMN * 1000), width, height);
    // In half pixels: a size that is new in every frame has all its letters made again.
    const text = Math.round(2 * Math.max(11, Math.min(16, columnWidth / 7.4, rowHeight / 3))) / 2;
    this.squares(end, columnWidth, text, width, step, marked, mine, at, stake, back);
    this.closing(tip.x, gate, height);
    if (back !== undefined) this.countdown(back, (gate + width) / 2, height);
    this.hint(hint, last.price, columnWidth, text, at);
    for (const mark of mine) this.mark(mark, columnWidth, this.tall(mark.column), text, at);
    for (const there of others) this.others(there, columnWidth, this.tall(there[0]!.column), at);
    this.fade(width, height);

    pen.lineWidth = small ? 2 : 2.5;
    pen.lineJoin = "round";
    const trail = pen.createLinearGradient(0, 0, tip.x, 0);
    trail.addColorStop(0, `${colours.ink}30`);
    trail.addColorStop(0.7, colours.ink);
    pen.strokeStyle = trail;
    pen.beginPath();
    for (const piece of pieces) for (const [i, { at, price }] of piece.entries()) {
      // The newest come from the tip to where they were.
      const part = within((now - at) / (2 * EASE));
      pen[i ? "lineTo" : "moveTo"](when(at), this.y(part < 1 ? inColumn(piece, at, this.tip + (price - this.tip) * part) : price));
    }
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
    for (const mark of mine) if (mark.state === "hit" || mark.state === "won") this.whole(mark, columnWidth, this.tall(mark.column), at, () => this.caption(mark, columnWidth, this.tall(mark.column), text, at));
    pen.restore();
    this.scales(first, end, label, tagged, tip.y, tip.x, gate);
  }

  /** Whole behind the line, and gone where the squares begin. */
  private grid(first: number, end: number, from: number, to: number, width: number, height: number) {
    const { pen, colours } = this;
    const fade = pen.createLinearGradient(from, 0, Math.max(from + 1, to), 0);
    fade.addColorStop(0, colours.rule);
    fade.addColorStop(1, `${colours.rule}00`);
    pen.lineWidth = 1;
    pen.strokeStyle = fade;
    pen.beginPath();
    for (let c = first; c <= end; c++) {
      const x = Math.round(this.x(c * COLUMN * 1000)) + 0.5;
      if (x >= to) break;
      pen.moveTo(x, 0);
      pen.lineTo(x, height);
    }
    for (const price of this.levels(height)) {
      const y = Math.round(this.y(price)) + 0.5;
      pen.moveTo(0, y);
      pen.lineTo(Math.min(width, to), y);
    }
    pen.stroke();
  }

  /** The prices between the lowest rows, as far as they show. */
  private levels(height: number) {
    const [low, top] = [Math.floor(this.priceAt(height) / this.row), Math.floor(this.priceAt(0) / this.row) + 1];
    return Array.from({ length: top - low + 1 }, (_, i) => (low + i) * this.row);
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
  private hint(on: boolean | undefined, price: number, width: number, text: number, at: number) {
    const { pen, colours, now, lead } = this;
    if (!on || this.hover || this.aim) return;
    const next = firstOnSale(now, lead);
    const level = (column: number) => Math.floor(price / this.high(column));
    if (!this.hinted || this.hinted.column < next || Math.abs(this.hinted.row - level(this.hinted.column)) > 1) this.hinted = { column: next + 1, row: level(next + 1) };
    const { column, row } = this.hinted;
    if (!payAt(this.board, column, row)) return;
    const x = this.x(column * COLUMN * 1000);
    const [y, height] = [this.y((row + 1) * this.high(column)), this.tall(column)];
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
    end: number, columnWidth: number, text: number, width: number, step: number,
    marked: Scene["marked"], mine: Mark[], at: number, stake?: number, back?: number,
  ) {
    const { pen, colours, board, now } = this;
    // Before a longer break the squares go column by column. During it, all of them show where they will be.
    if (back !== undefined) this.sold = EMPTY;
    else if (board && isSelling(board)) this.sold = board;
    const { sold } = this;
    const shut = sold && sold !== board ? sold : undefined;
    this.grey = within(this.grey + (shut ? step : -step));
    const opens = firstOnSale(now, this.lead);
    const next = columnAt(now) + 1;
    for (const cell of this.cells.values()) cell.shown -= step;
    const { height } = this.size;
    for (let c = opens; c <= end; c++) {
      const high = this.high(c);
      // Around the price now, wherever it was when these were sold.
      const lowest = Math.floor(this.view.middle / high) + 1 - (ROWS >> 1);
      for (let r = Math.floor(this.priceAt(height) / high); r <= this.priceAt(0) / high; r++) {
        const pays = shut ? shut.lines[c - next]?.pays[r - lowest] ?? 0 : saysOf(board, c, r) ?? 0;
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
    const picked = over && (this.aimed || (over.column >= opens && !shut && payAt(board, over.column, over.row)));
    /** Room for what a tap would pay below the odds. */
    const tall = over ? this.tall(over.column) : 0;
    const says = picked && !marked(over.column, over.row) && stake && tall > 4.4 * text && payAt(board, over.column, over.row);
    const seen: [Cell, number, number, number, number][] = [];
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
      const [y, rowHeight] = [this.y((cell.row + 1) * this.high(cell.column)), this.tall(cell.column)];
      if (y > height || y + rowHeight < 0) continue;
      const heat = Math.round((cell.pays && within(1.15 * Math.sqrt(100 / cell.pays) - 0.2)) * (1 - 0.7 * this.grey) * SHADES);
      seen.push([cell, x, y, heat, rowHeight]);
      pen.globalAlpha = cell.shown * (cell.pays ? 1 : 0.6);
      pen.fillStyle = this.shades[picked && isOver(cell.column, cell.row) ? SHADES : heat]!;
      pen.beginPath();
      pen.roundRect(x + 1, y + 1, columnWidth - 2, rowHeight - 2, 3);
      pen.fill();
      const far = farOf(cell.pays);
      if (far) {
        pen.globalAlpha = cell.shown * (0.25 + 0.75 * far) * (1 - this.grey);
        pen.strokeStyle = colours.far;
        pen.lineWidth = 1 + far;
        pen.stroke();
      }
      const flash = 1 - within((at - (this.flashes.get(key) ?? -FLASH_MS)) / FLASH_MS);
      if (!flash) this.flashes.delete(key);
      else {
        pen.globalAlpha = 0.5 * flash;
        pen.fillStyle = colours.mark;
        pen.fill();
      }
    }
    pen.globalAlpha = 1;
    pen.strokeStyle = colours.mark;
    if (picked) this.corners(this.x(over.column * COLUMN * 1000), this.y((over.row + 1) * this.high(over.column)), columnWidth, tall);
    pen.fillStyle = colours.mark;
    if (says) this.under((stake * says) / 100 > MOST_PAYOUT ? "max" : `${this.sign}${exactly((stake * says) / 100)}`, this.x(over.column * COLUMN * 1000), this.y((over.row + 1) * this.high(over.column)), columnWidth, tall, text);
    this.font(text);
    pen.textAlign = "left";
    pen.textBaseline = "middle";
    for (const sign of [false, true]) {
      if (sign) pen.fillStyle = colours.faint;
      for (const [cell, x, y, heat, rowHeight] of seen) {
        if (sign && !cell.pays) continue;
        const from = x + (columnWidth - (cell.label.length + (cell.pays ? 1 : 0)) * figure) / 2;
        const middle = y + rowHeight / 2;
        // Rather gone than cut off at the edge.
        const alpha = cell.shown * within((middle - 6) / 8) * within((height - 6 - middle) / 8) * within((width - from - (cell.label.length + 1) * figure) / 14) * (1 - 0.7 * this.grey) * (sold === EMPTY ? 0 : 1) * (sign ? 0.8 : cell.pays ? 1 : 0.5);
        if (alpha <= 0) continue;
        pen.globalAlpha = alpha;
        if (!sign) pen.fillStyle = picked && isOver(cell.column, cell.row) ? colours.ink : farOf(cell.pays) ? colours.far : this.inks[heat]!;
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
  private scales(first: number, end: number, label: string, tagged: number, tip: number, from: number, gate: number) {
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
    for (const price of this.levels(height)) {
      const y = this.y(price);
      const alpha = within((y - 6) / 8) * within((height - 6 - y) / 8) * within((Math.abs(y - now) - 17) / 6) * (Math.round(price / this.row) % 2 ? odd : 1);
      if (alpha <= 0) continue;
      pen.globalAlpha = alpha;
      pen.fillText(this.label(price), width + 8, y);
    }
    const every = spread(this.x(COLUMN * 1000) - this.x(0), 9 * this.figure(size));
    for (let c = Math.floor(first / every) * every; c <= end; c += every) {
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

  /** One of the player's own: solid from the tap on, and an outline when its column goes off sale, that lets the line be seen coming. */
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
    pen.stroke();
    // A frame runs out from a square that was hit, and more of them, further, from a long shot.
    const far = farOf((100 * mark.payout) / mark.stake);
    for (let i = 0; won && !this.calm.matches && i < 1 + Math.ceil(3 * far); i++) {
      const part = 1 - (1 - within((age - 160 * i) / (700 + 500 * far))) ** 3;
      if (!part || part === 1) continue;
      pen.globalAlpha = 1 - part;
      pen.strokeStyle = far && i % 2 ? colours.far : tone;
      box((26 + 60 * far) * part);
      pen.stroke();
    }
    // One more tap on it.
    const added = mark.added && !won ? at - mark.added : FADE;
    if (added < FADE && !this.calm.matches) {
      pen.globalAlpha = 1 - added / FADE;
      box((8 * added) / FADE);
      pen.stroke();
    }
    pen.globalAlpha = 1;
    if (!won) this.caption(mark, width, height, text, at);
  }

  private looks({ column, row, state, sent, came, opened, ended, sure, dropped }: Mark, at: number) {
    const { colours } = this;
    const gone = dropped ? within((at - dropped - TOLD_MS) / FADE) : sure ? within((at - Math.max(sure, ended! + 1000) - 1400) / 600) : 0;
    const won = state === "hit" || state === "won";
    const from = sent ?? came ?? opened;
    const placed = from ? within((at - from) / 160) : 1;
    return {
      x: this.x(column * COLUMN * 1000),
      y: this.y((row + 1) * this.high(column)),
      alpha: 1 - gone,
      won,
      tone: dropped ? colours.faint : won ? colours.win : state === "lost" ? colours.loss : state === "back" ? colours.faint : colours.mark,
      /** Goes from solid to outline as its column's sales end. */
      solid: won ? 1 : ended || dropped ? 0 : placed * (1 - within((this.now + this.lead - column * COLUMN * 1000) / FADE)),
    };
  }

  /** What a square of the player's says: "$1 for $2.90" and what one more tap on it pays now, or how it ended. */
  private caption(mark: Mark, width: number, height: number, text: number, at: number) {
    const { column, row, stake, state, dropped, why, opened } = mark;
    // The odds may have moved until it landed, and the sum goes there.
    const part = opened && !this.calm.matches ? 1 - (1 - within((at - opened) / COUNTS_MS)) ** 3 : 1;
    const payout = part < 1 ? Math.round(100 * (mark.was! + (mark.payout - mark.was!) * part)) / 100 : mark.payout;
    const isUp = state === "open" && mark.payout - (mark.was ?? mark.payout) > 0.001 && at - opened! < 2 * COUNTS_MS;
    const { pen, colours } = this;
    const { x, y, won, tone, solid } = this.looks(mark, at);
    const { sign } = this;
    const sum = dropped ? `${sign}${exactly(stake)}` : won ? `+${sign}${exactly(payout)}` : state === "lost" ? `−${sign}${stake.toFixed(2)}` : `${sign}${exactly(state === "back" ? stake : payout)}`;
    const isRunning = !dropped && (state === "sending" || state === "open");
    const costs = isRunning ? `${sign}${stake % 1 ? stake.toFixed(2) : stake} for ` : "";
    // What one more tap on it pays, while there is room for one.
    const now = this.isOnSale(column) ? payAt(this.board, column, row) : 0;
    const isFull = sign && mark.payout + (Math.min(...STAKES) * Math.max(now, 105)) / 100 > MOST_PAYOUT;
    const more = isFull ? "max" : now ? `now: ${(now / 100).toFixed(2)}×` : "";
    const sized = (words: string, sides = 12) => (width - sides) / (words.length * 0.62);
    // The size goes by where the sum ends, so that it holds while that counts.
    const whole = Math.min(text, sized(costs + sum), sized(`${costs}${sign}${exactly(mark.payout)}`));
    const isOneLine = !!costs && whole >= Math.min(text, LEAST_LINE);
    const words = dropped ? (why ?? "refused") : { sending: why ?? (isOneLine ? more : costs.trim()), open: isOneLine ? more : costs.trim(), hit: "touched", won: "paid", lost: "missed", back: "returned" }[state];
    const hasWords = !!words && height > 3.2 * text;
    // What it cost stands above what it pays, and all else below.
    const isAbove = words === costs.trim();
    const size = isOneLine ? whole : Math.min(text, sized(sum, 8));
    const small = Math.min(Math.max(10, text * 0.72), (width - 9) / (words.length * 0.61));
    const middle = y + height / 2;
    const before = isOneLine ? costs : "";
    const left = x + (width - (before + sum).length * this.figure(size)) / 2;
    const say = (colour: string, much: number) => {
      if (!much) return;
      pen.globalAlpha = much;
      pen.fillStyle = colour;
      pen.textAlign = "left";
      pen.textBaseline = "middle";
      const line = middle + (hasWords ? text * (isAbove ? 0.5 : -0.5) : 0);
      this.font(size, 600);
      pen.fillText(sum, left + before.length * this.figure(size), line);
      if (before) {
        this.font(size, 500);
        pen.globalAlpha = much * 0.85;
        pen.fillText(before, left, line);
        pen.globalAlpha = much;
      }
      if (!hasWords) return;
      this.font(small, 500);
      const across = words.length * this.figure(small);
      pen.fillText(words, x + (width - across) / 2, middle + text * (isAbove ? -0.75 : 0.75));
    };
    if (won) say(colours["on-mark"], 1);
    else say(isUp ? colours.win : colours["on-mark"], solid), say(isUp ? colours.win : tone, 1 - solid);
    pen.globalAlpha = 1;
  }

  /** Those of others on one square, in its corner. They stay when its sales end, and go when its column does. */
  private others(there: Other[], width: number, height: number, at: number) {
    const { column, row } = there[0]!;
    const { pen, colours } = this;
    const x = this.x(column * COLUMN * 1000);
    const y = this.y((row + 1) * this.high(column));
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
