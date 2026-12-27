import { COLUMN, COLUMNS, columnAt, exactly, type Pair } from "./market.ts";

/** Seconds of past price shown to the left of now. */
export const PAST = 14;
/** Rows asked for, all of which show while the price runs. Fewer do in a calm market, so that it still moves. */
export const ROWS = 17;
const FEWEST = 7;
/** Pixels that a row keeps, if that leaves the fewest. */
const LOWEST = 24;
/** A square that pays more than this many hundredths does not have to be in view. */
const FAR = 1000;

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
}

/** The first column still on sale that many milliseconds before it starts. */
export const firstOnSale = (now: number, lead: number) => Math.ceil((now + lead) / 1000 / COLUMN);

export function payAt(board: Board | undefined, column: number, row: number) {
  if (!board || row < board.row || row >= board.row + ROWS) return 0;
  if (column < board.column || column >= board.column + COLUMNS) return 0;
  return board.pays[(column - board.column) * ROWS + row - board.row] ?? 0;
}

/** A stake on a chip too small for a dollar sign. */
export const onChip = (stake: number) => (stake < 1 ? String(stake).slice(1) : String(stake));

/** Rows needed to show the line, the player's squares and those with a fair chance, with the price `middle` in the centre. Prices count in rows. */
export function rowsFor(middle: number, line: number[], board: Board | undefined, marks: Iterable<{ row: number }>) {
  let far = 0;
  const reach = (row: number) => (far = Math.max(far, Math.abs(row + 0.5 - middle) + 0.5));
  for (const at of line) far = Math.max(far, Math.abs(at - middle));
  board?.pays.forEach((pays, i) => pays && pays <= FAR && reach(board.row + (i % ROWS)));
  for (const { row } of marks) reach(row);
  return Math.min(ROWS, Math.max(FEWEST, 2 * far));
}

const NAMES = ["ink", "faint", "rule", "mark", "on-mark", "win", "loss", "panel", "cell", "cell-high"] as const;
type Name = (typeof NAMES)[number];
/** Shades between a square that hardly ever wins and one that mostly does. */
const SHADES = 24;
/** What fades does so in this many milliseconds. */
const FADE = 260;
const FONT = '"Martian Mono Variable", monospace';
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
  pays: number;
  label: string;
  /** How much of it shows, from 0 to 1. */
  shown: number;
}

export class Chart {
  private canvas: HTMLCanvasElement;
  /** Row height in dollars. */
  private step: number;
  private digits: number;
  private pen: CanvasRenderingContext2D;
  private middle = 0;
  private rows = ROWS;
  private goal = 0;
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
  /** Width of one figure in a font of one pixel, once it is known. */
  private wide = 0;

  constructor(canvas: HTMLCanvasElement, { row, digits }: Pair, tapped: (column: number, row: number) => void) {
    this.canvas = canvas;
    this.step = Number(row) / 1e8;
    this.digits = digits;
    this.pen = canvas.getContext("2d")!;
    const style = getComputedStyle(canvas);
    this.colours = Object.fromEntries(NAMES.map((name) => [name, style.getPropertyValue(`--${name}`).trim()])) as Record<Name, string>;
    this.shades = Array.from({ length: SHADES + 1 }, (_, i) => mix(this.colours.cell, this.colours["cell-high"], i / SHADES));
    // Read once here and not in each frame, where it would have the browser lay the page out.
    new ResizeObserver(() => {
      this.box = { width: canvas.clientWidth, height: canvas.clientHeight };
    }).observe(canvas);
    this.box = { width: canvas.clientWidth, height: canvas.clientHeight };
    void document.fonts.load(`300 12px ${FONT}`).then(() => (this.wide = 0));
    // Unlike "pointerdown", never a right-click, a swipe or a pinch.
    canvas.addEventListener("click", (e) => {
      if (!this.isOnBoard(e.offsetX, e.offsetY)) return;
      const { column, row } = this.boxAt(e.offsetX, e.offsetY);
      tapped(column, row);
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
      const at = this.aimed ?? { column: first, row: Math.floor(this.middle / this.step) };
      if (move) {
        this.aim = {
          column: Math.min(columnAt(this.now) + COLUMNS, Math.max(first, at.column + move[0]!)),
          row: Math.min(Math.floor(this.middle / this.step + this.rows / 2), Math.max(Math.floor(this.middle / this.step - this.rows / 2), this.bottom, at.row + move[1]!)),
        };
      } else if (this.aim && (e.key === "Enter" || e.key === " ")) {
        // A held key must not go on buying as the squares move past.
        // Nor may a press buy another column than the one read out, whose sales have ended meanwhile.
        // Nor at odds far from those that were read out.
        const change = payAt(this.board, at.column, at.row) / this.told;
        if (this.aim.column !== at.column || change < 0.9 || change > 1.1) (this.aim = at), (this.pushed = true);
        else if (!e.repeat) tapped(at.column, at.row);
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
    return `$${this.label(row)}, ${column - columnAt(this.now)} columns ahead: ${says}.`;
  }

  /** The middle of a square, from the canvas's corner. */
  middleOf(column: number, row: number) {
    return { x: this.x((column + 0.5) * COLUMN * 1000), y: this.y((row + 0.5) * this.step) };
  }

  /** What is left for the squares once the prices to their right and the times below have their place. */
  private get size() {
    const { width: all, height: tall } = this.box;
    const small = all < 640;
    const [width, height] = [all - Math.max(small ? 54 : 76, this.tag), tall - (small ? 20 : 26)];
    // Narrow screens show fewer seconds, so a square stays big enough to tap, but no less of what is on sale.
    const future = small ? 21 + Math.min(10, this.lead / 1000) : COLUMNS * COLUMN;
    const past = small ? 5 : PAST;
    return { width, height, second: width / (past + future), past, small };
  }

  private isOnBoard(x: number, y: number) {
    const { width, height } = this.size;
    return x < width && y < height;
  }

  private x(ms: number) {
    const { second, past } = this.size;
    return (past + (ms - this.now) / 1000) * second;
  }

  private y(price: number) {
    const { height } = this.size;
    return height / 2 - ((price - this.middle) / this.step) * (height / this.rows);
  }

  private boxAt(x: number, y: number) {
    const { height, second, past } = this.size;
    const ms = this.now + (x / second - past) * 1000;
    const price = this.middle + ((height / 2 - y) / (height / this.rows)) * this.step;
    return { column: Math.floor(ms / 1000 / COLUMN), row: Math.floor(price / this.step) };
  }

  private payUnder({ x, y }: { x: number; y: number }) {
    const { column, row } = this.boxAt(x, y);
    return column < firstOnSale(this.now, this.lead) ? 0 : payAt(this.board, column, row);
  }

  /** The lowest price of a row, in dollars. */
  label(row: number) {
    return (row * this.step).toLocaleString("en-US", { minimumFractionDigits: this.step < 1 ? 5 : 0, maximumFractionDigits: 8 });
  }

  /** The lowest row to ask for. */
  get bottom() {
    return Math.floor(this.middle / this.step - ROWS / 2) + 1;
  }

  private font(size: number, weight = 300) {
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

  draw({ now, prices, board, marked, marks, lead, others = [] }: Scene) {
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
    if (!last) return;
    this.now = now;
    this.middle = this.middle && Math.abs(last.price - this.middle) < 20 * this.step
      ? this.middle + (last.price - this.middle) * 0.04
      : last.price;

    const at = performance.now();
    /** How far a fade goes in this frame. */
    const step = Math.min(1, (at - this.drawn) / FADE);
    this.drawn = at;
    const { width, height, second, past } = this.size;
    const mine = [...marks];
    const start = now - past * 1000;
    const wanted = rowsFor(this.middle / this.step, prices.filter(({ at }) => at >= start).map(({ price }) => price / this.step), board, this.aimed ? [...mine, this.aimed] : mine);
    // On a low screen the far squares go, not the room for a finger.
    const rows = Math.min(wanted, Math.max(FEWEST, height / LOWEST));
    if (!this.goal) this.rows = this.goal = rows;
    // Squares under a finger should not grow and shrink with every price.
    else if (rows > this.goal || rows < this.goal - 2) this.goal = rows;
    this.rows += (this.goal - this.rows) * (this.goal > this.rows ? 0.04 : 0.015);

    const rowHeight = height / this.rows;
    const columnWidth = second * COLUMN;
    const first = this.boxAt(0, height);
    const end = this.boxAt(width, 0);
    const tip = { x: this.x(now), y: this.y(last.price) };

    pen.save();
    pen.beginPath();
    pen.rect(0, 0, width, height);
    pen.clip();
    this.grid(first, end, tip.x, this.x(firstOnSale(now, lead) * COLUMN * 1000), width, height);
    pen.setLineDash([2, 5]);
    pen.lineWidth = 1;
    pen.strokeStyle = colours.faint;
    pen.beginPath();
    pen.moveTo(tip.x, 0);
    pen.lineTo(tip.x, height);
    pen.stroke();
    pen.setLineDash([]);
    const text = Math.max(9.5, Math.min(12.5, columnWidth / 8, rowHeight / 2.6));
    this.squares(first, end, columnWidth, rowHeight, text, width, step, marked);
    for (const mark of mine) this.mark(mark, columnWidth, rowHeight, text, at);
    for (const there of others) this.others(there, columnWidth, rowHeight, at);

    pen.lineWidth = 2;
    pen.lineJoin = "round";
    pen.strokeStyle = colours.ink;
    pen.beginPath();
    for (const { at, price } of prices) pen.lineTo(this.x(at), this.y(price));
    pen.lineTo(tip.x, tip.y);
    pen.stroke();
    pen.fillStyle = colours.ink;
    pen.beginPath();
    pen.arc(tip.x, tip.y, 4, 0, 7);
    pen.fill();
    pen.restore();
    this.scales(first, end, last.price, tip.y);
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

  /** What is on sale, each square in the shade of its chance. One that is not any more fades. */
  private squares(
    first: { row: number }, end: { column: number; row: number },
    columnWidth: number, rowHeight: number, text: number, width: number, step: number,
    marked: Scene["marked"],
  ) {
    const { pen, colours, board, now } = this;
    if (board?.pays.some(Boolean)) this.sold = board;
    const { sold, bottom } = this;
    const shut = sold && sold !== board ? sold : undefined;
    this.grey = within(this.grey + (shut ? step : -step));
    const opens = firstOnSale(now, this.lead);
    const next = columnAt(now) + 1;
    for (const cell of this.cells.values()) cell.shown -= step;
    for (let c = opens; c <= end.column; c++) {
      for (let r = first.row; r <= end.row; r++) {
        const pays = shut ? payAt(shut, c - next + shut.column, r - bottom + shut.row) : payAt(board, c, r);
        if (!pays) continue;
        const key = `${c}/${r}`;
        let cell = this.cells.get(key);
        if (!cell) this.cells.set(key, (cell = { column: c, row: r, pays: 0, label: "", shown: 0 }));
        if (cell.pays !== pays) Object.assign(cell, { pays, label: (pays / 100).toFixed(2) });
        cell.shown = Math.min(1, cell.shown + 2 * step);
      }
    }
    const over = this.aimed ?? (this.hover && this.boxAt(this.hover.x, this.hover.y));
    const figure = this.figure(text);
    this.font(text);
    pen.textAlign = "left";
    pen.textBaseline = "middle";
    const seen: [Cell, number, number][] = [];
    for (const [key, cell] of this.cells) {
      if (cell.shown <= 0) {
        this.cells.delete(key);
        continue;
      }
      if (marked(cell.column, cell.row)) continue;
      const x = this.x(cell.column * COLUMN * 1000);
      const y = this.y((cell.row + 1) * this.step);
      if (y > this.size.height || y + rowHeight < 0) continue;
      seen.push([cell, x, y]);
      pen.globalAlpha = cell.shown;
      pen.fillStyle = this.shades[Math.round(within(1.15 * Math.sqrt(100 / cell.pays) - 0.2) * (1 - 0.7 * this.grey) * SHADES)]!;
      pen.fillRect(x + 1, y + 1, columnWidth - 2, rowHeight - 2);
    }
    pen.globalAlpha = 1;
    if (over && (this.aimed || (over.column >= opens && !shut && payAt(board, over.column, over.row) && !marked(over.column, over.row)))) {
      pen.strokeStyle = colours.mark;
      pen.lineWidth = 1.5;
      pen.strokeRect(this.x(over.column * COLUMN * 1000) + 1.75, this.y((over.row + 1) * this.step) + 1.75, columnWidth - 3.5, rowHeight - 3.5);
    }
    for (const sign of [false, true]) {
      pen.fillStyle = sign ? colours.faint : colours.ink;
      for (const [cell, x, y] of seen) {
        const from = x + (columnWidth - (cell.label.length + 1) * figure) / 2;
        const middle = y + rowHeight / 2;
        // Rather gone than cut off at the edge.
        const alpha = cell.shown * within((middle - 6) / 8) * within((this.size.height - 6 - middle) / 8) * within((width - from - (cell.label.length + 1) * figure) / 14) * (1 - 0.7 * this.grey) * (sign ? 0.8 : 1);
        if (alpha <= 0) continue;
        pen.globalAlpha = alpha;
        pen.fillText(sign ? "×" : cell.label, sign ? from + cell.label.length * figure : from, middle);
      }
    }
    pen.globalAlpha = 1;
  }

  /** Prices to the right of the squares, times below them. */
  private scales(first: { column: number; row: number }, end: { column: number; row: number }, price: number, tip: number) {
    const { pen, colours } = this;
    const { width, height, small } = this.size;
    const size = small ? 9 : 10;
    const label = price.toLocaleString("en-US", small && this.step >= 1 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: this.digits, maximumFractionDigits: this.digits });
    const tagged = Math.ceil(label.length * this.figure(size)) + 10;
    this.tag = tagged + 6;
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
    const odd = within((height / this.rows - 18) / 4);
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
      const alpha = within(x / 20) * within((width - x - 9 * this.figure(size)) / 20);
      if (alpha <= 0) continue;
      pen.globalAlpha = alpha;
      pen.moveTo(Math.round(x) + 0.5, height);
      pen.lineTo(Math.round(x) + 0.5, height + 5);
      pen.fillText(this.time(c), x + 5, height + (small ? 11 : 14));
    }
    pen.globalAlpha = 1;
    pen.stroke();

    pen.fillStyle = colours.panel;
    pen.strokeStyle = colours.ink;
    pen.beginPath();
    pen.roundRect(width + 2.5, now - 8.5, tagged, 17, 2);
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

  /** One of the player's own: solid while its column is on sale, then an outline that lets the line be seen coming. */
  private mark({ column, row, stake, payout, state, ended, sure, dropped }: Mark, width: number, height: number, text: number, at: number) {
    const { pen, colours } = this;
    const x = this.x(column * COLUMN * 1000);
    const y = this.y((row + 1) * this.step);
    const age = ended ? at - ended : 0;
    const gone = dropped ? within((at - dropped) / FADE) : sure ? within((at - Math.max(sure, ended! + 1000) - 1400) / 600) : 0;
    const alpha = 1 - gone;
    const isOver = !!ended;
    /** Goes from solid to outline as its column's sales end. */
    const thin = isOver ? 0 : within((this.now + this.lead - column * COLUMN * 1000) / FADE);
    const won = state === "hit" || state === "won";
    const tone = won ? colours.win : state === "lost" ? colours.loss : state === "back" ? colours.faint : colours.mark;
    const solid = won ? 1 : isOver ? 0.1 : 1 - 0.88 * thin;
    pen.globalAlpha = alpha * solid;
    pen.fillStyle = tone;
    pen.fillRect(x + 1, y + 1, width - 2, height - 2);
    pen.globalAlpha = alpha;
    pen.strokeStyle = tone;
    pen.lineWidth = 1.5;
    pen.strokeRect(x + 1.75, y + 1.75, width - 3.5, height - 3.5);
    // A frame runs out from a square that was hit.
    if (won && age < 600 && !this.calm.matches) {
      const part = 1 - (1 - age / 600) ** 3;
      pen.globalAlpha = 1 - part;
      pen.lineWidth = 1.5;
      const out = 26 * part;
      pen.strokeRect(x + 1 - out, y + 1 - out, width - 2 + 2 * out, height - 2 + 2 * out);
    }

    const sum = won ? `+$${exactly(payout)}` : state === "lost" ? `−$${stake.toFixed(2)}` : state === "back" ? "returned" : `$${exactly(payout)}`;
    const size = Math.min(text, (width - 6) / (sum.length * 0.68));
    const wide = sum.length * this.figure(size);
    this.font(size, 550);
    pen.textAlign = "left";
    pen.textBaseline = "middle";
    // On a narrow screen a square that ended is half off the edge.
    const left = isOver ? Math.max(4, x + (width - wide) / 2) : x + (width - wide) / 2;
    const say = (colour: string, much: number) => {
      if (!much) return;
      pen.globalAlpha = alpha * much;
      pen.fillStyle = colour;
      pen.fillText(sum, left, y + height / 2);
    };
    if (won) say(colours["on-mark"], 1);
    else if (isOver) say(tone, 1);
    else say(colours["on-mark"], 1 - thin), say(colours.mark, thin);
    const radius = width < 70 ? 6 : 7.5;
    // Not where it would touch the sum.
    if (height / 2 - size / 2 > 2 * radius + 6 && !isOver) this.chip(stake, x + width - radius - 4.5, y + radius + 4.5, radius, alpha, thin);
    pen.globalAlpha = 1;
  }

  /** The chip that was put on a square, in its corner. */
  private chip(stake: number, x: number, y: number, radius: number, alpha: number, thin: number) {
    const { pen, colours } = this;
    pen.globalAlpha = alpha;
    const colour = thin > 0.5 ? colours.mark : colours["on-mark"];
    pen.strokeStyle = colour;
    pen.lineWidth = 1;
    pen.beginPath();
    pen.arc(x, y, radius, 0, 7);
    pen.stroke();
    pen.fillStyle = colour;
    this.font(radius < 7 ? 6 : 7, 600);
    pen.textAlign = "center";
    pen.fillText(onChip(stake), x, y + 0.5);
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
    for (let i = 0; i < Math.min(SHOWN, there.length); i++) {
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
    if (there.length > SHOWN) {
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
