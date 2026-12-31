/** What the browser keeps for this site at `place`, or null. Undefined if it blocks the site's data, where any other read throws. */
export function keptAt(place: string, store: "localStorage" | "sessionStorage" = "localStorage") {
  try {
    return globalThis[store].getItem(place);
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "SecurityError")) throw e;
  }
}

/** Throws what the browser says if it has no room for a player's keys, or blocks the site's data. */
export function tryRoom() {
  localStorage.setItem("room", "0".repeat(500));
  localStorage.removeItem("room");
}
