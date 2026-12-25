// The price over the last minutes and the order book beside it, on one price axis.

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

export interface Scene {
  /** The engine's clock, in milliseconds. */
  now: number;
  prices: { at: number; price: number }[];
  trades: Trade[];
  bids: Level[];
  asks: Level[];
  mine: { buy: boolean; price: number }[];
  /** Whether a tap leaves an offer, and what it says. */
  offer?: (price: number) => { buy: boolean; text: string };
  label: (price: number) => string;
  amount: (lots: number) => string;
}

/** Milliseconds of past shown. */
export const PAST = 180_000;
/** The least of the price's own size to show above and below it. */
const REACH = 0.004;

export class Chart {
  private canvas: HTMLCanvasElement;
  private pen: CanvasRenderingContext2D;
  private middle = 0;
  private reach = 0;
  private pointer?: number;
  private aim?: number;
  private colours: Record<"paper" | "ink" | "faint" | "rule" | "buy" | "sell" | "buy-wash" | "sell-wash", string>;

  constructor(canvas: HTMLCanvasElement, tapped: (price: number, keys?: boolean) => void) {
    this.canvas = canvas;
    this.pen = canvas.getContext("2d")!;
    const style = getComputedStyle(document.documentElement);
    const names = ["paper", "ink", "faint", "rule", "buy", "sell", "buy-wash", "sell-wash"] as const;
    this.colours = Object.fromEntries(
      names.map((name) => [name, style.getPropertyValue(`--${name}`).trim()]),
    ) as typeof this.colours;
    canvas.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      this.pointer = e.offsetY;
      this.aim = undefined;
    });
    canvas.addEventListener("pointerleave", () => (this.pointer = undefined));
    canvas.addEventListener("click", (e) => {
      if (this.reach) tapped(this.priceAt(e.offsetY));
    });
    canvas.addEventListener("blur", () => (this.aim = undefined));
    canvas.addEventListener("keydown", (e) => {
      if (!this.reach) return;
      const step = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key];
      if (step) {
        const unit = Math.max(1, Math.round(this.reach / 60));
        this.pointer = undefined;
        this.aim = Math.max(1, (this.aim ?? Math.round(this.middle)) + step * unit);
      } else if ((e.key === "Enter" || e.key === " ") && this.aim !== undefined) {
        // A held key must not go on ordering.
        if (!e.repeat) tapped(this.aim, true);
      }
      else return;
      e.preventDefault();
    });
  }

  /** The price the keyboard is at. */
  get aimed() {
    return this.aim;
  }

  private priceAt(y: number) {
    const height = this.canvas.clientHeight;
    return Math.max(1, Math.round(this.middle + (0.5 - y / height) * 2 * this.reach));
  }

  draw(scene: Scene) {
    const { canvas, pen, colours } = this;
    const [width, height] = [canvas.clientWidth, canvas.clientHeight];
    const scale = devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    pen.clearRect(0, 0, width, height);
    const { now, prices, trades, bids, asks, mine } = scene;
    const price = prices.at(-1)?.price;
    if (!price) return;

    const shown = [...prices, ...trades, ...bids.slice(0, 8), ...asks.slice(0, 8)].map((p) => p.price);
    const far = shown.reduce((most, p) => Math.max(most, Math.abs(p - price)), 0);
    const reach = Math.min(Math.max(REACH * price, far * 1.12), price * 0.05);
    this.middle ||= price;
    this.reach ||= reach;
    this.middle += (price - this.middle) * 0.08;
    this.reach += (reach - this.reach) * 0.05;

    const font = (size: number, weight = 500) => (pen.font = `${weight} ${size}px "Spline Sans Mono Variable", monospace`);
    const small = width < 560;
    const book = Math.min(Math.max(width * 0.36, 150), 380);
    const edge = width - book;
    const x = (at: number) => edge - ((now - at) / PAST) * edge;
    const y = (p: number) => height * (0.5 - (p - this.middle) / (2 * this.reach));
    const line = (from: [number, number], to: [number, number]) => {
      pen.beginPath();
      pen.moveTo(...from);
      pen.lineTo(...to);
      pen.stroke();
    };

    // Where a tap sells and where it buys.
    const here = y(price);
    pen.fillStyle = colours["sell-wash"];
    pen.fillRect(edge, 0, book, here);
    pen.fillStyle = colours["buy-wash"];
    pen.fillRect(edge, here, book, height - here);

    const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
    const step = steps.find((s) => (s / (2 * this.reach)) * height >= 44) ?? 1000;
    pen.strokeStyle = colours.rule;
    pen.lineWidth = 1;
    pen.textBaseline = "middle";
    pen.textAlign = "right";
    font(small ? 10 : 11);
    const lowest = Math.ceil((this.middle - this.reach + (24 / height) * 2 * this.reach) / step) * step;
    for (let p = lowest; p < this.middle + this.reach; p += step) {
      const at = Math.round(y(p)) + 0.5;
      line([0, at], [edge, at]);
      if (at < 14 || Math.abs(at - 8 - here) < 20) continue;
      pen.fillStyle = colours.faint;
      pen.fillText(scene.label(p), edge - 8, at - 8);
    }
    pen.textAlign = "left";
    for (let ago = small ? 120_000 : 60_000; ago < PAST; ago += 60_000) {
      pen.fillStyle = colours.faint;
      pen.fillText(`${ago / 60_000} min ago`, x(now - ago), height - 12);
    }

    const most = Math.max(...bids.map((l) => l.lots), ...asks.map((l) => l.lots), 1);
    const bars = [...bids.map((l) => ({ ...l, colour: colours.buy })), ...asks.map((l) => ({ ...l, colour: colours.sell }))]
      .map((l) => ({ ...l, at: y(l.price), long: Math.max(4, Math.sqrt(l.lots / most) * (book - 84)) }));
    for (const { at, long, colour } of bars) {
      pen.fillStyle = colour;
      pen.fillRect(edge, at - 4, long, 8);
    }
    // Where offers crowd together only the longest bar has room for its size.
    font(small ? 10 : 12, 600);
    const labelled: number[] = [];
    for (const { at, long, colour, lots } of bars.sort((a, b) => b.long - a.long)) {
      if (labelled.some((other) => Math.abs(other - at) < 14)) continue;
      labelled.push(at);
      pen.fillStyle = colour;
      pen.fillText(scene.amount(lots), edge + long + 7, at + 0.5);
    }
    for (const { buy, price: p } of mine) {
      const at = y(p);
      pen.fillStyle = colours.ink;
      pen.fillRect(edge - 5, at - 7, 5, 14);
      pen.strokeStyle = colours[buy ? "buy" : "sell"];
      pen.lineWidth = 1.5;
      pen.setLineDash([5, 5]);
      line([0, at], [edge - 5, at]);
      pen.setLineDash([]);
    }

    pen.strokeStyle = colours.ink;
    pen.lineWidth = 2;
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
    pen.lineTo(edge, here);
    pen.stroke();

    for (const t of trades) {
      const size = Math.min(3 + Math.sqrt(t.lots) / 30, 9);
      pen.beginPath();
      pen.arc(x(t.at), y(t.price), size, 0, 7);
      pen.fillStyle = colours[t.buy ? "buy" : "sell"];
      pen.globalAlpha = 0.6;
      pen.fill();
      pen.globalAlpha = 1;
      if (t.mine) {
        pen.strokeStyle = colours.ink;
        pen.lineWidth = 2.5;
        pen.stroke();
      }
    }

    const tag = (p: number, text: string, colour: string, right: number) => {
      font(small ? 12 : 13, 650);
      const wide = pen.measureText(text).width + 16;
      const left = Math.max(4, right - wide);
      const at = Math.min(Math.max(y(p), 13), height - 13);
      pen.fillStyle = colour;
      pen.fillRect(left, at - 12, wide, 24);
      pen.fillStyle = colours.paper;
      pen.textAlign = "left";
      pen.fillText(text, left + 8, at + 1);
    };
    pen.strokeStyle = colours.ink;
    pen.lineWidth = 1;
    line([edge, here], [width, here]);
    const chosen = this.pointer === undefined ? this.aim : this.priceAt(this.pointer);
    const offer = chosen !== undefined && scene.offer?.(chosen);
    tag(price, scene.label(price), colours.ink, edge);
    if (!offer) return;
    const colour = colours[offer.buy ? "buy" : "sell"];
    pen.strokeStyle = colour;
    pen.lineWidth = 2;
    line([0, y(chosen!)], [width, y(chosen!)]);
    tag(chosen!, offer.text, colour, width - 4);
  }
}
