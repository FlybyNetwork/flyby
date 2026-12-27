// The picture of the two layers, at the heights that the session and Stellar have right now.

import { Traveller } from "./flight.ts";
import { move, run } from "./run.ts";
import { Strips } from "./strips.ts";

const canvas = document.getElementById("strips") as HTMLCanvasElement;
const pen = canvas.getContext("2d")!;
const still = matchMedia("(prefers-reduced-motion: reduce)");
let view: Strips | undefined;
let seen = true;
let example: Traveller | undefined;
/** The visitor's own record, once there is one, and until it fades. */
let mine: Traveller | undefined;
let landed = 0;
/** Blocks with a change of either stay marked until they have left the picture. */
const hits = new Set<number>();

export const hero = {
  paused: false,
  /** The visitor's record waits for the ledger it leaves Stellar in. */
  leave(value: string) {
    example?.fade(performance.now());
    [mine, landed] = [new Traveller(performance.now(), value, hits), 0];
  },
  /** That ledger has closed. */
  away() {
    mine?.leave(run.latest(), performance.now());
  },
  /** Which ledger it was, from Stellar itself. */
  told(ledger: number, isBack: boolean) {
    mine?.told(ledger, isBack, performance.now());
  },
  /** Its value has changed. */
  change(value: string) {
    mine?.change(value, Math.floor(run.block), performance.now());
  },
  settle() {
    mine?.settle(performance.now());
  },
  /** It did not get away, or will not come back yet. */
  stay(up: boolean) {
    if (up) mine?.stay(performance.now());
    else mine?.fade(performance.now());
  },
  land(value: string) {
    if (!mine) return;
    mine.value = value;
    landed = performance.now();
    mine.land(run.latest(), landed);
  },
};

function draw(now: number) {
  if (!view || !move(now, still.matches)) return false;
  if (landed && now - landed > 6000) mine?.fade(now);
  if (mine?.isGone(now)) mine = undefined;
  if (example?.isGone(now)) example = undefined;
  if (!mine && !example) example = new Traveller(now, 0, hits);
  const isWhole = run.block > 0 && run.ledger > 0;
  if (!mine && isWhole) example?.wander(run);
  view.draw({ ...run, records: isWhole ? [example, mine].flatMap((one) => (one ? { ...one.at(now), ...(one === example && { note: "Example" }) } : [])) : [], changed: (n) => hits.has(n) });
  return true;
}

const fit = () => {
  const [w, h, sharp] = [canvas.clientWidth, canvas.clientHeight, Math.min(2, devicePixelRatio)];
  [canvas.width, canvas.height] = [w * sharp, h * sharp];
  pen.setTransform(sharp, 0, 0, sharp, 0, 0);
  view = new Strips(pen, w, h, parseFloat(getComputedStyle(document.querySelector(".opening")!).paddingLeft));
  draw(performance.now());
};
new ResizeObserver(fit).observe(canvas);
new IntersectionObserver(([entry]) => (seen = entry!.isIntersecting)).observe(canvas);

let last = -Infinity;
requestAnimationFrame(function loop(now) {
  requestAnimationFrame(loop);
  // Who wants no motion gets a new picture now and then.
  if (!seen || hero.paused || (still.matches && now - last < 5000)) return;
  if (draw(now)) last = now;
});
