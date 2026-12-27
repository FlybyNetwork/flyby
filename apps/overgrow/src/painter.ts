import { around, BEAT_MS, SIDE } from "./garden.ts";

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
/** An own seed without an answer is drawn for this long. */
const UNHEARD_MS = 1500;
/** Scattered cells that can bloom. */
const BLOOMS = Array.from({ length: SIDE * SIDE }, (_, cell) => (Math.sin(cell * 12.9898) * 43758.5453) % 1 > 0.62);
const calm = matchMedia("(prefers-reduced-motion: reduce)");

interface Hope {
  seat: number;
  cell: number;
  /** The cells it takes. */
  takes: number[];
  gain: number;
  at: number;
  taken?: number;
}

/** Draws the garden, easing each cell from its last plant to its new one. */
export class Painter {
  /** Where a seed would go, when one is being aimed. */
  aim: number | undefined;
  /** Where a seed waits for the next round. */
  kept: number | undefined;
  mine: number | undefined;
  private canvas: HTMLCanvasElement;
  private now = new Uint8Array(SIDE * SIDE);
  private was = new Uint8Array(SIDE * SIDE);
  private since = new Float64Array(SIDE * SIDE);
  private seeds: { seat: number; cell: number; at: number }[] = [];
  /** Own seeds that the garden does not show yet. */
  private hopes = new Set<Hope>();
  /** Where the last own seed went. */
  private sown?: number;
  private gains: { cell: number; gain: number; at: number }[] = [];
  private petals: { x: number; y: number; at: number; turn: number; seat: number }[] = [];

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
    const grown = new Map([...this.hopes].flatMap(({ takes, seat, at }) => takes.map((cell) => [cell, { plant: seat + 1, at }] as const)));
    cells.forEach((plant, cell) => {
      if (plant === this.now[cell]) return;
      this.was[cell] = this.now[cell]!;
      this.now[cell] = plant;
      // What was drawn growing since the press goes on from there.
      const hoped = grown.get(cell);
      this.since[cell] = hoped?.plant === plant ? hoped.at : at;
    });
    for (const hope of this.hopes) {
      // Neighbours grow into a cell or two of it by themselves, also on a board from just before it.
      const has = 2 * hope.takes.filter((cell) => cells[cell] === hope.seat + 1).length >= hope.takes.length;
      // What becomes of it from there on is for the garden to say, answer or not.
      if (has || at > (hope.taken ?? hope.at + UNHEARD_MS) + 2 * BEAT_MS) this.hopes.delete(hope);
    }
  }

  /** Shows an own seed before the session has it, with the cells it takes. Returns what to call once
   * the session has answered: the garden shows it from the next beat on if it was taken, else it goes. */
  sow(seat: number, cell: number, takes: number[]) {
    const gain = takes.length, hope: Hope = { seat, cell, takes, gain, at: performance.now() };
    this.hopes.add(hope);
    this.sown = cell;
    this.seeds.push(hope);
    if (gain) this.gains.push(hope);
    return (taken: boolean) => {
      if (taken) return void (hope.taken = performance.now());
      this.hopes.delete(hope);
      this.gains = this.gains.filter((gain) => gain !== hope);
    };
  }

  /** Petals in a winner's color. */
  cheer(seat: number) {
    if (calm.matches) return;
    const at = performance.now();
    this.petals = Array.from({ length: 90 }, () => ({ x: Math.random(), y: Math.random(), at: at + Math.random() * 700, turn: Math.random() * 6, seat }));
  }

  seed(seat: number, cell: number) {
    // An own one is shown since it was planted.
    if (seat === this.mine && cell === this.sown) return;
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
    for (const { seat, takes, at: planted } of this.hopes) {
      const [fill, shade] = PLANTS[seat]!;
      const grown = calm.matches ? 1 : Math.min(1, (time - planted) / GROWS_MS);
      const r = s * 0.74 * (1 - (1 - grown) ** 3);
      for (const [color, drop, more] of [[shade, s * 0.16, s * 0.05], [fill, 0, 0]] as const) {
        g.fillStyle = color;
        g.beginPath();
        for (const cell of takes) {
          const [x, y] = at(cell);
          if (this.now[cell] !== seat + 1) dot(x, y + drop, r + more);
        }
        g.fill();
      }
    }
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
    this.gains = this.gains.filter((gain) => time - gain.at < 900);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineJoin = "round";
    for (const { cell, gain, at: planted } of this.gains) {
      const part = (time - planted) / 900;
      const [x, y] = at(cell);
      g.font = `800 ${s * 1.5}px "Figtree Variable", sans-serif`;
      g.globalAlpha = Math.min(1, 3 - 3 * part);
      g.lineWidth = s * 0.3;
      g.strokeStyle = "#2a1c17";
      g.fillStyle = "#fff6dc";
      // Inside the garden also at its edge.
      const from = Math.max(y - s * (calm.matches ? 0 : 1.6 * part), s);
      const across = Math.min(this.canvas.width - 1.4 * s, Math.max(1.4 * s, x));
      g.strokeText(`+${gain}`, across, from);
      g.fillText(`+${gain}`, across, from);
      g.globalAlpha = 1;
    }
    this.petals = this.petals.filter((petal) => time - petal.at < 2600);
    for (const { x, y, at: thrown, turn, seat } of this.petals) {
      const part = Math.max(0, (time - thrown) / 2600);
      g.fillStyle = PLANTS[seat]![part * 10 % 2 < 1 ? 0 : 2];
      g.globalAlpha = Math.min(1, 4 - 4 * part);
      g.beginPath();
      g.ellipse(
        (x + Math.sin(turn + part * 7) * 0.04) * this.canvas.width, (y * 0.5 - 0.1 + part * 0.9) * this.canvas.width,
        s * 0.42, s * 0.2, turn + part * 9, 0, Math.PI * 2,
      );
      g.fill();
      g.globalAlpha = 1;
    }
    if (this.kept !== undefined && this.mine !== undefined) {
      const [x, y] = at(this.kept);
      for (const [color, r] of [[PLANTS[this.mine]![1], s * 0.85], [PLANTS[this.mine]![2], s * 0.6]] as const) {
        g.fillStyle = color;
        g.beginPath();
        dot(x, y, r);
        g.fill();
      }
    }
    for (const cell of [this.aim, this.kept]) {
      if (cell === undefined || this.mine === undefined) continue;
      const [x, y] = at(cell);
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
