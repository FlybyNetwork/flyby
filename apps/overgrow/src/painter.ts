import { around, SIDE } from "./garden.ts";

/** Body, shadow and flower of each seat's plant. */
export const PLANTS = [
  ["#ff6f91", "#a8324f", "#ffe0e7"],
  ["#6ccf5a", "#2f7a2c", "#f2ffd9"],
  ["#5ab8ff", "#1f6aa8", "#e3f4ff"],
  ["#ff8a2b", "#a94a07", "#ffe9b8"],
  ["#a77bff", "#5b35ad", "#f0e6ff"],
  ["#fff1c9", "#b39a57", "#e58f1b"],
  ["#e23b3b", "#8a1519", "#ffd9a8"],
  ["#1fc7b0", "#0b7062", "#dffff7"],
] as const;

const GROWS_MS = 260;
/** Scattered cells that can bloom. */
const BLOOMS = Array.from({ length: SIDE * SIDE }, (_, cell) => (Math.sin(cell * 12.9898) * 43758.5453) % 1 > 0.62);
const calm = matchMedia("(prefers-reduced-motion: reduce)");

/** Draws the garden, easing each cell from its last plant to its new one. */
export class Painter {
  /** Where a seed would go, when one is being aimed. */
  aim: number | undefined;
  mine: number | undefined;
  private canvas: HTMLCanvasElement;
  private now = new Uint8Array(SIDE * SIDE);
  private was = new Uint8Array(SIDE * SIDE);
  private since = new Float64Array(SIDE * SIDE);
  private seeds: { seat: number; cell: number; at: number }[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    new ResizeObserver(() => {
      const size = Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2));
      canvas.width = canvas.height = size;
    }).observe(canvas);
    const frame = () => {
      this.draw(performance.now());
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  show(cells: Uint8Array) {
    const at = performance.now();
    cells.forEach((plant, cell) => {
      if (plant === this.now[cell]) return;
      this.was[cell] = this.now[cell]!;
      this.now[cell] = plant;
      this.since[cell] = at;
    });
  }

  seed(seat: number, cell: number) {
    this.seeds.push({ seat, cell, at: performance.now() });
    // They go as they are drawn, which a hidden page never does.
    if (this.seeds.length > this.now.length) this.seeds.shift();
  }

  cellAt(event: MouseEvent) {
    const box = this.canvas.getBoundingClientRect();
    const along = (at: number, size: number) =>
      Math.min(SIDE - 1, Math.max(0, Math.floor((at / size) * SIDE)));
    return along(event.clientY - box.top, box.height) * SIDE + along(event.clientX - box.left, box.width);
  }

  private draw(time: number) {
    const g = this.canvas.getContext("2d")!;
    const s = this.canvas.width / SIDE;
    const at = (cell: number) => [((cell % SIDE) + 0.5) * s, (Math.floor(cell / SIDE) + 0.5) * s] as const;
    const dot = (x: number, y: number, r: number) => {
      g.moveTo(x + r, y);
      g.arc(x, y, r, 0, Math.PI * 2);
    };
    g.fillStyle = "#2a1c17";
    g.fillRect(0, 0, this.canvas.width, this.canvas.width);
    g.fillStyle = "#46322a";
    g.beginPath();
    for (let cell = 0; cell < SIDE * SIDE; cell++) dot(...at(cell), s * 0.07);
    g.fill();

    const bodies: [number, number, number][][] = PLANTS.map(() => []);
    for (let cell = 0; cell < SIDE * SIDE; cell++) {
      const grown = calm.matches ? 1 : Math.min(1, (time - this.since[cell]!) / GROWS_MS);
      const size = (part: number) => s * 0.74 * part;
      const [x, y] = at(cell);
      if (this.now[cell]) bodies[this.now[cell]! - 1]!.push([x, y, size(1 - (1 - grown) ** 3)]);
      if (this.was[cell] && grown < 1) bodies[this.was[cell]! - 1]!.push([x, y, size(1 - grown)]);
    }
    bodies.forEach((body, seat) => {
      const [fill, shade] = PLANTS[seat]!;
      for (const [color, drop, more] of [[shade, s * 0.16, s * 0.05], [fill, 0, 0]] as const) {
        g.fillStyle = color;
        g.beginPath();
        for (const [x, y, r] of body) dot(x, y + drop, r + more);
        g.fill();
      }
    });
    this.flowers(g, s, at, dot, time);

    this.seeds = this.seeds.filter((seed) => time - seed.at < 700);
    for (const { seat, cell, at: planted } of this.seeds) {
      const part = (time - planted) / 700;
      g.strokeStyle = PLANTS[seat]![2];
      g.globalAlpha = 1 - part;
      g.lineWidth = s * 0.16;
      g.beginPath();
      dot(...at(cell), s * (0.4 + 2.2 * part));
      g.stroke();
      g.globalAlpha = 1;
    }
    if (this.aim !== undefined && this.mine !== undefined) {
      const [x, y] = at(this.aim);
      g.strokeStyle = PLANTS[this.mine]![2];
      g.lineWidth = Math.max(2, s * 0.12);
      g.beginPath();
      g.roundRect(x - 1.5 * s, y - 1.5 * s, 3 * s, 3 * s, s);
      g.stroke();
    }
  }

  /** Settled ground blooms. Each seat has its own number of petals, so plants
   * can be told apart without their colors. */
  private flowers(
    g: CanvasRenderingContext2D,
    s: number,
    at: (cell: number) => readonly [number, number],
    dot: (x: number, y: number, r: number) => void,
    time: number,
  ) {
    for (let cell = 0; cell < SIDE * SIDE; cell++) {
      const plant = this.now[cell]!;
      if (!plant || !BLOOMS[cell]) continue;
      if (around(cell, 1).some((near) => this.now[near] !== plant)) continue;
      const age = Math.min(1, (time - this.since[cell]!) / 1200);
      const [x, y] = at(cell);
      const petals = plant + 2;
      const sway = calm.matches ? 0 : Math.sin(time / 900 + cell) * 0.2;
      g.fillStyle = PLANTS[plant - 1]![2];
      g.beginPath();
      for (let i = 0; i < petals; i++) {
        const turn = sway + (i / petals) * Math.PI * 2;
        dot(x + Math.cos(turn) * s * 0.36 * age, y + Math.sin(turn) * s * 0.36 * age, s * 0.17 * age);
      }
      g.fill();
      g.fillStyle = PLANTS[plant - 1]![1];
      g.beginPath();
      dot(x, y, s * 0.17 * age);
      g.fill();
    }
  }
}
