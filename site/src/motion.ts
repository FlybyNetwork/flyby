// The six drawings of what is built in. Each is a line of time: it follows from the clock alone, so it never starts again,
// and what is over leaves by the edge. Yellow is only what is on its way.

import { clamp, ease, HOT, INK } from "./passage.ts";

interface Paper { c: CanvasRenderingContext2D; w: number; /** The session's height, and Stellar's. */ up: number; low: number; /** Where now is, from the left. */ head: number }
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
/** A line through what `y` says of each moment, with finer ones down from it. */
function trail({ c, w, low, head }: Paper, t: number, speed: number, y: (t: number) => number, isGap?: (t: number) => boolean) {
  const down: [number, number, number, number][] = [];
  const step = 1 / speed;
  c.beginPath();
  c.moveTo(head, y(t));
  for (let n = Math.floor(t / step); n * step > t - head / speed; n--) {
    const [x, high, gap] = [head - (t - n * step) * speed, y(n * step), isGap?.(n * step)];
    if (gap && turn(n, 7) > 2) c.moveTo(x, high);
    else c.lineTo(x, high);
    if (!gap && n % 6 === 0 && high < low - 1) down.push([x, high, x, low]);
  }
  stroke(c, INK, 0.95);
  stroke(c, INK, 0.24, ...down);
  stroke(c, INK, 0.26, [0, low, w, low]);
}

/** What someone holds: a deposit, a payment in one block after another, a cash-out. */
const held = (t: number) => {
  const q = turn(t, 17);
  let sum = ease((q - 0.5) / 1.1);
  for (let i = 0; i < 13; i++) sum -= (0.025 + 0.05 * chance(i)) * ease((q - 2.4 - i * 0.75 - chance(i + 40) * 0.4) / 0.14);
  return sum * (1 - ease((q - 12.9) / 1.1));
};
/** The data on a session: up, while blocks come, then nothing, then back on Stellar. */
const away = (t: number) => ((q) => ease(q / 1.1) - ease((q - 11) / 1.1))(turn(t, 17));
const silent = (t: number) => ((q) => clamp((q - 6) / 0.5) - clamp((q - 11) / 0.5))(turn(t, 17));

let [shown, lowest, highest, drawn] = [0, 0, 0, 0];
const drawings: Record<string, (paper: Paper, t: number) => void> = {
  tokens(paper, t) {
    const y = (t: number) => paper.low - (paper.low - paper.up) * held(t);
    trail(paper, t, 22, y);
    square(paper.c, paper.head, y(t));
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
  /** 32 bytes turn over, and a proof goes along them. */
  random({ c, w, up, low }, t) {
    const round = 8;
    const [k, q] = [Math.floor(t / round), turn(t, round)];
    const gap = w / 32;
    const at = (q: number) => -12 + ((q - 3) / 3.6) * (w + 24);
    for (let i = 0; i < 32; i++) {
      const x = (i + 0.5) * gap;
      const [old, next] = [k - 1, k].map((k) => 0.1 + 0.9 * chance(k * 32 + i)) as [number, number];
      const high = (low - up) * (old + (next - old) * ease((q - i * 0.045) / 0.9));
      const since = q - 3 - ((x + 12) / (w + 24)) * 3.6;
      const lit = [since, since + round].reduce((sum, s) => sum + ease(s / 0.2) * Math.exp(-Math.max(0, s) * 0.7), 0);
      stroke(c, INK, 0.28 + 0.67 * Math.min(1, lit), [x, low, x, low - high]);
    }
    stroke(c, INK, 0.26, [0, low, w, low]);
    square(c, at(q), low);
  },
  prices({ c, w, up, low }, t) {
    const passed = t - drawn;
    drawn = t;
    stroke(c, INK, 0.26, [0, low, w, low]);
    const now = performance.now() + line.skew - LATE;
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
    const near = shown && passed < 1 ? 1 - Math.exp(-passed * 1.6) : 1;
    lowest += (middle - half - lowest) * near;
    highest += (middle + half - highest) * near;
    shown = Math.min(1, shown + passed / 0.9 + 0.001);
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
  out(paper, t) {
    const { c, up, low, head, w } = paper;
    const speed = 20;
    const y = (t: number) => low - (low - up) * away(t);
    // Stellar closes ledgers all the while.
    const ticks: [number, number, number, number][] = [];
    for (let n = Math.floor(t + (w - head) / speed); head - (t - n) * speed > 0; n--) ticks.push([head - (t - n) * speed, low, head - (t - n) * speed, low + 6]);
    stroke(c, INK, 0.3, ...ticks);
    trail(paper, t, speed, y, (t) => silent(t) > 0.5);
    for (let n = Math.floor(t / 0.4); head - (t - n * 0.4) * speed > 0; n--) {
      const q = turn(n * 0.4, 17);
      const age = t - n * 0.4;
      c.fillStyle = `rgb(${INK} / ${(0.25 + 0.6 * Math.exp(-age * 1.5)) * ease(age / 0.3)})`;
      if (q > 1.2 && q < 6) c.fillRect(head - age * speed - 2, up - 11, 4, 4);
    }
    square(c, head, y(t), 1 - silent(t));
  },
};

/** The moment that says most, for who wants no motion. */
const STILL: Record<string, number> = { tokens: 10.5, timers: 60.08, random: 5.2, actions: 7.6, out: 12.6 };
const still = matchMedia("(prefers-reduced-motion: reduce)");
const boxes = [...document.querySelectorAll<HTMLCanvasElement>(".art")].map((canvas, i) => {
  const c = canvas.getContext("2d")!;
  const box = { isSeen: false, isDone: false, paint: (_t: number) => {} };
  new ResizeObserver(() => {
    const [w, h, sharp] = [canvas.clientWidth, canvas.clientHeight, Math.min(2, devicePixelRatio)];
    [canvas.width, canvas.height] = [w * sharp, h * sharp];
    c.setTransform(sharp, 0, 0, sharp, 0, 0);
    const paper = { c, w, up: Math.round(h * 0.17) + 0.5, low: Math.round(h * 0.86) + 0.5, head: Math.round(w * 0.74) };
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
requestAnimationFrame(function loop(now) {
  for (const box of boxes) if (box.isSeen && !(still.matches && box.isDone)) box.paint(now / 1000);
  requestAnimationFrame(loop);
});
