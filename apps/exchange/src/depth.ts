import { type Level, meet, type Offer, reach, rows } from "./book.ts";
import { Pane, stepOf } from "./pane.ts";

export interface DepthScene {
  bids: Level[];
  asks: Level[];
  offers: Offer[];
  label: (price: number) => string;
  amount: (lots: number) => string;
}

/** Buying or selling up to a price: how much, and what that comes to. */
export interface Reading {
  buy: boolean;
  lots: number;
  cost: number;
}

const FOOT = 24;
const HEAD = 10;
/** Pixels between two points of a curve. */
const FINE = 2;

export class Depth {
  private pane: Pane;
  private read: (reading?: Reading, isByKeys?: boolean) => void;
  private half = Number.NaN;
  private most = Number.NaN;
  private middle = Number.NaN;
  private curve: number[] = [];
  private pointer?: number;
  /** A key was pressed since the last one was read out. A change of the book is no reason to say it again. */
  private isAsked = false;

  constructor(canvas: HTMLCanvasElement, read: (reading?: Reading, isByKeys?: boolean) => void) {
    this.pane = new Pane(canvas);
    this.read = read;
    const point = (e: PointerEvent) => {
      this.pointer = (e.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth;
      this.isAsked = false;
      this.pane.wake();
    };
    const leave = () => {
      this.pointer = undefined;
      this.isAsked = false;
      this.pane.wake();
    };
    canvas.addEventListener("pointermove", point);
    canvas.addEventListener("pointerdown", point);
    for (const end of ["pointerleave", "pointercancel", "blur"] as const) canvas.addEventListener(end, leave);
    canvas.addEventListener("keydown", (e) => {
      const by = { ArrowLeft: -0.03, ArrowRight: 0.03 }[e.key];
      if (e.key === "Escape") leave();
      if (!by || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      this.pointer = Math.min(0.99, Math.max(0.01, (this.pointer ?? 0.5) + by));
      this.isAsked = true;
      this.pane.wake();
    });
  }

  wake() {
    this.pane.wake();
  }

  draw({ bids, asks, offers, label, amount }: DepthScene) {
    const { pane } = this;
    if (!pane.begin()) return;
    const { pen, colours, width, height } = pane;
    const bottom = height - FOOT;
    pane.line(0, bottom, width, bottom, colours.line);
    if (!bids.length && !asks.length) return this.read();
    const best = [bids[0]?.price ?? asks[0]!.price, asks[0]?.price ?? bids[0]!.price] as const;
    const middle = (best[0] + best[1]) / 2;
    this.middle = pane.ease(this.middle, middle, 120, 0.02);
    this.half = pane.ease(this.half, Math.max(2, reach(bids, asks, middle) * 1.08), 200, 0.05);
    const { half } = this;
    const priceAt = (x: number) => this.middle + (x / width - 0.5) * 2 * half;
    const xOf = (price: number) => ((price - this.middle) / half / 2 + 0.5) * width;
    const [down, up] = [rows(bids, []), rows(asks, [])];
    const totalAt = (price: number) =>
      price < middle ? down.findLast((r) => r.price >= price)?.total ?? 0 : up.findLast((r) => r.price <= price)?.total ?? 0;

    this.most = pane.ease(this.most, Math.max(1, totalAt(priceAt(0)), totalAt(priceAt(width))) * 1.12, 200, 1);
    const y = (lots: number) => bottom - (lots / this.most) * (bottom - HEAD);

    pane.font(11);
    const by = stepOf(this.most, (bottom - HEAD) / 38);
    for (let lots = by; lots < this.most; lots += by) pane.line(0, y(lots), width, y(lots), colours.line);

    const points = Math.ceil(width / FINE) + 1;
    if (this.curve.length !== points) this.curve = Array.from({ length: points }, () => Number.NaN);
    const near = this.most / height / 4;
    this.curve = this.curve.map((was, i) => pane.ease(was, totalAt(priceAt(i * FINE)), 70, near));
    const centre = xOf(middle);
    for (const [isBid, colour] of [[true, colours.buy], [false, colours.sell]] as const) {
      const line = this.curve.map((lots, i) => [i * FINE, y(lots)] as const).filter(([x]) => (isBid ? x <= centre : x >= centre));
      if (!line.length) continue;
      pen.beginPath();
      line.forEach(([x, top], i) => (i ? pen.lineTo(x, top) : pen.moveTo(x, top)));
      pen.strokeStyle = colour;
      pen.lineWidth = 1.5;
      pen.stroke();
      pen.lineWidth = 1;
      pen.lineTo(line.at(-1)![0], bottom);
      pen.lineTo(line[0]![0], bottom);
      pen.closePath();
      const fill = pen.createLinearGradient(0, HEAD, 0, bottom);
      fill.addColorStop(0, `${colour}38`);
      fill.addColorStop(1, `${colour}0c`);
      pen.fillStyle = fill;
      pen.fill();
    }
    pane.line(centre, 0, centre, bottom, colours["edge-line"], [2, 4]);

    pen.fillStyle = colours.soft;
    pen.textAlign = "left";
    for (let lots = by; y(lots) > 20; lots += by) {
      // Kept free of a curve that comes by.
      pen.strokeStyle = colours.bg;
      pen.lineWidth = 4;
      pen.strokeText(amount(lots), 8, y(lots) - 8);
      pen.fillText(amount(lots), 8, y(lots) - 8);
    }
    pen.lineWidth = 1;
    pen.textAlign = "center";
    const apart = stepOf(half * 2, width / 90);
    for (let price = Math.ceil(priceAt(0) / apart) * apart; price < priceAt(width); price += apart) {
      if (xOf(price) > 30 && xOf(price) < width - 30) pen.fillText(label(price), xOf(price), bottom + 13);
    }
    for (const { price } of offers) {
      pen.fillStyle = colours.own;
      pen.fillRect(Math.round(xOf(price)) - 1, bottom - 7, 3, 7);
    }

    if (this.pointer === undefined) return this.read();
    const x = this.pointer * width;
    const price = priceAt(x);
    const buy = price >= middle;
    const lots = totalAt(price);
    pane.line(x, 0, x, bottom, colours.soft, [3, 3]);
    if (lots) {
      pen.fillStyle = colours.ink;
      pen.beginPath();
      pen.arc(x, y(lots), 3.5, 0, Math.PI * 2);
      pen.fill();
    }
    pane.tag(label(price), x, bottom + 12, colours.raised, colours.ink, true);
    this.read({ buy, lots, cost: meet(buy ? asks : bids, lots).cost }, this.isAsked);
    this.isAsked = false;
  }
}
