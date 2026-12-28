import { built } from "../errors.ts";
import { browserStore, keep, kept } from "../core/storage.ts";
import type { Seen } from "../net/scoreboard.ts";
import { matchSummary, type Summary } from "./matchSummary.ts";
// The last online match this tab saw end, kept so a reload or a lost link in the break shows its result over the
// loading screen: a load outlasts the break, so the result would otherwise be gone by the time play is drawn.

/** `where` the server and match it was on, `next` when the one after starts (Date.now), `match` its number in
 *  the server run `run`. */
export interface Finished {
  where: string;
  release: string;
  next: number;
  match: number | null;
  run: string;
  seen: Seen | null;
  summary: Summary;
}

const KEY = "holdfast.finished";
/** How far from the next match's start a kept result still shows, ms: a slow machine's load, and no older match. */
const FRESH_MS = 60_000;
const fresh = (f: Finished, now: number) => Math.abs(now - f.next) <= FRESH_MS;

/** The server and match an address plays on. */
export const playedAt = (search: string) => {
  const q = new URLSearchParams(search);
  return `${q.get("online") ?? ""} ${q.get("match") ?? ""}`;
};

/** Keeps `f`, or forgets the one kept for null. */
export const keepFinished = (f: Finished | null, store: Parameters<typeof keep>[2] = browserStore("sessionStorage")) =>
  void keep(KEY, f && JSON.stringify(f), store);

/** The kept result for a page opened at `search`, or null: none, another match's, an old one, or another build's. */
export function finishedFor(
  search: string,
  release = built(),
  now = Date.now(),
  store: Parameters<typeof kept>[1] = browserStore("sessionStorage"),
): Finished | null {
  const q = new URLSearchParams(search),
    raw = q.has("play") && q.has("online") ? kept(KEY, store) : null;
  if (!raw) return null;
  let f: Finished;
  try {
    f = JSON.parse(raw) as Finished;
  } catch {
    return null;
  }
  return f.where === playedAt(search) && f.release === release && fresh(f, now) ? f : null;
}

let atLoad: Finished | null | undefined;
/** The kept result this page came back to, decided once: a slow load outlasts FRESH_MS. */
export const cameBackTo = (): Finished | null =>
  atLoad === undefined ? (atLoad = finishedFor(location.search)) : atLoad;

/** Called each frame with whether the match is over and a mark of what its result is made from: keeps the result when
 *  either changes, and forgets it once a match is played. */
export function finishedKeeper(
  put: (f: Finished | null) => void = keepFinished,
): (over: boolean, mark: string, make: () => Finished) => void {
  let was = "";
  return (over, mark, make) => {
    const now = over ? mark : "playing";
    if (now === was) return;
    was = now;
    put(over ? make() : null);
  };
}

/** The kept result as drawn at `now`, `line` what the wait is on. */
export function finishedView(f: Finished, now: number, line: string): Summary {
  const left = Math.max(0, Math.ceil((f.next - now) / 1000));
  return { ...f.summary, next: left, back: { line, begun: left === 0 } };
}

/** What stays up beside a lost link's message: the match `f` over as the link went, null for one lost in play or too long ago. */
export const lostView = (f: Finished | null, now = Date.now()): Summary | null =>
  f && fresh(f, now) ? finishedView(f, now, "") : null;

let screen: ReturnType<typeof matchSummary> | null = null,
  showing = false;
/** Puts the kept result `f`, if any, over the loading screen until that goes: under its message and button along the top
 *  once a link is refused or lost. A failed load stands alone. */
export function showFinished(f = finishedFor(location.search)): void {
  const boot = document.getElementById("boot");
  if (showing || !boot || !f) return;
  showing = true;
  const s = (screen ??= matchSummary(true));
  const draw = () => {
    const done = boot.classList.contains("done"),
      asks = [...boot.querySelectorAll<HTMLElement>("button,.hf-failed,.hf-nogpu")].filter((e) => e.checkVisibility());
    const lost = !done && asks.length && asks.every((e) => e.tagName === "BUTTON") ? lostView(f) : null;
    boot.classList.toggle("asks", !!lost);
    if (done) {
      clearInterval(timer);
      showing = false;
      return s.show(null);
    }
    if (asks.length)
      return s.show(
        lost,
        lost
          ? 8 +
              Math.max(
                ...[...(boot.children as HTMLCollectionOf<HTMLElement>)].map((e) => e.offsetTop + e.offsetHeight),
              )
          : 0,
      );
    const load = boot.querySelector(".hf-line");
    s.show(
      finishedView(
        f,
        Date.now(),
        load ? `Loading: ${load.textContent}` : (boot.querySelector(".hf-tip")?.textContent ?? ""),
      ),
    );
  };
  const timer = setInterval(draw, 250);
  draw();
}
