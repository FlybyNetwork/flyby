import type { Offer, Trade } from "./book.ts";
import type { Candle } from "./candles.ts";
import { Pane, stepOf } from "./pane.ts";

interface ChartScene {
  candles: Candle[];
  /** Milliseconds of a candle. */
  every: number;
  /** Candles from before the page was opened are on their way. */
  isReading: boolean;
  /** The player's own. */
  trades: Trade[];
  offers: Offer[];
  /** The offers are only in this page. */
  isPractice?: boolean;
  /** The price in the form. */
  named?: number;
  label: (price: number) => string;
}

const AXIS = 66;
const FOOT = 24;
const HEAD = 14;
/** The most candles at once, and the least pixels of one. */
export const SHOWN = 64;
const LEAST = 5.5;
const MINUTE = 60_000;
const STEPS = [15_000, 30_000, MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE, 60 * MINUTE, 120 * MINUTE, 180 * MINUTE, 360 * MINUTE];

export const clock = (at: number, seconds = false) =>
  new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", ...(seconds && { second: "2-digit" }) });

export class Chart {
  private pane: Pane;
  private read: (candle?: Candle, isByKeys?: boolean) => void;
  private low = Number.NaN;
  private high = Number.NaN;
  /** Where the pointer is, or which candle the keys are at, counted from the newest. */
  private pointer?: { x: number; y: number };
  private at?: number;
  private told?: Candle;
  /** A key was pressed since the last one was read out. A new price is no reason to say it again. */
  private isAsked = false;

  /** `read` hears which candle is looked at. */
  constructor(canvas: HTMLCanvasElement, read: (candle?: Candle, isByKeys?: boolean) => void) {
    this.pane = new Pane(canvas);
    this.read = read;
    const point = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      this.pointer = { x: e.clientX - box.left, y: e.clientY - box.top };
      this.at = undefined;
      this.pane.wake();
    };
    const leave = () => {
      this.pointer = this.at = undefined;
      this.pane.wake();
    };
    canvas.addEventListener("pointermove", point);
    canvas.addEventListener("pointerdown", point);
    for (const end of ["pointerleave", "pointercancel", "blur"] as const) canvas.addEventListener(end, leave);
    canvas.addEventListener("keydown", (e) => {
      const by = { ArrowLeft: 1, ArrowRight: -1 }[e.key];
      if (e.key === "Escape") leave();
      if (!by || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      this.pointer = undefined;
      this.at = Math.max(0, (this.at ?? -1) + by);
      this.isAsked = true;
      this.pane.wake();
    });
  }

  wake() {
    this.pane.wake();
  }

  draw({ candles, every, isReading, trades, offers, isPractice, named, label }: ChartScene) {
    const { pane } = this;
    if (!pane.begin()) return;
    const { pen, colours, width, height } = pane;
    const [right, bottom] = [width - AXIS, height - FOOT];
    const last = candles.at(-1);
    pane.line(right, 0, right, height, colours.line);
    pane.line(0, bottom, width, bottom, colours.line);
    if (!last) return;

    const room = Math.min(SHOWN, Math.floor(right / LEAST));
    const step = right / (room + 1);
    const seen = candles.filter((c) => c.from > last.from - room * every);
    const x = (from: number) => right - ((last.from - from) / every + 1) * step;
    let [low, high] = [Math.min(...seen.map((c) => c.low)), Math.max(...seen.map((c) => c.high))];
    const air = Math.max((high - low) * 0.08, last.close * 0.0003);
    [low, high] = [low - air, high + air];
    this.low = pane.ease(this.low, low, 160, 0.05);
    this.high = pane.ease(this.high, high, 160, 0.05);
    // However fast the price moves, it stays in view.
    [low, high] = [Math.min(this.low, last.low), Math.max(this.high, last.high)];
    const y = (price: number) => HEAD + ((high - price) / (high - low)) * (bottom - HEAD);
    const isIn = (price: number) => price >= low && price <= high;

    pane.font(11);
    const by = stepOf(high - low, (bottom - HEAD) / 44);
    pen.textAlign = "left";
    for (let price = Math.ceil(low / by) * by; price < high; price += by) {
      pane.line(0, y(price), right, y(price), colours.line);
      if (Math.abs(y(price) - y(last.close)) < 15) continue;
      pen.fillStyle = colours.soft;
      pen.fillText(label(price), right + 8, y(price));
    }
    const zone = new Date(last.from).getTimezoneOffset() * MINUTE;
    const apart = STEPS.find((s) => s >= every && (s / every) * step >= 72) ?? STEPS.at(-1)!;
    pen.textAlign = "center";
    for (let at = Math.floor((last.from - zone) / apart) * apart + zone; x(at) > 24; at -= apart) {
      if (x(at) > right - 24) continue;
      pane.line(x(at), 0, x(at), bottom, colours.line);
      pen.fillStyle = colours.soft;
      pen.fillText(clock(at, apart < MINUTE), x(at), bottom + 13);
    }

    if (x(seen[0]!.from) > 200) {
      pen.textAlign = "left";
      pen.fillStyle = colours.soft;
      pen.fillText(isReading ? "Loading older prices" : `No prices before ${clock(seen[0]!.from)}`, 20, bottom - 16);
    }

    const body = Math.max(3, Math.floor(step * 0.32) * 2 + 1);
    for (const c of seen) {
      const middle = Math.round(x(c.from));
      pen.fillStyle = c.close >= c.open ? colours.buy : colours.sell;
      pen.fillRect(middle, y(c.high), 1, Math.max(1, y(c.low) - y(c.high)));
      const top = Math.round(y(Math.max(c.open, c.close)));
      pen.fillRect(middle - (body - 1) / 2, top, body, Math.max(1, Math.round(y(Math.min(c.open, c.close))) - top));
    }

    for (const offer of offers.filter((o) => isIn(o.price))) {
      pane.line(0, y(offer.price), right, y(offer.price), colours.own, [2, 4]);
      pen.fillStyle = colours.own;
      pen.textAlign = "left";
      pen.fillText(`Your ${isPractice ? "practice " : ""}offer to ${offer.buy ? "buy" : "sell"}`, 10, y(offer.price) - 8);
    }
    for (const t of trades) {
      const at = x(Math.floor(t.at / every) * every);
      if (at < 0 || !isIn(t.price)) continue;
      const [tip, way] = [y(t.price), t.buy ? 1 : -1];
      pen.beginPath();
      pen.moveTo(at + 0.5, tip + way * 3);
      pen.lineTo(at + 6.5, tip + way * 13);
      pen.lineTo(at - 5.5, tip + way * 13);
      pen.closePath();
      pen.fillStyle = colours.own;
      pen.strokeStyle = colours.bg;
      pen.lineWidth = 2;
      pen.stroke();
      pen.fill();
      pen.lineWidth = 1;
    }

    if (named !== undefined && isIn(named)) {
      pane.line(0, y(named), right, y(named), colours.own);
      pane.tag(label(named), right + 2, y(named), colours.own, colours.bg);
    }
    const now = y(last.close);
    pane.line(0, now, right, now, last.close >= last.open ? colours.buy : colours.sell, [1, 3]);
    pane.tag(label(last.close), right + 2, now, last.close >= last.open ? colours.buy : colours.sell, colours.bg);

    const nearest = this.pointer
      ? seen.reduce((a, b) => (Math.abs(x(b.from) - this.pointer!.x) < Math.abs(x(a.from) - this.pointer!.x) ? b : a))
      : this.at === undefined ? undefined : seen[Math.max(0, seen.length - 1 - this.at)];
    if (nearest) {
      const middle = x(nearest.from);
      pane.line(middle, 0, middle, bottom, colours.soft, [3, 3]);
      pane.tag(clock(nearest.from, every < MINUTE), middle, bottom + 12, colours.raised, colours.ink, true);
      const over = this.pointer?.y;
      if (over !== undefined && over < bottom) {
        pane.line(0, over, right, over, colours.soft, [3, 3]);
        pane.tag(label(high - ((over - HEAD) / (bottom - HEAD)) * (high - low)), right + 2, over, colours["edge-line"], colours.ink);
      }
    }
    if (nearest !== this.told || nearest === last || !nearest || this.isAsked) this.read(nearest ?? last, this.isAsked && this.at !== undefined);
    this.isAsked = false;
    this.told = nearest;
  }
}
