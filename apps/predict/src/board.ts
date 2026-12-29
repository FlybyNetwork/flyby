// The board: the price's line up to now, and to its right one field above it and one below. A press on either is a bet.

import { eased, follow, type View } from "../../tapline/src/chart.ts";
import { type Bet, chip, PAYS, type Price, seenAt } from "./bets.ts";

/** Seconds in view before now and after it, and between two lines up and down. */
const WIDE = { past: 15, future: 13.5 }, SMALL = { past: 4.5, future: 13.5 }, COLUMN = 5;
/** What the board shows each way of its middle at least, as a part of the price: a few dollars are to look like a move. */
const LEAST = 0.0002;
/** A field that was pressed with a finger is lit this long. */
const LIT_MS = 500;
/** A result stands this long before it fades. */
const STAYS_MS = 1500, FADE_MS = 500;
const NAMES = ["paper", "ink", "text", "faint", "rule", "edge", "mark", "on-mark", "win", "loss", "panel", "cell", "cell-high"] as const;
type Name = (typeof NAMES)[number];
const FONT = '"Geist Mono Variable", monospace', WORDS = '"Geist Variable", system-ui, sans-serif';

export interface Scene {
  /** The session's clock, in milliseconds. */
  now: number;
  prices: Price[];
  bets: readonly Bet[];
  /** Whether a press is taken now. */
  isOn: boolean;
  /** Whether prices still come, so that a bet can be said to win or lose. */
  isLive: boolean;
}

const within = (n: number) => Math.min(1, Math.max(0, n));
const out = (part: number) => 1 - (1 - within(part)) ** 3;

/** Whether a bet has left the board. */
export const isGone = ({ ended, dropped }: Bet, at: number) => at > (ended ?? dropped ?? Infinity) + STAYS_MS + FADE_MS;

export class Board {
  private canvas: HTMLCanvasElement;
  private pen: CanvasRenderingContext2D;
  private box = { width: 0, height: 0 };
  private colours: Record<Name, string>;
  private view: View = { middle: 0, centre: 0, speed: 0 };
  private tip = 0;
  private drawn = 0;
  private scene?: Scene;
  /** Where the line's tip was drawn, which parts the fields. */
  private dot = { x: 0, y: 0 };
  /** Dollars that the board shows each way of its middle, and those from one line across to the next. */
  private reach = 0;
  private row = 1;
  /** From 0 to 1 with whether a press is taken. */
  private light = 0;
  private lit?: { up: boolean; at: number };
  private hover?: boolean;
  private down?: boolean;
  private aim?: boolean;
  private calm = matchMedia("(prefers-reduced-motion: reduce)");
  private prices = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  private rows = new Intl.NumberFormat("en-US");

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.pen = canvas.getContext("2d")!;
    const style = getComputedStyle(canvas);
    this.colours = Object.fromEntries(NAMES.map((name) => [name, style.getPropertyValue(`--${name}`).trim()])) as Record<Name, string>;
    const measure = () => { this.box = { width: canvas.clientWidth, height: canvas.clientHeight }; };
    new ResizeObserver(() => { measure(); if (this.scene) this.draw(this.scene); }).observe(canvas);
    measure();
    // The line may move between the finger's way down and up: it was aimed at what it went down on.
    canvas.addEventListener("pointerdown", (e) => { this.down = this.fieldAt(e.offsetX, e.offsetY); });
    canvas.addEventListener("pointermove", (e) => {
      this.hover = e.pointerType === "mouse" ? this.fieldAt(e.offsetX, e.offsetY) : undefined;
      canvas.style.cursor = this.hover === undefined || !this.scene?.isOn ? "default" : "pointer";
    });
    canvas.addEventListener("pointerleave", () => { this.hover = undefined; });
    canvas.addEventListener("blur", () => { this.aim = undefined; });
  }

  /** The field that a click bets on: true for the upper one. */
  clicked({ offsetX, offsetY }: MouseEvent) {
    const up = this.fieldAt(offsetX, offsetY) === undefined ? undefined : this.down;
    this.down = undefined;
    if (up !== undefined) this.lit = { up, at: performance.now() };
    return up;
  }

  /** The field that a key picks, and whether it bets on it. */
  keyed(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const isArrow = e.key === "ArrowUp" || e.key === "ArrowDown", isBet = e.key === "Enter" || e.key === " ";
    if (isArrow) this.aim = e.key === "ArrowUp";
    if (this.aim === undefined || (!isArrow && !isBet)) return;
    e.preventDefault();
    // A held key is one bet.
    return { up: this.aim, isBet: isBet && !e.repeat };
  }

  private get size() {
    const { width: all, height: tall } = this.box, small = all < 640, [right, low] = small ? [58, 22] : [84, 28];
    const { past, future } = small ? SMALL : WIDE, width = all - right;
    return { small, width, height: tall - low, second: width / (past + future), now: Math.round((width * past) / (past + future)) };
  }

  private fieldAt(x: number, y: number) {
    const { width, height } = this.size;
    return x > this.dot.x && x < width && y < height ? y < this.dot.y : undefined;
  }

  draw(scene: Scene) {
    this.scene = scene;
    const { canvas, pen, colours } = this, { width: all, height: tall } = this.box, dots = devicePixelRatio, last = scene.prices.at(-1);
    if (canvas.width !== Math.round(all * dots) || canvas.height !== Math.round(tall * dots)) [canvas.width, canvas.height] = [Math.round(all * dots), Math.round(tall * dots)];
    pen.setTransform(dots, 0, 0, dots, 0, 0);
    pen.clearRect(0, 0, all, tall);
    if (!last || !all || !tall) return;
    const at = performance.now(), passed = at - this.drawn, { small, width, height, second, now: middle } = this.size;
    this.drawn = at;
    this.tip = passed > 250 ? last.price : eased(this.tip, last.price, this.row, passed);
    this.zoom(scene, last.price, width / second, passed);
    follow(this.view, this.tip, 2 * this.reach, passed / 1000);
    const x = (ms: number) => middle + ((ms - scene.now) / 1000) * second, y = (price: number) => height / 2 - ((price - this.view.middle) / this.reach) * (height / 2);
    const dot = (this.dot = { x: middle, y: y(this.tip) });

    pen.save();
    pen.beginPath();
    pen.rect(0, 0, width, height);
    pen.clip();
    this.grid(x, y, dot.x, height);
    // A gap of a few tenths of a second only dims them a little.
    this.light += (Number(scene.isOn) - this.light) * (1 - Math.exp(-passed / 200));
    this.fields(dot, width, height, small);
    const seen = (bet: Bet) => (scene.isLive ? seenAt(bet, scene.prices, scene.now) : undefined);
    this.bands(scene.bets, x, y, seen, at);
    for (const bet of scene.bets) this.level(bet, x, y, at);
    // The board runs out into the ground on its left.
    const edge = pen.createLinearGradient(0, 0, Math.min(110, width / 9), 0);
    edge.addColorStop(0, colours.paper);
    edge.addColorStop(1, `${colours.paper}00`);

    pen.lineWidth = small ? 2 : 2.5;
    pen.lineJoin = "round";
    const trail = pen.createLinearGradient(0, 0, dot.x, 0);
    trail.addColorStop(0, `${colours.ink}30`);
    trail.addColorStop(0.7, colours.ink);
    pen.strokeStyle = trail;
    pen.beginPath();
    // The newest prices come from the tip to where they were.
    for (const { at, price } of scene.prices) pen.lineTo(x(at), y(this.tip + (price - this.tip) * within((scene.now - at) / 500)));
    pen.lineTo(dot.x, dot.y);
    pen.stroke();
    pen.fillStyle = edge;
    pen.fillRect(0, 0, width / 9, height);
    pen.fillStyle = pen.strokeStyle = colours.ink;
    this.circle(dot.x, dot.y, small ? 4 : 5).fill();
    pen.globalAlpha = 0.35;
    pen.lineWidth = 1;
    this.circle(dot.x, dot.y, small ? 8 : 10).stroke();
    pen.globalAlpha = 1;
    this.chips(scene.bets, x, y, dot, seen, at, small);
    pen.restore();
    this.scales(scene.now, last.price, x, y, dot, small);
  }

  private circle(x: number, y: number, radius: number) {
    this.pen.beginPath();
    this.pen.arc(x, y, radius, 0, 7);
    return this.pen;
  }

  private line(x0: number, y0: number, x1: number, y1: number) {
    const { pen } = this;
    pen.beginPath();
    pen.moveTo(x0, y0);
    pen.lineTo(x1, y1);
    pen.stroke();
  }

  private grid(x: (ms: number) => number, y: (price: number) => number, to: number, height: number) {
    const { pen, colours } = this, now = this.scene!.now, step = COLUMN * 1000;
    pen.lineWidth = 1;
    pen.strokeStyle = colours.rule;
    for (let at = Math.floor(now / step) * step; x(at) > 0; at -= step) this.line(Math.round(x(at)) + 0.5, 0, Math.round(x(at)) + 0.5, height);
    for (const price of this.lines()) this.line(0, Math.round(y(price)) + 0.5, to, Math.round(y(price)) + 0.5);
  }

  /** Shows what the line did lately and where bets began, and no more than that: quick to make room, and slow to come closer. */
  private zoom({ prices, bets, now }: Scene, price: number, seconds: number, passed: number) {
    const there = [...prices.filter(({ at }) => at > now - seconds * 1000).map((one) => one.price), ...bets.filter((bet) => !bet.ended && !bet.dropped).map(({ start }) => start)];
    const middle = this.view.middle || price, wanted = Math.max(price * LEAST, 1.25 * Math.max(...there.map((one) => Math.abs(one - middle))));
    this.reach = passed > 250 || !this.reach ? wanted : wanted + (this.reach - wanted) * Math.exp(-passed / (wanted > this.reach ? 150 : 1500));
    const about = this.reach / 5, ten = 10 ** Math.floor(Math.log10(about));
    this.row = [1, 2, 5, 10].map((one) => one * ten).find((one) => one >= about)!;
  }

  /** The prices that have a line across. */
  private lines() {
    const { row, reach, view } = this, first = Math.ceil((view.middle - reach) / row);
    return Array.from({ length: Math.floor((view.middle + reach) / row) - first + 1 }, (_, i) => (first + i) * row);
  }

  /** One above the line's height and one below it, and they move with it. */
  private fields(dot: { x: number; y: number }, width: number, height: number, small: boolean) {
    const { pen, colours } = this, left = dot.x + (small ? 12 : 16), gap = 3;
    for (const up of [true, false]) {
      const [top, bottom] = up ? [4, dot.y - gap] : [dot.y + gap, height - 4], isLit = this.lit?.up === up && performance.now() - this.lit.at < LIT_MS, isOver = this.light > 0.4 && (isLit || (this.aim ?? this.hover) === up);
      if (bottom - top < 8) continue;
      pen.fillStyle = colours[isOver ? "cell-high" : "cell"];
      pen.globalAlpha = isOver ? 0.55 : 1;
      pen.beginPath();
      pen.roundRect(left, top, width - left - 4, bottom - top, 6);
      pen.fill();
      pen.globalAlpha = 1;
      if (isOver) this.corners(left, top, width - left - 4, bottom - top);
      const [middle, centre] = [(left + width - 4) / 2, (top + bottom) / 2], size = small ? 22 : 30;
      if (bottom - top < 2.6 * size) continue;
      pen.textAlign = "center";
      pen.textBaseline = "middle";
      pen.globalAlpha = 0.35 + 0.65 * this.light;
      pen.fillStyle = isOver ? colours.ink : colours.text;
      pen.font = `500 ${size}px ${WORDS}`;
      pen.fillText(up ? "Up" : "Down", middle + size * 0.4, centre - size * 0.35);
      this.arrow(middle + size * 0.4 - pen.measureText(up ? "Up" : "Down").width / 2 - size * 0.7, centre - size * 0.38, up, size * 0.42);
      pen.font = `400 ${small ? 13 : 15}px ${FONT}`;
      pen.fillStyle = colours.faint;
      pen.fillText(`${PAYS}×`, middle, centre + size * 0.7);
      pen.globalAlpha = 1;
    }
  }

  private arrow(x: number, y: number, up: boolean, size: number) {
    const { pen } = this, way = up ? 1 : -1;
    pen.beginPath();
    pen.moveTo(x - size / 2, y + (way * size) / 2);
    pen.lineTo(x, y - (way * size) / 2);
    pen.lineTo(x + size / 2, y + (way * size) / 2);
    pen.fill();
  }

  /** As on Tapline's squares. */
  private corners(x: number, y: number, width: number, height: number) {
    const { pen } = this, long = 14;
    pen.strokeStyle = this.colours.mark;
    pen.lineWidth = 1.5;
    pen.beginPath();
    for (const [cx, sx] of [[x + 6, 1], [x + width - 6, -1]] as const) for (const [cy, sy] of [[y + 6, 1], [y + height - 6, -1]] as const) {
      pen.moveTo(cx + sx * long, cy);
      pen.lineTo(cx, cy);
      pen.lineTo(cx, cy + sy * long);
    }
    pen.stroke();
  }

  private alpha({ ended, dropped }: Bet, at: number) {
    return 1 - within((at - (ended ?? dropped ?? Infinity) - STAYS_MS) / FADE_MS);
  }

  /** Beside each level the side that wins and the one that loses. Bets on both sides of one level have none, as they would cancel out. */
  private bands(bets: readonly Bet[], x: (ms: number) => number, y: (price: number) => number, seen: (bet: Bet) => number | undefined, at: number) {
    const { pen, colours } = this;
    for (const [start, all] of Map.groupBy(bets.filter(({ ended, dropped, waits }) => !ended && !dropped && !waits), (bet) => bet.start)) {
      const up = all[0]!.up, price = all.map(seen).find((one) => one !== undefined);
      if (all.some((bet) => bet.up !== up)) continue;
      const height = y(start), from = x(Math.min(...all.map((bet) => bet.at))), to = Math.max(...all.map((bet) => this.until(bet, x, at)));
      for (const above of [true, false]) {
        const deep = above ? -30 : 30, tone = above === up ? colours.win : colours.loss, isHere = price !== undefined && Math.sign(price - start) === (above ? 1 : -1);
        const band = pen.createLinearGradient(0, height, 0, height + deep);
        band.addColorStop(0, `${tone}${isHere ? "59" : "2e"}`);
        band.addColorStop(1, `${tone}00`);
        pen.fillStyle = band;
        pen.fillRect(from, Math.min(height, height + deep), to - from, 30);
      }
    }
  }

  /** How far a level reaches: it grows from the press to the bet's end. */
  private until({ seen, at: began, ends }: Bet, x: (ms: number) => number, at: number) {
    return x(began) + (x(ends) - x(began)) * (this.calm.matches ? 1 : out((at - seen) / 260));
  }

  /** The start price of a bet, to where it ends. */
  private level(bet: Bet, x: (ms: number) => number, y: (price: number) => number, at: number) {
    const { pen, colours } = this, height = y(bet.start), to = this.until(bet, x, at), alpha = this.alpha(bet, at) * (bet.ended ? 0.5 : 1);
    if (alpha <= 0 || to < 0) return;
    pen.globalAlpha = alpha;
    pen.strokeStyle = bet.dropped ? colours.faint : colours.mark;
    pen.lineWidth = 1.5;
    pen.setLineDash(bet.state === "sending" || bet.waits ? [4, 4] : []);
    this.line(x(bet.at), height, to, height);
    pen.setLineDash([]);
    // Where it ends.
    this.line(to, height - 9, to, height + 9);
    pen.globalAlpha = 1;
  }

  /** What each bet is, and how it stands, beside its end. Once it is over, above the line where that ended. */
  private chips(bets: readonly Bet[], x: (ms: number) => number, y: (price: number) => number, dot: { x: number; y: number }, seen: (bet: Bet) => number | undefined, at: number, small: boolean) {
    const { pen, colours } = this, size = small ? 13 : 15, high = size + 11, there: { left: number; right: number; y: number }[] = [];
    pen.textBaseline = "middle";
    for (const bet of bets) {
      const { text, how } = bet.dropped ? { text: bet.why ?? "Not taken", how: 0 } : chip(bet, seen(bet)), alpha = this.alpha(bet, at);
      pen.font = `600 ${size}px ${FONT}`;
      const wide = pen.measureText(text).width + 16, moved = this.calm.matches ? 1 : out((at - bet.seen) / 260), over = bet.ended ? out((at - bet.ended) / 220) : 0;
      const end = x(bet.ends), beside = dot.x + 14 + (end + 7 - dot.x - 14) * moved, left = beside + (end - wide / 2 - beside) * over;
      const levelY = y(bet.start), endY = y(bet.end ?? bet.start) - high - 8;
      let top = levelY + (endY - levelY) * over;
      const way = bet.up ? -1 : 1;
      while (there.some((one) => left < one.right + 3 && left + wide > one.left - 3 && Math.abs(top - one.y) < high + 2)) top += way * 2;
      there.push({ left, right: left + wide, y: top });
      if (alpha <= 0) continue;
      const tone = bet.dropped ? colours.faint : how > 0 ? colours.win : how < 0 ? colours.loss : colours.mark, isFull = bet.state === "won" || (how === 0 && !bet.dropped && bet.state !== "back");
      const swell = bet.state === "won" && !this.calm.matches ? 1 + 0.35 * Math.sin(Math.PI * within((at - bet.ended!) / 320)) : 1;
      pen.save();
      pen.globalAlpha = alpha;
      pen.translate(left + wide / 2, top);
      pen.scale(swell, swell);
      pen.beginPath();
      pen.roundRect(-wide / 2, -high / 2, wide, high, 5);
      pen.fillStyle = isFull ? tone : colours.panel;
      pen.fill();
      pen.strokeStyle = tone;
      pen.lineWidth = 1.5;
      pen.stroke();
      pen.fillStyle = isFull ? colours["on-mark"] : tone;
      pen.textAlign = "center";
      pen.fillText(text, 0, 1);
      pen.restore();
    }
  }

  /** Prices to the right, times below, and the price now in its box. */
  private scales(now: number, price: number, x: (ms: number) => number, y: (price: number) => number, dot: { x: number; y: number }, small: boolean) {
    const { pen, colours } = this, { width, height } = this.size, size = small ? 10 : 11, level = Math.min(height - 9, Math.max(9, dot.y));
    pen.font = `400 ${size}px ${FONT}`;
    pen.textAlign = "left";
    pen.textBaseline = "middle";
    pen.strokeStyle = colours.rule;
    pen.fillStyle = colours.faint;
    pen.lineWidth = 1;
    this.line(width + 0.5, 0, width + 0.5, height);
    this.line(0, height + 0.5, this.box.width, height + 0.5);
    for (const one of this.lines()) {
      const at = y(one);
      pen.globalAlpha = within((at - 6) / 8) * within((height - 6 - at) / 8) * within((Math.abs(at - level) - 13) / 6);
      pen.fillText(this.rows.format(one), width + 8, at);
    }
    const below = height + (small ? 11 : 14), step = COLUMN * 1000 * (small ? 2 : 1), wide = pen.measureText("00:00:00").width;
    for (let at = Math.ceil((now - 20_000) / step) * step; x(at) < width; at += step) {
      const left = x(at);
      pen.globalAlpha = within(left / 20) * within((width - left - wide) / 20) * within((Math.abs(left + wide / 2 - dot.x) - wide / 2 - 18) / 14);
      pen.fillText(new Date(at).toLocaleTimeString("en-GB"), left + 5, below);
      this.line(Math.round(left) + 0.5, height, Math.round(left) + 0.5, height + 5);
    }
    pen.globalAlpha = 1;
    pen.textAlign = "center";
    pen.fillText("now", dot.x, below);
    pen.textAlign = "left";
    const label = small ? this.rows.format(Math.round(price)) : this.prices.format(price), tag = pen.measureText(label).width + 11;
    pen.fillStyle = colours.panel;
    pen.strokeStyle = colours.ink;
    pen.beginPath();
    pen.roundRect(width + 2.5, level - 9.5, tag, 19, 3);
    pen.fill();
    pen.stroke();
    pen.fillStyle = colours.ink;
    pen.fillText(label, width + 8, level + 0.5);
  }
}
