import { COLUMN, COLUMNS, columnAt, exactly, type Pair } from "./market.ts";

/** Seconds of past price shown to the left of now. */
export const PAST = 14;
/** Rows asked for, all of which show while the price runs. Fewer do in a calm market, so that it still moves. */
export const ROWS = 17;
const FEWEST = 7;
/** A square that pays more than this many hundredths does not have to be in view. */
const FAR = 1000;

export interface Mark {
  column: number;
  row: number;
  stake: number;
  payout: number;
  state: "sending" | "open" | "won" | "lost" | "back";
  /** When it was seen to be placed. */
  opened?: number;
  /** When it was settled, to fade it out. */
  ended?: number;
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
}

export function payAt(board: Board | undefined, column: number, row: number) {
  if (!board || row < board.row || row >= board.row + ROWS) return 0;
  if (column < board.column || column >= board.column + COLUMNS) return 0;
  return board.pays[(column - board.column) * ROWS + row - board.row] ?? 0;
}

/** Rows needed to show the line, the player's squares and those with a fair chance, with the price `middle` in the centre. Prices count in rows. */
export function rowsFor(middle: number, line: number[], board: Board | undefined, marks: Iterable<{ row: number }>) {
  let far = 0;
  const reach = (row: number) => (far = Math.max(far, Math.abs(row + 0.5 - middle) + 0.5));
  for (const at of line) far = Math.max(far, Math.abs(at - middle));
  board?.pays.forEach((pays, i) => pays && pays <= FAR && reach(board.row + (i % ROWS)));
  for (const { row } of marks) reach(row);
  return Math.min(ROWS, Math.max(FEWEST, 2 * far));
}

export class Chart {
  private canvas: HTMLCanvasElement;
  /** Row height in dollars. */
  private step: number;
  private pen: CanvasRenderingContext2D;
  private middle = 0;
  private rows = ROWS;
  private goal = 0;
  /** The last board that sold anything, which shows greyed while nothing is sold. */
  private sold?: Board;
  private hover?: { x: number; y: number };
  private aim?: { column: number; row: number };
  private pushed = false;
  private told = 0;
  private board?: Board;
  private now = 0;
  private colours: Record<"paper" | "ink" | "faint" | "rule" | "mark" | "win" | "loss", string>;

  constructor(canvas: HTMLCanvasElement, { row, lead }: Pair, tapped: (column: number, row: number) => void) {
    this.canvas = canvas;
    this.step = Number(row) / 1e8;
    this.pen = canvas.getContext("2d")!;
    const style = getComputedStyle(document.documentElement);
    const colour = (name: string) => style.getPropertyValue(`--${name}`).trim();
    this.colours = {
      paper: colour("paper"),
      ink: colour("ink"),
      faint: colour("faint"),
      rule: colour("rule"),
      mark: colour("mark"),
      win: colour("win"),
      loss: colour("loss"),
    };
    // Unlike "pointerdown", never a right-click, a swipe or a pinch.
    canvas.addEventListener("click", (e) => {
      const { column, row } = this.boxAt(e.offsetX, e.offsetY);
      tapped(column, row);
    });
    canvas.addEventListener("pointermove", (e) => {
      this.hover = e.pointerType === "mouse" ? { x: e.offsetX, y: e.offsetY } : undefined;
    });
    canvas.addEventListener("pointerleave", () => {
      this.hover = undefined;
    });
    // Reached only where the canvas can take focus.
    canvas.addEventListener("keydown", (e) => {
      const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      const at = this.aimed ?? { column: columnAt(this.now) + 1 + Math.ceil(Number(lead) / COLUMN), row: Math.floor(this.middle / this.step) };
      if (move) {
        const next = columnAt(this.now) + 1;
        this.aim = {
          column: Math.min(next + COLUMNS - 1, Math.max(next, at.column + move[0]!)),
          row: Math.min(Math.floor(this.middle / this.step + this.rows / 2), Math.max(Math.floor(this.middle / this.step - this.rows / 2), this.bottom, at.row + move[1]!)),
        };
      } else if (this.aim && (e.key === "Enter" || e.key === " ")) {
        // A held key must not go on buying as the squares move past.
        // Nor may a press buy another column than the one read out, which has begun meanwhile.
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

  /** The square picked with the arrow keys; it stays ahead of now. */
  get aimed() {
    return this.aim && { ...this.aim, column: Math.max(this.aim.column, columnAt(this.now) + 1) };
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

  private get size() {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    // Narrow screens show fewer seconds, so a square stays big enough to tap.
    const future = width < 640 ? 22 : (COLUMNS + 1) * COLUMN;
    const past = width < 640 ? 6 : PAST;
    return { width, height, second: width / (past + future), past };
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

  /** The lowest price of a row, in dollars. */
  private label(row: number) {
    return (row * this.step).toLocaleString("en-US", { minimumFractionDigits: this.step < 1 ? 5 : 0, maximumFractionDigits: 8 });
  }

  /** The lowest row to ask for. */
  get bottom() {
    return Math.floor(this.middle / this.step - ROWS / 2) + 1;
  }

  draw({ now, prices, board, marked, marks }: Scene) {
    this.board = board;
    const { canvas, pen, colours } = this;
    const { width, height } = this.size;
    const scale = devicePixelRatio;
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    pen.clearRect(0, 0, width, height);
    const last = prices.at(-1);
    if (!last) return;
    this.now = now;
    this.middle = this.middle && Math.abs(last.price - this.middle) < 20 * this.step
      ? this.middle + (last.price - this.middle) * 0.04
      : last.price;

    const mine = [...marks];
    const start = now - this.size.past * 1000;
    const rows = rowsFor(this.middle / this.step, prices.filter(({ at }) => at >= start).map(({ price }) => price / this.step), board, this.aimed ? [...mine, this.aimed] : mine);
    if (!this.goal) this.rows = this.goal = rows;
    // Squares under a finger should not grow and shrink with every price.
    else if (rows > this.goal || rows < this.goal - 2) this.goal = rows;
    this.rows += (this.goal - this.rows) * (this.goal > this.rows ? 0.04 : 0.015);

    const rowHeight = height / this.rows;
    const columnWidth = this.size.second * COLUMN;
    const first = this.boxAt(0, height);
    const end = this.boxAt(width, 0);
    const over = this.aimed ?? (this.hover && this.boxAt(this.hover.x, this.hover.y));
    const font = (size: number, weight = 400) => {
      pen.font = `${weight} ${size}px "Martian Mono Variable", monospace`;
    };

    pen.lineWidth = 1;
    pen.strokeStyle = colours.rule;
    pen.beginPath();
    for (let c = first.column; c <= end.column + 1; c++) {
      const x = Math.round(this.x(c * COLUMN * 1000)) + 0.5;
      pen.moveTo(x, 0);
      pen.lineTo(x, height);
    }
    for (let r = first.row; r <= end.row + 1; r++) {
      const y = Math.round(this.y(r * this.step)) + 0.5;
      pen.moveTo(0, y);
      pen.lineTo(width, y);
    }
    pen.stroke();

    pen.textAlign = "center";
    pen.textBaseline = "middle";
    if (board?.pays.some(Boolean)) this.sold = board;
    const [next, bottom, { sold }] = [columnAt(now) + 1, this.bottom, this];
    const shut = sold && sold !== board ? sold : undefined;
    const text = Math.max(10, Math.min(14, columnWidth / 7, rowHeight / 2.2));
    for (let c = first.column; c <= end.column; c++) {
      for (let r = first.row; r <= end.row; r++) {
        const pays = (shut ? payAt(shut, c - next + shut.column, r - bottom + shut.row) : payAt(board, c, r)) / 100;
        if (!pays || marked(c, r)) continue;
        const x = this.x(c * COLUMN * 1000);
        const y = this.y((r + 1) * this.step);
        if (!shut && over?.column === c && over.row === r) {
          pen.fillStyle = `${colours.mark}80`;
          pen.fillRect(x + 1, y + 1, columnWidth - 1, rowHeight - 1);
        }
        font(text, pays >= 5 ? 600 : 400);
        pen.fillStyle = shut ? colours.rule : pays >= 2 ? colours.ink : colours.faint;
        pen.fillText(`${pays.toFixed(2)}×`, x + columnWidth / 2, y + rowHeight / 2);
      }
    }

    font(10);
    pen.textAlign = "left";
    pen.fillStyle = colours.faint;
    for (let r = first.row; r <= end.row; r += this.rows > 11 ? 2 : 1) {
      pen.fillText(this.label(r), 6, this.y(r * this.step) - 7);
    }
    pen.textAlign = "center";
    for (const mark of mine) this.mark(mark, columnWidth, rowHeight, text, font);

    pen.lineWidth = 3;
    pen.lineJoin = "round";
    pen.strokeStyle = colours.ink;
    pen.beginPath();
    for (const { at, price } of prices) pen.lineTo(this.x(at), this.y(price));
    const tip = { x: this.x(now), y: this.y(last.price) };
    pen.lineTo(tip.x, tip.y);
    pen.stroke();
    pen.setLineDash([2, 5]);
    pen.lineWidth = 1.5;
    pen.beginPath();
    pen.moveTo(tip.x, 0);
    pen.lineTo(tip.x, height);
    pen.stroke();
    pen.setLineDash([]);
    pen.fillStyle = colours.ink;
    pen.beginPath();
    pen.arc(tip.x, tip.y, 6, 0, 7);
    pen.fill();
  }

  private calm = matchMedia("(prefers-reduced-motion: reduce)");

  private mark(
    { column, row, stake, payout, state, ended }: Mark,
    width: number,
    height: number,
    text: number,
    font: (size: number, weight?: number) => void,
  ) {
    const { pen, colours } = this;
    const age = ended ? (performance.now() - ended) / 1000 : 0;
    pen.globalAlpha = ended ? Math.max(0, 1 - Math.max(0, age - 2)) : state === "sending" ? 0.55 : 1;
    const x = this.x(column * COLUMN * 1000);
    const y = this.y((row + 1) * this.step);
    const swell = state === "won" ? Math.max(0, 1 - age * 3) * 8 : 0;
    pen.fillStyle =
      state === "won" ? colours.win : state === "lost" || state === "back" ? colours.rule : colours.mark;
    pen.fillRect(x + 1 - swell, y + 1 - swell, width - 1 + 2 * swell, height - 1 + 2 * swell);
    // Sparks fly from a square that was hit, more of them the more it paid.
    if (state === "won" && age < 0.7 && !this.calm.matches) {
      const count = Math.min(24, 8 + Math.round(4 * (payout / stake)));
      const part = age / 0.7;
      pen.globalAlpha = 1 - part;
      for (let i = 0; i < count; i++) {
        const turn = (i / count) * Math.PI * 2 + column;
        const far = (0.6 + 0.4 * ((i * 7) % 5) / 4) * (1 - (1 - part) ** 2);
        const side = 7 * (1 - part) + 1;
        pen.fillRect(x + width / 2 + Math.cos(turn) * far * (width / 2 + 70) - side / 2, y + height / 2 + Math.sin(turn) * far * (height / 2 + 70) - side / 2, side, side);
      }
      pen.globalAlpha = 1;
    }
    if (state !== "won") {
      pen.lineWidth = 2;
      pen.strokeStyle = state === "lost" ? colours.loss : colours.ink;
      pen.strokeRect(x + 1, y + 1, width - 1, height - 1);
    }
    font(text, 700);
    pen.fillStyle = state === "won" ? colours.paper : state === "lost" ? colours.loss : colours.ink;
    const label =
      state === "lost" ? `−$${stake.toFixed(2)}` : state === "back" ? "refund" : `$${exactly(payout)}`;
    // On a narrow screen a square that ended is half off the edge.
    pen.fillText(label, Math.max(x + width / 2, pen.measureText(label).width / 2 + 4), y + height / 2);
    pen.globalAlpha = 1;
  }
}
