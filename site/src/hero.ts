// The picture of the two layers, at the heights that the session and Stellar have right now.

import { blockNow, onLedger, onSession } from "./pulse.ts";
import { example, type Flight, glide, Strips } from "./strips.ts";

const canvas = document.getElementById("strips") as HTMLCanvasElement;
const pen = canvas.getContext("2d")!;
const still = matchMedia("(prefers-reduced-motion: reduce)");
/** What a change of the example looks like: one block in so many. */
const EACH = 11;
let strips = new Strips(pen, 1, 1);
let pace = 0;
let ledger = 0;
/** When the page heard of it, which a second later than it closed is soon enough. */
let heard = 0;
let every = 5;
let block = 0;
let seen = true;

/** The visitor's own record, once there is one. */
let mine: { value: string; left?: number; upAt?: number; downAt?: number; home?: number; landed?: number; beatAt: number } | undefined;
const hits = new Set<number>();

export const hero = {
  paused: false,
  /** The visitor's record waits for the ledger it leaves Stellar in. */
  leave(value: string) {
    mine = { value, beatAt: -Infinity };
    hits.clear();
  },
  /** That ledger has closed. */
  away() {
    if (mine) [mine.left, mine.upAt] = [mine.left ?? ledger, performance.now()];
  },
  /** Which ledger it was, from Stellar itself. */
  told(ledger: number, isBack: boolean) {
    if (!mine) return;
    if (!isBack) mine.left = ledger;
    else if (mine.downAt) mine.home = ledger;
  },
  /** Its value has changed. */
  change(value: string) {
    if (!mine) return;
    [mine.value, mine.beatAt] = [value, performance.now()];
    hits.add(Math.floor(block));
  },
  settle() {
    if (mine) mine.downAt = performance.now();
  },
  /** It did not get away, or will not come back yet. */
  stay(up: boolean) {
    if (!mine) return;
    if (up) mine.downAt = undefined;
    else mine = undefined;
  },
  land(value: string) {
    if (!mine) return;
    [mine.value, mine.landed, mine.home] = [value, performance.now(), mine.home ?? ledger];
  },
};

onSession((s) => (pace = s?.perSecond ?? 0));
onLedger((l) => {
  if (!l) return;
  if (l.sequence !== ledger) heard = performance.now();
  [ledger, every] = [l.sequence, Math.max(1, (l.everyMs ?? 5000) / 1000)];
});

function own(now: number): Flight | undefined {
  if (!mine) return;
  const since = (at?: number) => (at === undefined ? 0 : (now - at) / 1000);
  // On its way down it waits just above Stellar until the ledger is there.
  const down = mine.landed ? Math.max(0.8, glide(since(mine.downAt), 0, 1.6)) + 0.2 * glide(since(mine.landed), 0, 0.4) : 0.8 * glide(since(mine.downAt), 0, 1.6);
  const seen = 1 - glide(since(mine.landed), 4, 5);
  if (!seen) return void (mine = undefined);
  const { value, left, upAt, landed } = mine;
  return {
    value, seen, left: upAt ? left : undefined, home: landed ? mine.home : undefined,
    set: glide(since(landed ?? upAt), 0, 0.6),
    up: glide(since(upAt), 0.4, 1.6), down: Math.min(1, down), along: glide(since(upAt), 1.6, 5),
    beat: Math.exp(-since(mine.beatAt) * 6),
  };
}

function draw(now: number) {
  block = Math.max(block, blockNow(now) ?? 0);
  if (!block || !ledger) return;
  const since = (now - heard) / 1000;
  const record = own(now);
  if (record) return strips.draw({ block, pace, ledger, since, every, record, changed: (n) => hits.has(n) });
  const shown = example(ledger, since, every);
  strips.draw({
    block, pace, ledger, since, every, record: shown,
    changed: (n) => {
      if (n % EACH) return false;
      const ago = (block - n) / Math.max(1, pace);
      return ago < shown.upFor && ago > shown.downFor;
    },
  });
}

new ResizeObserver(() => {
  const [w, h, sharp] = [canvas.clientWidth, canvas.clientHeight, Math.min(2, devicePixelRatio)];
  [canvas.width, canvas.height] = [w * sharp, h * sharp];
  pen.setTransform(sharp, 0, 0, sharp, 0, 0);
  strips = new Strips(pen, w, h);
  draw(performance.now());
}).observe(canvas);
new IntersectionObserver(([entry]) => (seen = entry!.isIntersecting)).observe(canvas);

let drawn = 0;
requestAnimationFrame(function loop(now) {
  requestAnimationFrame(loop);
  // Who wants no motion gets a new picture now and then.
  if (!seen || hero.paused || (still.matches && now - drawn < 5000)) return;
  drawn = now;
  draw(now);
});
