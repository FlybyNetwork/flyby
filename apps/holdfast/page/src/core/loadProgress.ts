// The loading screen's share done and time left, from each phase's expected time and the packs' bytes as they arrive.
// The packs download beside the phases before the one that needs them; the share is time spent over time spent plus
// time left, never goes back, and the time left shown rises only slowly.
import type { Group } from "./loadTimes.ts";

interface Expect {
  name: string;
  ms: number;
}

/** Expected ms of each loading phase on a repeat visit, named as game.ts and playMode show them. */
export const EXPECT: readonly Expect[] = [
  { name: "graphics", ms: 350 },
  { name: "surfaces", ms: 300 },
  { name: "land", ms: 1400 },
  { name: "town", ms: 1500 },
  { name: "soldier and guns", ms: 2600 },
  { name: "sounds", ms: 100 },
  { name: "shaders", ms: 1300 },
  { name: "graphics check", ms: 1100 },
  { name: "match", ms: 400 },
];

/** Bytes a second assumed for the packs before any have arrived. */
const GUESS_RATE = 4e6;
/** How fast the time left shown may grow: ms of it a ms. A worse estimate shows over seconds, not as a jump. */
const RISE = 0.2;
/** With no news of the load for this long, the share and its clock hold until some comes. */
const STALL = 3000;

export class LoadProgress {
  private at = -1;
  private from = 0;
  private part = 0;
  private got = 0;
  private total: number;
  /** Whether the packs' own size has come, and so their download is known to be under way. */
  private sized = false;
  private bytesFrom = NaN;
  private gotFrom = 0;
  /** When the load last had news: a phase begun, more of a counted one, or pack bytes. */
  private newsAt = NaN;
  private shown = 0;
  private shownLeft = NaN;
  private shownAt = 0;
  private done = false;

  /** `needs`: the phase that waits for the packs; `bytes`: their size until the index gives it. */
  constructor(
    private readonly phases: readonly Expect[],
    private readonly needs: string,
    bytes: number,
    private start = 0,
  ) {
    this.total = bytes;
  }

  /** A phase begins (or reports `part` of itself done); a name not in the list leaves the phase as it was. */
  phase(name: string, now: number, part = 0): void {
    const i = this.phases.findIndex((p) => p.name === name);
    if (i < 0 || i < this.at) return;
    const share = Math.min(1, Math.max(0, part));
    if (i !== this.at || share > this.part) this.newsAt = now;
    if (i !== this.at) {
      this.at = i;
      this.from = now;
    }
    this.part = share;
  }

  /** `firstAt`: when the first byte came (NaN before); the rate counts from it, or from the bar's start and the bytes
   *  then in when they began before it (a bar after the lobby); `now`: when this was heard. */
  bytes(got: number, total: number, firstAt: number, now: number): void {
    if (Number.isNaN(this.bytesFrom) && !Number.isNaN(firstAt)) {
      this.bytesFrom = Math.max(firstAt, this.start);
      this.gotFrom = firstAt < this.start ? got : 0;
    }
    if (got > this.got || (total > 0 && total !== this.total)) this.newsAt = now;
    this.got = got;
    if (total > 0) {
      this.total = total;
      this.sized = true;
    }
  }

  /** Something came that the bar does not count, or a hidden tab held the load up: neither is a stall. */
  news(now: number): void {
    this.newsAt = now;
  }

  finish(): void {
    this.done = true;
  }

  /** Whether bytes are known to be still to come: a quiet load is then a stalled download, not a long step. */
  get downloading(): boolean {
    return this.sized && this.got < this.total;
  }

  /** Expected ms still to wait. */
  left(now: number): number {
    if (this.done) return 0;
    const gate = this.phases.findIndex((p) => p.name === this.needs);
    let before = 0,
      after = 0;
    this.phases.forEach((p, i) => {
      if (i < this.at) return;
      let left = p.ms;
      if (i === this.at) {
        const spent = now - this.from;
        left = this.part > 0.05 ? (spent * (1 - this.part)) / this.part : Math.max(p.ms - spent, p.ms * 0.1);
      }
      if (i < gate) before += left;
      else after += left;
    });
    if (gate >= 0 && this.at > gate) return before + after;
    const spent = now - this.bytesFrom,
      rate = this.got > this.gotFrom && spent > 200 ? ((this.got - this.gotFrom) / spent) * 1000 : GUESS_RATE;
    const download = (Math.max(0, this.total - this.got) / rate) * 1000;
    return Math.max(download, before) + after;
  }

  /** What the bar shows: the share done, 0 to 1, at most 0.99 until finished and never less than shown before, and the
   *  time left that share implies, which rises at most RISE a ms since the last view. `quiet`: ms without news, once
   *  that is STALL by the last view (a page held up that long hears first what came meanwhile). A file that hangs and a
   *  long step on the processor or the card look the same from here. */
  view(now: number): { fraction: number; left: number; quiet?: number } {
    if (this.done) {
      this.shown = 1;
      return { fraction: 1, left: 0 };
    }
    if (this.shownAt - this.newsAt >= STALL) {
      // Quiet time is not time spent: counted, it would read as most of the load done once news comes again.
      const held = (t: number) => Math.min(now, t + now - this.shownAt);
      this.start = held(this.start);
      this.from = held(this.from);
      this.bytesFrom = held(this.bytesFrom);
      this.shownAt = now;
      return { fraction: this.shown, left: this.shownLeft, quiet: now - this.newsAt };
    }
    const spent = Math.max(0, now - this.start);
    let left = this.left(now);
    if (!Number.isNaN(this.shownLeft)) left = Math.min(left, this.shownLeft + RISE * Math.max(0, now - this.shownAt));
    const f = (this.shown = Math.max(this.shown, Math.min(0.99, spent + left > 0 ? spent / (spent + left) : 0)));
    // A share held above what the estimate gives says less time is left: the two always read as one.
    if (f > 0) left = (spent * (1 - f)) / f;
    this.shownLeft = left;
    this.shownAt = now;
    return { fraction: f, left };
  }
}

/** The line under the bar: the share in whole percent and the time left, rounded so it does not flicker, or
 *  how long nothing new has come, a download under way (src/core/download.ts asks for it again). */
export function progressText(fraction: number, leftMs: number, quietMs?: number, downloading = false): string {
  const pct = `${Math.floor(fraction * 100)}%`;
  if (fraction >= 1) return pct;
  if (quietMs !== undefined && downloading)
    return `${pct} · download stalled for ${Math.floor(quietMs / 1000)} s, will try again`;
  if (quietMs !== undefined)
    return `${pct} · nothing new for ${Math.floor(quietMs / 1000)} s: a long step, or a stalled connection`;
  const s = Math.ceil(leftMs / 1000);
  return `${pct} · ${s < 2 ? "a moment" : s < 60 ? `about ${s} s` : `about ${Math.round(s / 60)} min`} left`;
}

/** What the lobby calls each group of files (src/core/loadTimes.ts groupOf). */
const PART: Record<string, string> = {
  packs: "soldier and guns",
  models: "models",
  textures: "textures",
  world: "map",
  code: "code",
  sounds: "sounds",
  rules: "rules",
};
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;

/** The lobby's downloads by part: each group of files fetched so far by its size, and the packs as they arrive against
 *  the size their index gives, all bytes that arrived; a group too small to show as 0.1 MB is left out. */
export function partsText(groups: readonly Group[], packs: { got: number; total: number }): string {
  const done = groups
    .filter((g) => g.group !== "packs" && g.body >= 0.05e6)
    .sort((a, b) => b.body - a.body)
    .map((g) => `${PART[g.group] ?? g.group} ${mb(g.body)}`);
  return [
    ...(packs.total > 0
      ? [`${PART.packs} ${packs.got >= packs.total ? mb(packs.total) : `${mb(packs.got)} of ${mb(packs.total)}`}`]
      : []),
    ...done,
  ].join(" · ");
}

/** The bar and the line under it (share and time left), refreshed four times a second, for the loading screen to place;
 *  `parts`, a line under that until the load is done. */
export function progressBar(
  progress: LoadProgress,
  now = () => performance.now(),
  parts?: () => string,
): { el: HTMLElement; stop(): void } {
  const el = document.createElement("div"),
    track = document.createElement("div"),
    fill = document.createElement("div"),
    line = document.createElement("div"),
    more = document.createElement("div");
  el.className = "hf-bar";
  track.className = "hf-track";
  fill.className = "hf-fill";
  line.className = "hf-line";
  more.className = "hf-parts";
  track.append(fill);
  el.append(track, line, ...(parts ? [more] : []));
  let hid = false;
  const draw = () => {
    if (hid || document.hidden) progress.news(now());
    hid = document.hidden;
    const { fraction, left, quiet } = progress.view(now());
    fill.style.transform = `scaleX(${fraction})`;
    line.textContent = progressText(fraction, left, quiet, progress.downloading);
    if (parts) more.textContent = fraction < 1 ? parts() : "";
  };
  const timer = setInterval(draw, 250);
  draw();
  return {
    el,
    stop: () => {
      clearInterval(timer);
      draw();
    },
  };
}
