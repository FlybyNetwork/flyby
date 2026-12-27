import { CLOSE } from "../net/protocol.ts";
import { IDLE_REMOVED } from "./frontDoor.ts";

// Why the link is down, in a player's words, and when the page joins again by itself.

/** What puts a lost link right: 'again' the page tries by itself, 'press' the player asks for it, 'reload' only a fresh
 *  page helps, 'door' back to the start page. */
type Cure = "again" | "press" | "reload" | "door";
export interface Why {
  said: string;
  cure: Cure;
}

export const LINK_LOST: Why = { said: "Connection lost", cure: "again" };
export const CANT_REACH: Why = { said: "Can't reach the game server", cure: "again" };
/** The server answered and did not let this page in: its message tells the player why. `region` is the one that the player
 *  picked, if there are others. */
export class KeptOut extends Error {
  constructor(
    message: string,
    readonly region?: string,
  ) {
    super(message);
  }
}
/** A close for what this page sent or could not read: joining again repeats it, a reload may not. */
export const PAGE_FAULT = "The game ran into a problem: reload to join again";
/** Left by the page itself: joined again with nobody at the keys. */
export const AWAY_LEFT: Why = { said: "You were away, so you left the match", cure: "press" };
/** Why a closed link closed: by its code, or `fault`, this page giving up on it. */
export function whyClosed(code: number, fault: boolean): Why {
  if (fault || code === CLOSE.BAD_MESSAGE) return { said: PAGE_FAULT, cure: "reload" };
  return code === CLOSE.IDLE ? { said: IDLE_REMOVED, cure: "door" } : LINK_LOST;
}

/** The first wait at most, and the most any wait grows to. */
export const RETRY_FIRST_MS = 3000,
  RETRY_MOST_MS = 10_000;
/** The wait before try `tries` (from 0) in a row: twice as long each time up to RETRY_MOST_MS, and by `random` (0 to 1)
 *  anywhere in its last three quarters. */
export const retryWait = (tries: number, random: number) =>
  Math.min(RETRY_MOST_MS, RETRY_FIRST_MS * 2 ** tries) * (0.25 + 0.75 * random);
/** Playing this long ends a run of tries: a link lost sooner goes on with the longer waits. */
export const STEADY_MS = 10_000;
/** A wait before a try longer than this is counted down on the screen. */
export const COUNTED_MS = 2000;
/** With no key or mouse move for this long the page does not join by itself. */
export const AWAY_MS = 60_000;
/** Joined by itself, the page leaves again once it has played this long with no key or mouse move. */
export const UNTAKEN_MS = 20_000;
