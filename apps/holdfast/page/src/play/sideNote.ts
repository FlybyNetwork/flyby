// A line across the screen for a few seconds when the match after one the player was in starts, and when a new link finds
// what became of the match they were in: nothing else says so.
import type { Finished } from "./finishedMatch.ts";
import type { CameBack, OnlineGame } from "./onlinePlay.ts";

const CSS = `
.hf-side-note{position:fixed;left:50%;top:calc(var(--hf-s,1) * 136px);transform:translateX(-50%);z-index:6;display:none;pointer-events:none;padding:10px 22px;background:rgba(8,10,12,.78);border-bottom:2px solid;font:800 16px/1.3 system-ui,-apple-system,'Segoe UI',sans-serif;color:#f2f4f6;letter-spacing:.14em;text-transform:uppercase;white-space:nowrap}`;
/** How long the line stays up, ms. */
export const SIDE_NOTE_MS = 4000;

/** The match number last told, or the frame's: null for not known. `over` while the match is: it is not a next one starting. */
export interface Told {
  match: number | null;
  over?: boolean;
  /** The server run `match` is numbered in, kept only from before the page loaded: a link lost to another run is `came`'s to tell. */ run?: string;
  /** What a new link found of the match the player was in (OnlineGame.cameBack), one object a link. */ came?: CameBack | null;
}
/** What the line is told of `game` this frame. Nothing while the loading cover is up, which would hide it, nor while
 *  `hidden` by the page: what changed meanwhile is told after. */
export function toldOf(game: Pick<OnlineGame, "client" | "covering" | "tellBack">, hidden: boolean): Told {
  const c = game.client,
    told = c.state === "playing" && !hidden && !game.covering();
  return {
    match: told ? (c.matchState?.matchNumber ?? null) : null,
    over: c.scoreboard.over,
    came: told ? game.tellBack() : null,
    run: String(c.runId),
  };
}
/** What a link back tells of. */
const CAME: Record<CameBack["how"], string> = {
  same: "",
  died: "You died while you were away",
  newcomer: "You joined as a new player, with a new score",
  new: "This is a new match",
};
/** What to say going from `was` to `now`: what a link back found, else a new match. */
export const noteWords = (was: Told, now: Told) =>
  (now.came && now.came !== was.came ? CAME[now.came.how] : "") ||
  (!now.over &&
  now.match !== null &&
  was.match !== null &&
  (now.match !== was.match || (was.run !== undefined && now.run !== was.run))
    ? "The next match has started"
    : "");

/** The line: call the function it returns once a frame with the local player's match, null while the line has no
 *  place on the screen, and the time, ms. `before` is the match the player saw end before the page loaded. */
export function sideNote(before: Pick<Finished, "match" | "run"> | null = null): (now: Told, at: number) => void {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const el = document.createElement("div");
  document.body.append(el);
  const last: Told = { match: before?.match ?? null, run: before?.run };
  let until = -Infinity,
    up = false;
  return (now, at) => {
    const words = noteWords(last, now);
    // The last known is kept through a lost link, so coming back to the next match is told.
    if (now.match !== null) {
      last.match = now.match;
      last.run = undefined;
    }
    if (now.came) last.came = now.came;
    if (words) {
      el.textContent = words;
      el.className = "hf-side-note";
      until = at + SIDE_NOTE_MS;
    }
    // Put away with the match: a line about one the player is no longer in says nothing true.
    const show = (now.match !== null || !!now.came) && at < until;
    if (show !== up) {
      up = show;
      el.style.display = show ? "block" : "none";
    }
  };
}
