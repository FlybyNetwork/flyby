// The six drawings of what is built in. Each follows from the clock alone, so it never starts again. Yellow is only what
// is on its way.

import { clamp, ease, HOT, INK } from "./passage.ts";
import { still } from "./still.ts";

interface Paper { c: CanvasRenderingContext2D; w: number; h: number; /** The session's height, and Stellar's. */ up: number; low: number; /** Where now is, from the left. */ head: number }
export interface Mark { at: number; price: number }

/** What the drawing of the price shows. Times are the session's, in milliseconds. */
export const line = { marks: [] as Mark[], /** From this page's clock to the session's. */ skew: -Infinity, /** Known all the way across. */ isWhole: false, isStopped: false };
/** How much of the past is across the box. */
export const SPAN = 54_000;
/** Drawn this late, so that the next price is known before the line gets to it. */
const LATE = 1000;
/** The least the picture is high, as a part of the price, so that a still market looks still. */
const LEAST = 0.0004;

/** The same number for the same input, between 0 and 1. */
const chance = (n: number) => {
  n = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  n = Math.imul(n ^ (n >>> 13), 0xc2b2ae35);
  return ((n ^ (n >>> 16)) >>> 0) / 2 ** 32;
};
const turn = (t: number, round: number) => ((t % round) + round) % round;
const mix = (a: number, b: number, share: number) => a + (b - a) * share;
/** Up at one moment and down again at another. */
const during = (t: number, from: number, to: number, takes = 0.4) => ease((t - from) / takes) - ease((t - to) / takes);
type Spot = [x: number, y: number];

function stroke(c: CanvasRenderingContext2D, colour: string, alpha: number, ...lines: [number, number, number, number][]) {
  if (lines.length) c.beginPath();
  for (const [x, y, to, down] of lines) {
    c.moveTo(x, y);
    c.lineTo(to, down);
  }
  c.strokeStyle = `rgb(${colour} / ${alpha})`;
  c.stroke();
}
function square(c: CanvasRenderingContext2D, x: number, y: number, hot = 1, half = 4.5) {
  const light = c.createRadialGradient(x, y, 0, x, y, 22);
  light.addColorStop(0, `rgb(${HOT} / ${0.26 * hot})`);
  light.addColorStop(1, `rgb(${HOT} / 0)`);
  c.fillStyle = light;
  c.fillRect(x - 22, y - 22, 44, 44);
  c.beginPath();
  c.roundRect(x - half, y - half, 2 * half, 2 * half, 1.5);
  c.fillStyle = "#0f1011";
  c.fill();
  c.fillStyle = `rgb(${HOT} / ${0.6 * hot})`;
  c.fill();
  stroke(c, INK, 0.55 * (1 - hot));
  stroke(c, HOT, hot);
}
function shape(c: CanvasRenderingContext2D, spots: Spot[], alpha: number, fill = 0) {
  c.beginPath();
  for (const spot of spots) c.lineTo(...spot);
  c.closePath();
  c.fillStyle = `rgb(${INK} / ${fill})`;
  if (fill) c.fill();
  stroke(c, INK, alpha);
}

/** Tokens go from hand to hand, in from Stellar's line below and out to it. Each step is a column and a row; row -1 is that line. */
const HANDS: Spot[] = [[-4, -1], [-4, 0], [-3, 0], [-3, 1], [-2, 2], [-1, 2], [-1, 1], [0, 0], [1, 0], [1, 1], [2, 2], [3, 2], [3, 1], [4, 0], [4, -1]];

let [shown, lowest, highest, drawn] = [0, 0, 0, 0];
const drawings: Record<string, (paper: Paper, t: number) => void> = {
  tokens({ c, w, h, low }, t) {
    const size = h * 0.147;
    const wide = size * Math.sqrt(3);
    const at = ([i, j]: Spot): Spot => (j < 0 ? [w / 2 + i * wide, low] : [w / 2 + (i + (j & 1) / 2) * wide, low - size * (1.75 + j * 1.5)]);
    const ends = Math.ceil(w / wide / 2) + 1;
    const line = Array.from({ length: Math.max(1, ends - 5) }, (_, i) => i + 5);
    const way: Spot[] = [...line.map((i): Spot => [-i, -1]).reverse(), ...HANDS, ...line.map((i): Spot => [i, -1])];
    const step = turn(t / 0.9, way.length - 1);
    stroke(c, INK, 0.26, [0, low, w, low]);
    for (let j = 0; j < 3; j++) for (let i = -ends; i <= ends; i++) {
      const since = step - way.findIndex((spot) => spot[0] === i && spot[1] === j);
      const lit = since > step ? 0 : ease((since + 0.4) / 0.4) * Math.exp(-Math.max(0, since - 0.3) * 0.9);
      const [x, y] = at([i, j]);
      shape(c, [0, 1, 2, 3, 4, 5].map((k): Spot => [x + (size - 2) * Math.sin((k * Math.PI) / 3), y - (size - 2) * Math.cos((k * Math.PI) / 3)]), 0.2 + 0.7 * lit, 0.13 * lit);
    }
    // Others pay each other meanwhile.
    for (let k = 0; k < 6; k++) {
      const pace = t / 1.6 + k * 0.61;
      const [n, q] = [Math.floor(pace), turn(pace, 1)];
      const from: Spot = [Math.floor((chance(n * 7 + k) - 0.5) * 2 * ends), Math.floor(chance(n * 5 + k + 90) * 3)];
      const [x, y] = at(from);
      c.beginPath();
      c.arc(x + (chance(n * 3 + k + 50) > 0.5 ? wide : -wide) * ease((q - 0.15) / 0.7), y, 1.75, 0, 7);
      c.fillStyle = `rgb(${INK} / ${0.6 * during(q, 0, 0.85, 0.15)})`;
      c.fill();
    }
    const [a, b] = [at(way[Math.floor(step)]!), at(way[Math.floor(step) + 1]!)];
    const gone = ease((step % 1) / 0.7);
    square(c, mix(a[0], b[0], gone), mix(a[1], b[1], gone));
  },
  /** Every beat calls the contract above. The ones to come are known. */
  timers({ c, w, up, low, head }, t) {
    const [beat, speed] = [0.6, 22];
    const x = (n: number) => head - (t - n * beat) * speed;
    const now = Math.floor(t / beat);
    const call = (age: number) => ease(age / 0.12) * Math.exp(-Math.max(0, age - 0.12) * 3.4);
    for (let n = now + Math.ceil((w - head) / speed / beat); x(n) > 0; n--) {
      const age = t - n * beat;
      const rest = 7 + 17 * ease(age / 0.5);
      const high = rest + (low - up - 5 - rest) * call(age);
      stroke(c, INK, 0.32 + 0.33 * ease(age / 0.5), [x(n), low, x(n), low - high]);
      if (age > 0 && age < 2) stroke(c, HOT, call(age), [x(n), low, x(n), low - high]);
    }
    stroke(c, INK, 0.26, [0, low, w, low]);
    square(c, head, up, call(t - now * beat));
  },
  /** Every cell turns over until 32 bytes have settled, and a check runs over them. */
  random({ c, w, h }, t) {
    const [round, rows] = [8, 6];
    const pitch = h / 6.6;
    const across = 2 * Math.ceil(w / pitch / 2) + 2;
    const [left, top] = [w / 2 - (across / 2) * pitch, (h - rows * pitch) / 2];
    const [k, q] = [Math.floor(t / round), turn(t, round)];
    const [first, all] = [w / 2 - 4.5 * pitch, 9 * pitch];
    const check = first + clamp((q - 4.2) / 2.2) * all;
    for (let n = 0; n < across * rows; n++) {
      const [i, j] = [Math.floor(n / rows), n % rows];
      const isValue = Math.abs(i - across / 2 + 0.5) < 4 && j > 0 && j < 5;
      const [x, y] = [left + (i + 0.5) * pitch, top + (j + 0.5) * pitch];
      const wait = i / across + 0.25 * chance(n);
      const rolls = ease((q - wait) / 0.4) - ease((q - 2.2 - wait * 1.3) / 0.5);
      const beat = t * 5 + 7 * chance(n + 999);
      const any = mix(chance(n * 7919 + Math.floor(beat)), chance(n * 7919 + Math.floor(beat) + 1), ease(beat % 1));
      const value = mix(chance(n + (q < 2.2 ? k - 1 : k) * 5000), any, rolls);
      const lit = isValue && check > x ? ease((q - 4.2 - ((x - first) / all) * 2.2) / 0.25) * (1 - ease(q - 7)) : 0;
      const half = pitch * 0.35;
      shape(c, [[x - half, y - half], [x + half, y - half], [x + half, y + half], [x - half, y + half]], (isValue ? 0.34 : 0.14) + 0.4 * lit, (0.02 + 0.32 * value ** 2) * (isValue ? 1 : 0.35) + 0.4 * lit * value);
    }
    const isOn = during(q, 4, 6.3, 0.3);
    c.globalAlpha = isOn;
    stroke(c, HOT, 0.8, [check, top + pitch * 0.7, check, top + 5.3 * pitch]);
    square(c, check, top + 5.3 * pitch, 1, 3.5);
    c.globalAlpha = 1;
  },
  prices({ c, w, up, low }, t) {
    const passed = t - drawn;
    drawn = t;
    stroke(c, INK, 0.26, [0, low, w, low]);
    // At Pause it is the moment of the last price, which is the figure below. So it never gets too old.
    const now = still.isPaused ? line.marks.at(-1)?.at ?? 0 : performance.now() + line.skew - LATE;
    // Nobody asked for a while, as the page was in the background.
    const isOld = !line.isStopped && now - (line.marks.at(-1)?.at ?? 0) > 8000;
    if (!line.isWhole || isOld) return void (shown = 0);
    const end = w - 26;
    const x = (at: number) => end - ((now - at) / SPAN) * end;
    const { marks } = line;
    let i = 1;
    /** Asked from the oldest on. */
    const price = (at: number) => {
      while (i < marks.length - 1 && marks[i]!.at < at) i++;
      const [a, b] = [marks[i - 1]!, marks[i] ?? marks[i - 1]!];
      return a.price + (b.price - a.price) * clamp((at - a.at) / (b.at - a.at || 1));
    };
    const first = marks.findLastIndex((m) => m.at < now - SPAN);
    const [last, past] = [marks.findLast((m) => m.at <= now) ?? marks[0]!, marks.slice(Math.max(0, first)).filter((m) => m.at <= now)];
    const all = [...past, last].map((m) => m.price);
    const middle = (Math.min(...all) + Math.max(...all)) / 2;
    const half = Math.max(Math.max(...all) - middle, (middle * LEAST) / 2);
    const near = shown && passed < 1 && !still.matches ? 1 - Math.exp(-passed * 1.6) : 1;
    lowest += (middle - half - lowest) * near;
    highest += (middle + half - highest) * near;
    shown = still.matches ? 1 : Math.min(1, shown + passed / 0.9 + 0.001);
    const y = (price: number) => low - 10 - (low - 10 - up) * clamp((price - lowest) / (highest - lowest));
    const down: [number, number, number, number][] = [];
    for (let at = Math.ceil((now - SPAN) / 800) * 800; at < now; at += 800) down.push([x(at), y(price(at)), x(at), low]);
    stroke(c, INK, 0.24 * ease(shown), ...down);
    const tip = y(price(now));
    c.beginPath();
    for (const m of past) c.lineTo(x(m.at), y(m.price));
    c.lineTo(end, tip);
    stroke(c, INK, 0.95 * ease(shown));
    c.globalAlpha = ease(shown);
    square(c, end, tip, line.isStopped ? 0 : 1);
    c.globalAlpha = 1;
  },
  /** A commit comes down, and what it sets off is in the same transaction. */
  actions({ c, w, up, low, head }, t) {
    const [round, speed] = [5.4, 22];
    stroke(c, INK, 0.26, [0, low, w, low], [head, up, w, up]);
    stroke(c, INK, 0.95, [0, up, head, up]);
    for (let k = Math.floor(t / round); head - (t - k * round) * speed > -60; k--) {
      const age = t - k * round;
      const x = head - age * speed;
      const [fall, reach, box] = [ease(age / 1.2), ease((age - 1.2) / 0.8), ease((age - 0.8) / 0.8)];
      const y = up + (low - up) * fall;
      stroke(c, INK, 0.4, [x, up, x, y]);
      c.beginPath();
      c.roundRect(x - 13, low - 13, 66, 26, 4);
      stroke(c, INK, 0.38 * box);
      stroke(c, INK, 0.75 * clamp(reach * 9), [x, low, x + 36 * reach, low]);
      c.beginPath();
      c.arc(x + 40, low, 4, 0, 7);
      c.fillStyle = `rgb(247 248 248 / ${0.5 * ease((age - 1.8) / 0.3) * Math.exp(-Math.max(0, age - 2.1))})`;
      c.fill();
      stroke(c, INK, 0.85 * ease((age - 1.7) / 0.4));
      square(c, x, y, 1 - 0.999 * ease((age - 1.6) / 2));
    }
    square(c, head, up);
  },
  /** Block by block the session goes dark. An hour later, the ring, its data is back on Stellar; then a session takes it again. */
  out({ c, w, h }, t) {
    const q = turn(t, 18);
    const u = h / 10.4;
    const at = (x: number, y: number, z: number, [left, top]: Spot): Spot => [left + (x - y) * u * 0.87, top + (x + y) * u * 0.5 - z * u];
    const [session, home]: Spot[] = [[w / 2 - 6.4 * u, h * 0.67], [w / 2 + 6.4 * u, h * 0.72]] as [Spot, Spot];
    const floor: [number, number, number, number][] = [];
    for (let i = -40; i <= 40; i += 4) floor.push([...at(i, -40, 0, session!), ...at(i, 40, 0, session!)], [...at(-40, i, 0, session!), ...at(40, i, 0, session!)]);
    stroke(c, INK, 0.08, ...floor);
    const size = 1.65;
    for (let n = 0; n < 18; n++) {
      const [x, y, z] = [(Math.floor(n / 3) % 3) - 1.5, (n % 3) - 1.5, Math.floor(n / 9)].map((v) => v * 1.9) as [number, number, number];
      const spot = (i: number, j: number, k: number) => at(x + i * size, y + j * size, z + k * size, session!);
      const isDark = ease((q - 3 - (17 - n) * 0.13) / 0.4) - ease((q - 14 - n * 0.1) / 0.4);
      c.beginPath();
      for (const corner of [spot(0, 0, 1), spot(1, 0, 1), spot(1, 0, 0), spot(1, 1, 0), spot(0, 1, 0), spot(0, 1, 1)]) c.lineTo(...corner);
      c.closePath();
      c.fillStyle = "#0f1011";
      c.fill();
      for (const to of [spot(0, 1, 1), spot(1, 0, 1), spot(1, 1, 0)]) {
        c.moveTo(...spot(1, 1, 1));
        c.lineTo(...to);
      }
      stroke(c, INK, 0.7 * (1 - isDark));
      c.setLineDash([2, 3]);
      stroke(c, INK, 0.3 * isDark);
      c.setLineDash([]);
    }
    const moved = ease((q - 10) / 1.7) - ease((q - 14.6) / 1.7);
    for (const r of [1.6, 1.2]) shape(c, [at(-r, -r, 0, home!), at(r, -r, 0, home!), at(r, r, 0, home!), at(-r, r, 0, home!)], (r > 1.5 ? 0.5 : 0.25) + 0.45 * moved);
    const isAsked = during(q, 5.6, 11.4, 0.6);
    for (const [share, alpha] of [[1, 0.18], [clamp((q - 6) / 3.9), 0.95]] as const) {
      c.beginPath();
      for (let i = 0; i <= 60; i++) c.lineTo(...at(2.8 * Math.cos((i / 30) * share * Math.PI - 2.36), 2.8 * Math.sin((i / 30) * share * Math.PI - 2.36), 0, home!));
      stroke(c, INK, alpha * isAsked);
    }
    const [a, b] = [at(0, 0, 3.9, session!), at(0, 0, 0.3, home!)];
    square(c, mix(a[0], b[0], moved), mix(a[1], b[1], moved) - Math.sin(Math.PI * moved) * u);
  },
};

/** The moment that says most, for who wants no motion. */
const STILL: Record<string, number> = { tokens: 7.7, timers: 60.08, random: 5.4, actions: 7.6, out: 10.8 };
const boxes = [...document.querySelectorAll<HTMLCanvasElement>(".art")].map((canvas, i) => {
  const c = canvas.getContext("2d")!;
  const box = { isSeen: false, isDone: false, paint: (_t: number) => {} };
  new ResizeObserver(() => {
    const [w, h, sharp] = [canvas.clientWidth, canvas.clientHeight, Math.min(2, devicePixelRatio)];
    [canvas.width, canvas.height] = [w * sharp, h * sharp];
    c.setTransform(sharp, 0, 0, sharp, 0, 0);
    const paper = { c, w, h, up: Math.round(h * 0.17) + 0.5, low: Math.round(h * 0.86) + 0.5, head: Math.round(w * 0.74) };
    const name = canvas.dataset.art!;
    box.paint = (t) => {
      c.clearRect(0, 0, w, h);
      drawings[name]!(paper, name === "prices" ? t : still.matches ? STILL[name]! : t + 100 + i * 3.7);
      box.isDone = name !== "prices" || shown === 1;
    };
    box.paint(performance.now() / 1000);
  }).observe(canvas);
  new IntersectionObserver(([e]) => (box.isSeen = e!.isIntersecting)).observe(canvas);
  return box;
});
// All were painted when the page came, and not at that moment.
still.addEventListener("change", () => { for (const box of boxes) box.isDone = false; });
requestAnimationFrame(function loop(now) {
  for (const box of boxes) if (box.isSeen && !(still.matches && box.isDone)) box.paint(now / 1000);
  requestAnimationFrame(loop);
});
