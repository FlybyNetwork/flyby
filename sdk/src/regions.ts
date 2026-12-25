/** One session of an app that runs in several, each with contracts of its own. */
export interface Region {
  name: string;
  gateway: string;
}

const TRIES = 4;
const PICK_MS = 1000;

/** The quickest of a few answers, in milliseconds. The first also opens the connection, so it hardly ever is. */
async function roundTrip(gateway: string, signal: AbortSignal) {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < TRIES && !signal.aborted; i++) {
    const start = performance.now();
    try {
      const answer = await fetch(`${gateway}/status`, { cache: "no-store", signal });
      // Left unread, it would keep the connection from the next one.
      await answer.arrayBuffer();
      // A web server in front of a dead session is quick to say so.
      if (answer.ok) best = Math.min(best, performance.now() - start);
    } catch {
      // Only one more that did not answer.
    }
  }
  return best;
}

/** The first of the regions `wanted` by name, such as one from the page's address, else the one that answers this page
 * fastest. That takes a second at most, and the first in the list counts if none answers by then. */
export async function pickRegion<R extends Region>(regions: R[], wanted: (string | null | undefined)[] = []): Promise<R> {
  for (const name of wanted) {
    const known = regions.find((r) => r.name === name);
    if (known) return known;
  }
  if (regions.length === 1) return regions[0]!;
  if (!regions.length) throw new Error("There is no region to pick");
  const signal = AbortSignal.timeout(PICK_MS);
  const times = await Promise.all(regions.map(({ gateway }) => roundTrip(gateway, signal)));
  return regions[times.indexOf(Math.min(...times))]!;
}
