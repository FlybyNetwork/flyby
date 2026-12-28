import { loadRetry } from "./loadRetry.ts";
import type { MapPicture } from "./visorHud.ts";

// Past loadRetry's wait, so its timer never comes back a moment too soon to be due.
const LATE = 100;

/** The map's retries, for its list of squares and for the squares: five quick ones, then one every 15 s until it is here. */
export const mapRetry = () => loadRetry(1000, 5, 15_000);

/** Runs `again` when `retry` next allows it, after a failure it was just told of. */
function retryLater(retry: ReturnType<typeof loadRetry>, again: () => void): void {
  setTimeout(() => {
    if (retry.due(performance.now())) again();
  }, retry.wait + LATE);
}

/** A map square's picture failed: `again` is run as the squares' shared `retry` allows, and the failures it tells are
 *  page errors, so an outage is not one for every square. */
export function squareFailed(retry: ReturnType<typeof loadRetry>, img: HTMLImageElement, again: () => void): void {
  const told = retry.failed(performance.now());
  retryLater(retry, again);
  if (told) throw new Error(`Map square ${img.dataset.square} did not load: ${img.src}`);
}

/** Loads the map picture's list of squares for the HUD's map and the full one, asked again until it is here: an
 *  outage is one page error. */
export function loadMapPicture(ready: (pic: MapPicture) => void): void {
  const retry = mapRetry(),
    ask = (): void =>
      void fetch("/hud/map/tiles.json")
        .then((r) => {
          if (!r.ok) throw new Error(`Map squares did not load: ${r.status}`);
          return r.json() as Promise<MapPicture>;
        })
        .then(ready, (e: unknown) => {
          const told = retry.failed(performance.now());
          retryLater(retry, ask);
          if (told) throw e;
        });
  ask();
}
