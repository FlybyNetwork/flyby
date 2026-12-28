// After their first win, whoever plays without an account is asked once, at the front door, whether to keep it with one.
const KEY = "holdfast-first-win";

export function wonRound() {
  if (!localStorage.getItem(KEY)) localStorage.setItem(KEY, "won");
}

/** True once after the first win. */
export function offersToKeep() {
  if (localStorage.getItem(KEY) !== "won") return false;
  localStorage.setItem(KEY, "asked");
  return true;
}
