import { toneOf } from "./table.ts";
import { type ballAt, ORDER, POCKET, pocketOf } from "./wheel.ts";

const TURN = 2 * Math.PI;
const COLOURS = {
  line: "#26282d", faint: "#17191c", edge: "#3b3e45", soft: "#8a8f98", ink: "#f7f8f8", accent: "#fdda24", ground: "#08090a",
  red: "#8c2f39", black: "#15171a", zero: "#1f5a48",
  redCell: "#2b1216", blackCell: "#0c0d0f", zeroCell: "#0d211b",
};
/** Radii, as parts of the largest one: the countdown, the ball's track, the ring of numbers, the pockets and the hub. */
const R = { dial: 0.985, track: 0.905, numbers: 0.85, cells: 0.72, floor: 0.585, cone: 0.545, hub: 0.4 };
const REST = 0.655;

export interface Scene {
  /** How far the wheel has turned. */
  turned: number;
  ball?: ReturnType<typeof ballAt>;
  /** From 0 to 1, as the ball comes and goes. */
  shown: number;
  /** The part of the time for bets that is left, and nothing while the ball runs. */
  left?: number;
  /** The number the ball rests on, and from 0 to 1 how much it stands out. */
  won?: number;
  glow: number;
}

/** Returns what draws the wheel into `canvas`, as large as the page has it. */
export function startWheel(canvas: HTMLCanvasElement) {
  const c = canvas.getContext("2d")!;
  let size = 0;
  const fit = () => {
    const wide = Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 3));
    if (wide !== canvas.width) canvas.width = canvas.height = wide;
    size = wide / 2;
  };
  new ResizeObserver(fit).observe(canvas);
  fit();

  const ring = (radius: number, colour: string, width = 1) => {
    c.beginPath();
    c.arc(0, 0, radius * size, 0, TURN);
    c.strokeStyle = colour;
    c.lineWidth = width * thin;
    c.stroke();
  };
  const spoke = (angle: number, from: number, to: number) => {
    const [x, y] = [Math.sin(angle) * size, -Math.cos(angle) * size];
    c.moveTo(x * from, y * from);
    c.lineTo(x * to, y * to);
  };
  const sector = (at: number, inner: number, outer: number) => {
    c.beginPath();
    c.arc(0, 0, outer * size, at - POCKET / 2 - TURN / 4, at + POCKET / 2 - TURN / 4);
    c.arc(0, 0, inner * size, at + POCKET / 2 - TURN / 4, at - POCKET / 2 - TURN / 4, true);
    c.closePath();
  };
  let thin = 1;

  function dial(left?: number) {
    c.beginPath();
    for (let i = 0; i < 110; i++) if (i % 10) spoke((i / 110) * TURN, 0.968, R.dial);
    c.strokeStyle = COLOURS.line;
    c.lineWidth = thin;
    c.stroke();
    c.beginPath();
    for (let i = 0; i < 11; i++) spoke((i / 11) * TURN, 0.955, R.dial);
    c.strokeStyle = left === undefined ? COLOURS.edge : COLOURS.soft;
    c.stroke();
    ring(R.dial, COLOURS.line);
    if (!left) return;
    c.beginPath();
    c.arc(0, 0, R.dial * size, -TURN / 4, -TURN / 4 + left * TURN);
    c.strokeStyle = COLOURS.accent;
    c.lineWidth = Math.max(2 * thin, size * 0.0075);
    c.stroke();
  }

  function pins() {
    c.beginPath();
    for (let i = 0; i < 8; i++) {
      const at = ((i + 0.5) / 8) * TURN;
      const [x, y] = [Math.sin(at) * R.track * size, -Math.cos(at) * R.track * size];
      const [along, across] = [size * (i % 2 ? 0.022 : 0.011), size * (i % 2 ? 0.007 : 0.011)];
      const [sin, cos] = [Math.sin(at), Math.cos(at)];
      for (const [k, [a, b]] of [[along, 0], [0, across], [-along, 0], [0, -across]].entries()) {
        c[k ? "lineTo" : "moveTo"](x + a! * cos - b! * sin, y + a! * sin + b! * cos);
      }
      c.closePath();
    }
    c.strokeStyle = COLOURS.edge;
    c.lineWidth = thin;
    c.stroke();
  }

  function numbers({ won, glow }: Scene) {
    c.font = `500 ${size * 0.054}px "Geist Variable", system-ui, sans-serif`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    ORDER.forEach((number, i) => {
      const at = i * POCKET;
      const tone = toneOf(number);
      c.globalAlpha = won === undefined || won === number ? 1 : 1 - 0.55 * glow;
      sector(at, R.cells, R.numbers);
      c.fillStyle = COLOURS[tone];
      c.fill();
      sector(at, R.floor, R.cells);
      c.fillStyle = COLOURS[`${tone}Cell`];
      c.fill();
      c.save();
      c.rotate(at);
      c.fillStyle = COLOURS.ink;
      c.fillText(String(number), 0, -((R.numbers + R.cells) / 2) * size);
      c.restore();
    });
    c.globalAlpha = 1;
    c.beginPath();
    for (let i = 0; i < ORDER.length; i++) spoke((i + 0.5) * POCKET, R.floor, R.numbers);
    c.strokeStyle = COLOURS.edge;
    c.lineWidth = thin;
    c.stroke();
    c.beginPath();
    for (let i = 0; i < ORDER.length; i++) spoke((i + 0.5) * POCKET, R.cone, R.floor);
    c.strokeStyle = COLOURS.line;
    c.stroke();
    ring(R.numbers, COLOURS.edge);
    ring(R.cells, COLOURS.edge);
    ring(R.floor, COLOURS.edge);
    ring(R.cone, COLOURS.line);
    if (won === undefined || !glow) return;
    c.globalAlpha = glow;
    sector(pocketOf(won), R.floor, R.numbers);
    c.strokeStyle = COLOURS.accent;
    c.lineWidth = 2 * thin;
    c.stroke();
    c.globalAlpha = 1;
  }

  function hub() {
    ring(R.hub, COLOURS.line);
    c.beginPath();
    for (let i = 0; i < 4; i++) spoke((i / 4) * TURN, R.hub, R.hub + 0.05);
    c.strokeStyle = COLOURS.edge;
    c.lineWidth = thin;
    c.stroke();
  }

  function ball({ ball, turned, shown }: Scene) {
    if (!ball || !shown) return;
    const radius = (REST + (R.track - REST) * ball.height) * size;
    const at = ball.angle + turned - TURN / 4;
    if (ball.speed > 0.05) {
      // It runs against the wheel, so what is behind it is clockwise.
      const long = 1.1 * ball.speed;
      const tail = c.createConicGradient(at, 0, 0);
      tail.addColorStop(0, "#f7f8f866");
      tail.addColorStop(long / TURN / 3, "#f7f8f826");
      tail.addColorStop(long / TURN, "#f7f8f800");
      c.globalAlpha = shown;
      c.beginPath();
      c.arc(0, 0, radius, at, at + long);
      c.strokeStyle = tail;
      c.lineWidth = size * 0.02;
      c.stroke();
    }
    c.globalAlpha = shown;
    c.beginPath();
    c.arc(Math.cos(at) * radius, Math.sin(at) * radius, size * 0.0195, 0, TURN);
    c.fillStyle = COLOURS.ink;
    c.fill();
    c.strokeStyle = COLOURS.ground;
    c.lineWidth = 1.5 * thin;
    c.stroke();
    c.globalAlpha = 1;
  }

  return (scene: Scene) => {
    thin = canvas.width / Math.max(1, canvas.clientWidth);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, canvas.width, canvas.height);
    c.translate(size, size);
    dial(scene.left);
    ring(0.955, COLOURS.faint);
    pins();
    c.save();
    c.rotate(scene.turned);
    numbers(scene);
    hub();
    c.restore();
    ball(scene);
  };
}
