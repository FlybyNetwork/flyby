/** One example tap on a timeline that zooms from its first instants out to Stellar's ledgers. */

const SHORT = 0.09;
const LONG = 34;
/** Seconds after the tap. Only the first two are measured; the rest is an example. */
const IN_BLOCK = 0.07;
const FIXED = 0.483;
const COLUMN_FROM = 7;
const TOUCHED = 9.2;
const CASHED = 15;
const PAID = 22;
const LEDGER = 5;
const FIRST_LEDGER = 2;
/** How much of the zoom each step stands at. */
const STEPS = [0, 0.11, 0.36, 0.86, 1];
const BLOCK = 0.01;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function startTravel() {
  const canvas = $<HTMLCanvasElement>("timeline");
  const pen = canvas.getContext("2d")!;
  const slider = $<HTMLInputElement>("zoom");
  const steps = [...document.querySelectorAll<HTMLButtonElement>("#steps button")];
  const style = getComputedStyle(canvas);
  const colour = (name: string) => style.getPropertyValue(`--${name}`).trim();
  const [ink, paper, mark, dim, faint] = ["ink", "paper", "mark", "edge", "faint"].map(colour) as [string, string, string, string, string];
  let zoom = 0;
  let moving = 0;

  function draw() {
    const { clientWidth: width, clientHeight: height } = canvas;
    const scale = devicePixelRatio;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    const small = width < 640;
    const span = SHORT * (LONG / SHORT) ** zoom;
    const left = small ? 18 : 60;
    const x = (s: number) => left + (s / span) * (width - left - (small ? 18 : 60));
    const last = (x(0) * -1 + width) / (x(1) - x(0));
    const [session, stellar] = [height * 0.36, height * 0.76];
    const text = (s: string, at: number, y: number, fill = ink, weight = 400, size = small ? 11 : 13) => {
      pen.font = `${weight} ${size}px "Geist Mono Variable", monospace`;
      pen.fillStyle = fill;
      const wide = pen.measureText(s).width;
      pen.fillText(s, Math.min(at, width - wide - 8), y);
    };
    const line = (ax: number, ay: number, bx: number, by: number, stroke: string, thick: number) => {
      pen.strokeStyle = stroke;
      pen.lineWidth = thick;
      pen.beginPath();
      pen.moveTo(ax, ay);
      pen.lineTo(bx, by);
      pen.stroke();
    };

    const from = -left / (x(1) - x(0));
    const gap = x(BLOCK) - x(0);
    // Closer than this the blocks run together, so they are drawn as one band.
    const solid = Math.min(1, Math.max(0, (5 - gap) / 3.5));
    if (solid < 1) {
      pen.globalAlpha = 1 - solid;
      for (let i = Math.ceil(from / BLOCK); i * BLOCK < last; i++) line(x(i * BLOCK), session - 22, x(i * BLOCK), session, dim, 1);
      pen.globalAlpha = 1;
    }
    pen.fillStyle = dim;
    pen.globalAlpha = solid;
    pen.fillRect(0, session - 22, width, 22);
    pen.globalAlpha = 1;
    line(0, session, width, session, faint, 1);
    line(0, stellar, width, stellar, faint, 1);
    for (let s = FIRST_LEDGER; s < last; s += LEDGER) {
      const w = Math.min(26, (x(LEDGER) - x(0)) * 0.6);
      pen.fillStyle = ink;
      pen.fillRect(x(s) - w / 2, stellar - w / 2, w, w);
    }

    const shown = zoom > 0.7 ? Math.min(1, (zoom - 0.7) / 0.1) : 0;
    pen.globalAlpha = shown;
    pen.fillStyle = mark;
    pen.fillRect(x(COLUMN_FROM), session - 74, x(COLUMN_FROM + 5) - x(COLUMN_FROM), 30);
    if (zoom > 0.97) {
      pen.setLineDash([4, 5]);
      line(x(CASHED), session, x(PAID), stellar, mark, 1.5);
      pen.setLineDash([]);
      const w = Math.min(26, (x(LEDGER) - x(0)) * 0.6) + 8;
      pen.fillStyle = mark;
      pen.fillRect(x(PAID) - w / 2, stellar - w / 2, w, w);
    }
    pen.globalAlpha = 1;

    const events: [number, string, string, number][] = [[0, "Tap", "", 0]];
    // A name is left out where it would run into the next.
    if (x(IN_BLOCK) - x(0) > 30) events.push([IN_BLOCK, "In a block", "70 ms", 0]);
    if (x(FIXED) - x(0) > 40 && x(FIXED) < width) events.push([FIXED, "Odds fixed", "483 ms", 0]);
    if (shown) events.push([TOUCHED, "Line touches, paid", "", shown]);
    if (zoom > 0.97) events.push([CASHED, "Withdraw", "", 1]);
    for (const [at, name, note, alpha] of events) {
      if (alpha) pen.globalAlpha = alpha;
      pen.fillStyle = mark;
      pen.beginPath();
      pen.arc(x(at), session, 5, 0, 7);
      pen.fill();
      pen.strokeStyle = paper;
      pen.lineWidth = 2;
      pen.stroke();
      const tall = at === CASHED ? -32 : 26;
      text(name, x(at) - 6, session + tall, mark, 500);
      if (note) text(note, x(at) - 6, session + tall + 18, ink);
      pen.globalAlpha = 1;
    }
    if (zoom > 0.97) text("Lands on Stellar", x(PAID) - 20, stellar + 38, mark, 500);
    text("Session", left - 6, small ? 18 : 22, ink, 500);
    text("Stellar", left - 6, stellar - 26, ink, 500);

    const blocks = Math.round(span / BLOCK).toLocaleString("en-US");
    $("span").textContent = span < 1 ? `${Math.round(span * 1000)} ms` : `${span.toFixed(span < 10 ? 1 : 0)} s`;
    $("blocks").textContent = blocks;
    const now = STEPS.reduce((best, at, i) => (Math.abs(at - zoom) < Math.abs(STEPS[best]! - zoom) ? i : best), 0);
    steps.forEach((step, i) => step.setAttribute("aria-current", i === now ? "step" : "false"));
  }

  function go(to: number) {
    cancelAnimationFrame(moving);
    const from = zoom;
    const began = performance.now();
    const time = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 400 + 1500 * Math.abs(to - from);
    const frame = () => {
      const t = time ? Math.min(1, (performance.now() - began) / time) : 1;
      zoom = from + (to - from) * (t < 0.5 ? 8 * t ** 4 : 1 - (-2 * t + 2) ** 4 / 2);
      slider.value = String(Math.round(zoom * 1000));
      draw();
      if (t < 1) moving = requestAnimationFrame(frame);
    };
    frame();
  }

  steps.forEach((step, i) => (step.onclick = () => go(STEPS[i]!)));
  slider.oninput = () => {
    cancelAnimationFrame(moving);
    zoom = Number(slider.value) / 1000;
    draw();
  };
  new ResizeObserver(draw).observe(canvas);
  void document.fonts.load('500 13px "Geist Mono Variable"').then(draw);
}
