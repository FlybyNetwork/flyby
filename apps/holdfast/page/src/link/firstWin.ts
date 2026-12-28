// After their first win, whoever plays without an account is asked once, at the front door, whether to keep it with one.
import { whoPlays } from "../../../../who.ts";

const KEY = "holdfast-first-win",
  ASKED = "asked";

/** `player` won. With an account there is nothing to offer, and what a guest was yet to be offered stays. */
export function wonRound(player: string) {
  try {
    if (whoPlays()) return;
    if (localStorage.getItem(KEY) !== ASKED) localStorage.setItem(KEY, player);
  } catch (e) {
    console.warn("The win is not noted here:", e);
  }
}

/** True once for a player without an account who won. */
export function offersToKeep(player: string) {
  if (localStorage.getItem(KEY) !== player) return false;
  localStorage.setItem(KEY, ASKED);
  return true;
}
