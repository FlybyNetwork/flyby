const NAMES = ["bg", "raised", "line", "edge-line", "ink", "text", "soft", "own", "buy", "sell"] as const;
const still = matchMedia("(prefers-reduced-motion: reduce)");

/** A canvas that fits its place on the page and is drawn again only after `wake`, or while something on it still moves. */
export class Pane {
  readonly pen: CanvasRenderingContext2D;
  readonly colours: Record<(typeof NAMES)[number], string>;
  width = 0;
  height = 0;
  private canvas: HTMLCanvasElement;
  private scale = 0;
  private drawnAt = 0;
  private passed = 0;
  private isAwake = true;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.pen = canvas.getContext("2d")!;
    const style = getComputedStyle(document.documentElement);
    this.colours = Object.fromEntries(NAMES.map((name) => [name, style.getPropertyValue(`--${name}`).trim()])) as typeof this.colours;
    new ResizeObserver(() => this.wake()).observe(canvas);
    void document.fonts.ready.then(() => this.wake());
  }

  wake() {
    this.isAwake = true;
  }

  /** Clears it for the next picture. Says no if there is nothing new to draw. */
  begin() {
    if (!this.isAwake) return false;
    const { canvas } = this;
    const [width, height, scale] = [canvas.clientWidth, canvas.clientHeight, devicePixelRatio || 1];
    if (!width || !height) return false;
    const now = performance.now();
    this.passed = Math.min(now - this.drawnAt, 100);
    this.drawnAt = now;
    this.isAwake = false;
    if (width !== this.width || height !== this.height || scale !== this.scale) {
      Object.assign(this, { width, height, scale });
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    this.pen.setTransform(scale, 0, 0, scale, 0, 0);
    this.pen.clearRect(0, 0, width, height);
    this.pen.lineWidth = 1;
    this.pen.textBaseline = "middle";
    return true;
  }

  /** `from` on its way to `to`, of which `near` is as good as there. */
  ease(from: number, to: number, time: number, near: number) {
    if (still.matches || !Number.isFinite(from) || Math.abs(to - from) <= near) return to;
    this.isAwake = true;
    return from + (to - from) * (1 - Math.exp(-this.passed / time));
  }

  font(size: number, weight = 450) {
    this.pen.font = `${weight} ${size}px "Geist Mono Variable", monospace`;
  }

  /** A line along whole pixels. */
  line(x1: number, y1: number, x2: number, y2: number, colour: string, dash: number[] = []) {
    const { pen } = this;
    const crisp = (n: number) => Math.round(n) + 0.5;
    pen.strokeStyle = colour;
    pen.setLineDash(dash);
    pen.beginPath();
    pen.moveTo(crisp(x1), crisp(y1));
    pen.lineTo(crisp(x2), crisp(y2));
    pen.stroke();
    pen.setLineDash([]);
  }

  /** Words on a plate, from `x` on or around it. */
  tag(text: string, x: number, y: number, back: string, front: string, isCentred = false) {
    const { pen } = this;
    const wide = Math.ceil(pen.measureText(text).width) + 12;
    const left = Math.min(Math.max(0, isCentred ? x - wide / 2 : x), this.width - wide);
    pen.fillStyle = back;
    pen.beginPath();
    pen.roundRect(left, y - 9, wide, 18, 3);
    pen.fill();
    pen.fillStyle = front;
    pen.textAlign = "left";
    pen.fillText(text, left + 6, y + 0.5);
  }
}

/** Round steps of which no more than `most` fit in `span`. */
export function stepOf(span: number, most: number) {
  const rough = Math.max(1, span / most);
  const unit = 10 ** Math.floor(Math.log10(rough));
  return unit * [1, 2, 5, 10].find((n) => n * unit >= rough)!;
}
