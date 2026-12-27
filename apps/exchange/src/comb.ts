// The order book as a honeycomb: a row for each price and a cell for each 100 XLM on offer there. The price of the last
// minutes runs into it from the left, on the same scale.

export interface Level {
  price: number;
  lots: number;
}

export interface Trade {
  at: number;
  price: number;
  lots: number;
  buy: boolean;
  mine: boolean;
}

interface Own extends Level {
  buy: boolean;
  /** Not in the book yet. */
  isNew: boolean;
}

export interface Scene {
  /** The engine's clock, in milliseconds. */
  now: number;
  prices: { at: number; price: number }[];
  trades: Trade[];
  bids: Level[];
  asks: Level[];
  mine: Own[];
  /** What an order takes from the book, once it is sent or while its button is under the pointer. */
  order?: { buy: boolean; takes: Level[]; isSent: boolean };
  /** What an offer at that price says. */
  offer: (price: number) => string;
  label: (price: number) => string;
  amount: (lots: number) => string;
}

/** Milliseconds of past shown. */
export const PAST = 180_000;
/** Lots in a cell: 100 XLM. */
export const CELL = 10_000;
/** Levels of a side that are always in view, as many as the market maker keeps. One left far behind must not make the rest small. */
const KEPT = 5;
/** Milliseconds a cell takes to come or go, and a trade to get from the book to the price. */
const FADE = 160;
const FLIGHT = 500;
const TICKS = [1, 1.5, 1.75, 2, 2.5, 3, 5, 10, 20, 30, 50, 100, 200, 300, 500, 1000];

/** Prices that share a row, so that `far` of them fit in `rows`. It only goes back to fewer with room to spare, or the
 * book would jump to and fro. */
export function perRow(far: number, rows: number, was = 0) {
  const fits = (part: number) => TICKS.find((t) => far <= t * rows * part) ?? TICKS.at(-1)!;
  const now = fits(1);
  return now < was ? Math.min(was, fits(0.9)) : now;
}

/** The row of a price: one that is on offer never shares its row with the other side. */
export const rowOf = (price: number, buy: boolean, ticks: number) => (buy ? Math.floor(price / ticks) : Math.ceil(price / ticks));

export interface Slab {
  row: number;
  /** The price nearest to the other side of all that share the row. */
  price: number;
  lots: number;
  mine: number;
  isNew: boolean;
  /** Where its cells are, those next to the price first. */
  cells: { row: number; col: number }[];
}

/** Cells that the size of a small offer takes, written after it. */
const WRITTEN = 5;
/** Rows that a large offer may be spread over. */
const THICK = 3;

/** One side of the book, the best first. If the largest offer of both sides, of `most` lots, has more cells than are `wide`, the
 * large ones go on in the next rows away from the price, as far as the next one, and around a small one that is there. */
export function slabs(levels: Level[], own: Own[], buy: boolean, ticks: number, wide: number, most: number): Slab[] {
  const rows = new Map<number, Slab>();
  const put = (price: number) => {
    const row = rowOf(price, buy, ticks);
    const found = rows.get(row) ?? { row, price, lots: 0, mine: 0, isNew: false, cells: [] };
    found.price = buy ? Math.max(found.price, price) : Math.min(found.price, price);
    rows.set(row, found);
    return found;
  };
  for (const l of levels) put(l.price).lots += l.lots;
  for (const o of own) {
    if (o.buy !== buy) continue;
    const slab = put(o.price);
    slab.mine += o.lots;
    slab.isNew ||= o.isNew;
    // The book has the others in it already.
    if (o.isNew) slab.lots += o.lots;
  }
  const all = [...rows.values()].sort((a, b) => (buy ? b.row - a.row : a.row - b.row));
  const count = (slab: Slab) => Math.ceil(slab.lots / CELL);
  const large = all.filter((slab) => count(slab) > wide / 3);
  // All of them in as many rows, so that their lengths compare.
  let thick = Math.min(THICK, Math.ceil(most / CELL / wide));
  large.forEach((slab, i) => i && (thick = Math.min(thick, Math.abs(slab.row - large[i - 1]!.row))));
  for (const slab of all) {
    const over = Array.from({ length: large.includes(slab) ? thick : 1 }, (_, i) => {
      const row = slab.row + (buy ? -i : i);
      const small = i ? rows.get(row) : undefined;
      return { row, from: small ? count(small) + WRITTEN : 0 };
    });
    for (let col = 0; col < wide; col++) {
      for (const { row, from } of over) if (col >= from && slab.cells.length < count(slab)) slab.cells.push({ row, col });
    }
  }
  return all;
}

type Kind = "ask" | "bid" | "mine" | "aimed" | "sent";
interface Cell {
  row: number;
  col: number;
  kind: Kind;
  light: number;
  wanted: boolean;
}

const COLOURS = ["bg", "line", "edge-line", "ink", "text", "soft", "own", "hot", "bid"] as const;

export class Comb {
  /** The price the keyboard or a finger is at. */
  aimed?: number;
  private canvas: HTMLCanvasElement;
  private pen: CanvasRenderingContext2D;
  private middle = 0;
  private ticks = 0;
  private size = { width: 0, height: 0, scale: 0 };
  private radius = 10;
  private pointer?: number;
  private byTouch = false;
  private cells = new Map<string, Cell>();
  private lattice = document.createElement("canvas");
  /** Where the slab of each price ends, for what is traded there to leave from. */
  private ends = new Map<number, number>();
  private shift = 0;
  private drawnAt = 0;
  private isBusy = true;
  private colours: Record<(typeof COLOURS)[number], string>;
  private still = matchMedia("(prefers-reduced-motion: reduce)");

  /** `aim` hears of each price that is chosen without ordering at it. */
  constructor(canvas: HTMLCanvasElement, tapped: (price: number, keys?: boolean) => void, aim: (price?: number) => void) {
    this.canvas = canvas;
    this.pen = canvas.getContext("2d")!;
    const style = getComputedStyle(document.documentElement);
    this.colours = Object.fromEntries(COLOURS.map((name) => [name, style.getPropertyValue(`--${name}`).trim()])) as typeof this.colours;
    canvas.addEventListener("pointerdown", (e) => (this.byTouch = e.pointerType === "touch"));
    canvas.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      this.pointer = e.offsetY;
      this.isBusy = true;
    });
    canvas.addEventListener("pointerleave", () => {
      this.pointer = undefined;
      this.isBusy = true;
    });
    canvas.addEventListener("click", (e) => {
      if (!this.ticks) return;
      const price = this.priceAt(e.offsetY);
      // A finger covers several rows, so it chooses one and orders with a button.
      if (this.byTouch) aim((this.aimed = price));
      else tapped(price);
    });
    canvas.addEventListener("keydown", (e) => {
      if (!this.ticks || e.altKey || e.ctrlKey || e.metaKey) return;
      const step = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key];
      if (step) {
        this.pointer = undefined;
        aim((this.aimed = Math.max(1, (this.aimed ?? Math.round(this.middle)) + step)));
      } else if (e.key === "Escape") aim((this.aimed = undefined));
      else if ((e.key === "Enter" || e.key === " ") && this.aimed !== undefined) {
        // A held key must not go on ordering.
        if (!e.repeat) tapped(this.aimed, true);
      } else return;
      e.preventDefault();
    });
  }

  /** Something on it has changed, so the next frame is drawn. */
  wake() {
    this.isBusy = true;
  }

  private get pitch() {
    return this.radius * 1.5;
  }

  private priceAt(y: number) {
    return Math.max(1, Math.round(this.middle + ((this.size.height / 2 - y) / this.pitch) * this.ticks));
  }

  /** Begins a cell on the canvas. */
  private hex(x: number, y: number, radius: number, pen = this.pen) {
    const half = (radius * Math.sqrt(3)) / 2;
    pen.beginPath();
    pen.moveTo(x, y - radius);
    pen.lineTo(x + half, y - radius / 2);
    pen.lineTo(x + half, y + radius / 2);
    pen.lineTo(x, y + radius);
    pen.lineTo(x - half, y + radius / 2);
    pen.lineTo(x - half, y - radius / 2);
    pen.closePath();
  }

  /** The empty cells, once for each size of the page: only their height changes from frame to frame. */
  private fit(edge: number) {
    const { canvas, lattice } = this;
    const [width, height, scale] = [canvas.clientWidth, canvas.clientHeight, devicePixelRatio || 1];
    if (width === this.size.width && height === this.size.height && scale === this.size.scale) return;
    this.size = { width, height, scale };
    this.radius = Math.min(Math.max(height / 78, 4.7), 14);
    this.isBusy = true;
    canvas.parentElement!.style.setProperty("--book", `${edge}px`);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const [room, across] = [width - edge, this.radius * Math.sqrt(3)];
    lattice.width = Math.round(room * scale);
    lattice.height = Math.round((height + 4 * this.pitch) * scale);
    const onto = lattice.getContext("2d")!;
    onto.scale(scale, scale);
    onto.strokeStyle = this.colours.line;
    for (let row = 0; row * this.pitch < height + 4 * this.pitch; row++) {
      for (let col = 0; col * across < room; col++) {
        onto.globalAlpha = 0.75 * Math.max(0, 1 - (col * across) / room);
        this.hex((col + (row % 2 ? 1 : 0.5)) * across, row * this.pitch, this.radius - 1, onto);
        onto.stroke();
      }
    }
  }

  draw(scene: Scene) {
    const { canvas, colours } = this;
    const small = canvas.clientWidth < 620;
    const edge = Math.round(canvas.clientWidth * (small ? 0.44 : 0.54));
    this.fit(edge);
    const { width, height, scale } = this.size;
    const { pen, radius, pitch } = this;
    const { now, prices, trades, bids, asks, mine, order } = scene;
    const price = prices.at(-1)?.price;
    const at = performance.now();
    const passed = Math.min(at - this.drawnAt, 100);
    // Standing still it only has the price to move along, a few pixels a second.
    if (!this.isBusy && passed < 50) return;
    this.drawnAt = at;
    this.isBusy = false;
    const ease = (from: number, to: number, time: number) => {
      const next = this.still.matches ? to : from + (to - from) * (1 - Math.exp(-passed / time));
      if (Math.abs(to - from) > 1e-3) this.isBusy = true;
      return next;
    };

    pen.setTransform(scale, 0, 0, scale, 0, 0);
    pen.clearRect(0, 0, width, height);
    pen.lineWidth = 1;
    if (!price) {
      pen.drawImage(this.lattice, edge, -2 * pitch, width - edge, height + 4 * pitch);
      return;
    }

    const recent = prices.filter((p) => p.at > now - 20_000);
    const far = [...recent, ...bids.slice(0, KEPT), ...asks.slice(0, KEPT)].reduce((most, p) => Math.max(most, Math.abs(p.price - price)), 0);
    // The words at the top and the bottom have that much to themselves, and a large offer goes on in the row after its own.
    const rim = height > 500 ? 36 : 25;
    const rows = Math.floor((height / 2 - rim) / pitch) - 2;
    this.ticks = perRow(Math.min(far, price * 0.05), rows, this.ticks);
    this.middle = this.middle ? ease(this.middle, price, 200) : price;
    const { ticks, middle } = this;
    const across = radius * Math.sqrt(3);
    const y = (p: number) => height / 2 - ((p - middle) / ticks) * pitch;
    const yOf = (row: number) => y(row * ticks);
    const cellX = (row: number, col: number) => edge + (col + (row % 2 ? 1 : 0.5)) * across;
    const labels = small ? 64 : 76;
    const path = edge - labels;
    const x = (t: number) => path - ((now - t) / PAST) * path;
    const font = (size: number, weight = 450) => (pen.font = `${weight} ${size}px "Geist Mono Variable", monospace`);
    const text = small ? 10.5 : 12;

    const base = Math.floor((middle + ((height / 2 + pitch) / pitch) * ticks) / ticks / 2) * 2 + 2;
    pen.drawImage(this.lattice, edge, yOf(base), width - edge, height + 4 * pitch);

    const here = y(price);
    // What is close to the price is lit, and the rest falls off to both sides.
    const lit = (at: number) => 1 - 0.68 * Math.min(1, Math.max(0, Math.abs(at - here) - height * 0.1) / (height * 0.36));
    const falls = pen.createLinearGradient(0, here - height * 0.5, 0, here + height * 0.5);
    for (const [stop, alpha] of [[0, "f2"], [0.35, "00"], [0.65, "00"], [1, "f2"]] as const) falls.addColorStop(stop, colours.bg + alpha);
    pen.fillStyle = falls;
    pen.fillRect(edge, 0, width - edge, height);
    pen.strokeStyle = colours["edge-line"];
    pen.setLineDash([2, 4]);
    pen.beginPath();
    pen.moveTo(path + 0.5, 0);
    pen.lineTo(path + 0.5, height);
    pen.moveTo(0, Math.round(here) + 0.5);
    pen.lineTo(width, Math.round(here) + 0.5);
    pen.stroke();
    pen.setLineDash([]);

    const wide = Math.max(4, Math.floor((width - edge - (small ? 46 : 96)) / across));
    const most = Math.max(1, ...[...bids, ...asks, ...mine].map((l) => l.lots));
    const sides = [slabs(asks, mine, false, ticks, wide, most), slabs(bids, mine, true, ticks, wide, most)] as const;
    for (const cell of this.cells.values()) cell.wanted = false;
    this.ends.clear();
    sides.forEach((side, isBid) => {
      const takes = order && order.buy !== !!isBid ? order.takes : [];
      for (const slab of side) {
        const taken = takes.filter((t) => rowOf(t.price, !!isBid, ticks) === slab.row).reduce((sum, t) => sum + t.lots, 0);
        const own = Math.ceil(slab.mine / CELL);
        const going = Math.ceil(taken / CELL);
        slab.cells.forEach(({ row, col }, k) => {
          const kind: Kind = k < own ? (slab.isNew ? "sent" : "mine") : k >= slab.cells.length - going ? (order!.isSent ? "sent" : "aimed") : isBid ? "bid" : "ask";
          const key = `${row}:${col}`;
          const cell = this.cells.get(key);
          if (cell) Object.assign(cell, { kind, wanted: true });
          else this.cells.set(key, { row, col, kind, light: 0, wanted: true });
        });
        this.ends.set(slab.row, cellX(slab.row, Math.max(...slab.cells.filter((c) => c.row === slab.row).map((c) => c.col))));
      }
    });
    for (const [key, cell] of this.cells) {
      const to = cell.wanted ? 1 : 0;
      const by = this.still.matches ? 1 : passed / FADE;
      cell.light = to ? Math.min(1, cell.light + by) : cell.light - by;
      if (cell.light !== to) this.isBusy = true;
      if (cell.light <= 0) {
        this.cells.delete(key);
        continue;
      }
      const cy = yOf(cell.row);
      if (cy < rim || cy > height - rim) continue;
      pen.globalAlpha = cell.light * (cell.kind === "ask" || cell.kind === "bid" ? lit(cy) : 1);
      this.hex(cellX(cell.row, cell.col), cy, radius - 1.5);
      if (cell.kind === "ask") {
        pen.strokeStyle = colours.text;
        pen.stroke();
      } else {
        pen.fillStyle = { bid: colours.bid, mine: colours.own, aimed: colours.ink, sent: colours.hot }[cell.kind];
        pen.fill();
      }
    }
    pen.globalAlpha = 1;

    // Where an offer at the chosen price will stand.
    const chosen = this.pointer === undefined ? this.aimed : this.priceAt(this.pointer);
    const cy = chosen === undefined ? 0 : Math.round(yOf(rowOf(chosen, chosen < price, ticks))) + 0.5;
    if (chosen !== undefined) {
      pen.strokeStyle = colours.own;
      pen.setLineDash([3, 4]);
      pen.beginPath();
      pen.moveTo(0, cy);
      pen.lineTo(width, cy);
      pen.stroke();
      pen.setLineDash([]);
    }

    // The price stands between the sides, and gives way to an offer that comes there.
    const gap = Math.min(y(sides[1][0]?.price ?? 0), height) - Math.max(y(sides[0][0]?.price ?? 1e12), 0);
    const size = Math.round(Math.min(Math.max((gap - 2 * radius) * 0.62, small ? 20 : 28), small ? 34 : 60));
    const inWay = sides.flat().filter((s) => Math.abs(yOf(s.row) - here) < size * 0.5 + radius);
    const past = inWay.reduce((most, s) => Math.max(most, this.ends.get(s.row)! + across + (small ? 40 : 64) - edge), 0);
    this.shift = ease(this.shift, past, 120);
    font(size, 400);
    pen.letterSpacing = `${-0.05 * size}px`;
    pen.textBaseline = "middle";
    pen.textAlign = "left";
    const [big, left] = [scene.label(price), edge + this.shift - size * 0.06];
    pen.fillStyle = colours.bg;
    pen.fillRect(left - 2, here - size * 0.45, pen.measureText(big).width + 12, size * 0.9);
    pen.fillStyle = colours.ink;
    pen.fillText(big, left, here + size * 0.04);
    pen.letterSpacing = "0px";

    font(text);
    const amount = (lots: number) => (small ? scene.amount(Math.round(lots / 100) * 100) : scene.amount(lots));
    // Where rows are too close for all of them, the player's own prices and the best ones are said first.
    const best = [sides[0][0], sides[1][0]];
    const first = (slab: Slab) => (slab.mine ? 0 : best.includes(slab) ? 1 : 2);
    const said: number[] = [];
    for (const slab of sides.flat().sort((a, b) => first(a) - first(b))) {
      const at = yOf(slab.row);
      if (at < rim || at > height - rim || said.some((other) => Math.abs(other - at) < text + 1)) continue;
      said.push(at);
      pen.textAlign = "right";
      pen.fillStyle = [colours.own, colours.ink, colours.soft][first(slab)]!;
      pen.fillText(scene.label(slab.price), edge - 8, at + 0.5);
      pen.textAlign = "left";
      const isOwn = slab.mine === slab.lots;
      pen.fillStyle = isOwn ? colours.own : colours.soft;
      pen.fillText(isOwn && !small ? `${amount(slab.lots)} yours` : amount(slab.lots), this.ends.get(slab.row)! + across * 0.5 + 8, at + 0.5);
    }

    const fade = pen.createLinearGradient(0, 0, path * 0.35, 0);
    fade.addColorStop(0, `${colours.text}00`);
    fade.addColorStop(1, colours.text);
    pen.strokeStyle = fade;
    pen.lineWidth = 1.25;
    pen.lineJoin = "round";
    pen.beginPath();
    let before: number | undefined;
    for (const p of prices) {
      if (before === undefined) pen.moveTo(x(p.at), y(p.price));
      else {
        pen.lineTo(x(p.at), before);
        pen.lineTo(x(p.at), y(p.price));
      }
      before = y(p.price);
    }
    pen.lineTo(path, here);
    pen.stroke();
    pen.lineWidth = 1;
    pen.fillStyle = colours.own;
    this.hex(path, here, 4);
    pen.fill();

    font(text - 1);
    pen.textAlign = "left";
    pen.fillStyle = colours.soft;
    for (let ago = path < 200 ? 120_000 : 60_000; ago < PAST; ago += 60_000) pen.fillText(`${ago / 60_000} min ago`, x(now - ago), height - 14);

    for (const t of trades) {
      // It leaves the book where it was on offer, and lands on the price.
      const gone = this.still.matches ? 1 : Math.min(1, Math.max(0, (now - t.at) / FLIGHT));
      const on = 1 - (1 - gone) ** 3;
      if (gone < 1) this.isBusy = true;
      const from = this.ends.get(rowOf(t.price, !t.buy, ticks)) ?? edge + across;
      const big = Math.min(3 + Math.sqrt(t.lots) / 45, 7);
      this.hex(x(t.at) + (from - x(t.at)) * (1 - on), y(t.price), gone < 1 ? radius - 1.5 : big);
      const colour = t.mine ? (gone < 1 ? colours.hot : colours.own) : colours.ink;
      pen.fillStyle = t.buy || gone < 1 ? colour : colours.bg;
      pen.strokeStyle = colour;
      pen.fill();
      pen.stroke();
    }

    // On a phone the ticket under the book says it.
    if (chosen === undefined || small) return;
    font(12.5, 500);
    const says = scene.offer(chosen);
    const long = pen.measureText(says).width + 20;
    const top = Math.min(Math.max(cy, 15), height - 15) - 13;
    pen.fillStyle = colours.own;
    pen.beginPath();
    pen.roundRect(path - long - 14, top, long, 26, 6);
    pen.fill();
    pen.fillStyle = colours.bg;
    pen.fillText(says, path - long - 4, top + 14);
  }
}
