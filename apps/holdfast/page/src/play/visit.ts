// What this entry of the tab's history shows. It is kept with the entry and not in the address: a reload finds it again, Back and
// Forward go by it, another tab has its own, and a link sent to somebody carries only the region.
import { ARENAS } from "../../../src/arenas.ts";

export interface Visit {
  /** The match, and not the front door. */
  play?: true;
  /** The door says that the seat was freed for being idle. */
  idle?: true;
  /** The graphics tier for this visit (settings.ts visitTier). */
  preset?: string;
}

export const visit = (): Visit => (history.state as { holdfast?: Visit } | null)?.holdfast ?? {};
const kept = (now: Visit) => ({ ...(history.state as object | null), holdfast: now });
/** Whether the page shows the match. */
let plays = false;

/** Reads the address as somebody typed it or an old link has it, and leaves no more of it than a region. Says whether it asks for the credits. */
export function arrive(): boolean {
  const asked = new URLSearchParams(location.search),
    region = asked.get("region"),
    known = ARENAS.length > 1 && ARENAS.some((a) => a.name === region),
    now = visit();
  if (asked.has("play") && !asked.has("door")) now.play = true;
  if (asked.has("idle")) now.idle = true;
  if (asked.has("preset")) now.preset = asked.get("preset")!;
  history.replaceState(kept(now), "", `${location.pathname}${known ? `?region=${encodeURIComponent(region!)}` : ""}${location.hash}`);
  plays = !!now.play;
  // The entries of a tab share this page, so going from the match to the door or on to the match again loads no other by itself.
  addEventListener("popstate", () => {
    if (!!visit().play !== plays) location.reload();
  });
  return asked.has("credits");
}

/** Whether the seat was freed for being idle. Said once, and not again when somebody comes back to this entry later. */
export function wasIdle() {
  const { idle, ...now } = visit();
  if (idle) history.replaceState(kept(now), "");
  return !!idle;
}

/** From the door into the match on this page: an entry of its own, so that Back leads to the door. */
export function goIn() {
  const { preset } = visit();
  history.pushState(kept({ play: true, preset }), "");
  plays = true;
}

/** Loads the page again as the match, or as the door. This entry becomes that one: Back must not lead into a match that was left. */
export function loadAs(next: Pick<Visit, "play" | "idle">) {
  const { preset } = visit();
  // The region a player leaves is still known to the tab (arenas.ts keep).
  history.replaceState(kept({ ...next, preset }), "", next.play ? undefined : location.pathname);
  location.reload();
}
