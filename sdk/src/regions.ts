/** One session of an app that runs in several, each with contracts of its own. */
export interface Region {
  name: string;
  gateway: string;
}

const TRIES = 4;
/** How long they are measured, and how long a slow line may take to hear from any. */
const PICK_MS = 1000;
const LAST_MS = 4000;

/** Tells `heard` how many milliseconds each of a few answers took. The first also opens the connection, so it hardly
 * ever is the quickest. */
async function ask(gateway: string, signal: AbortSignal, heard: (ms: number) => void) {
  for (let i = 0; i < TRIES && !signal.aborted; i++) {
    const start = performance.now();
    try {
      const answer = await fetch(`${gateway}/status`, { cache: "no-store", signal });
      const { full, closing, waits } = await answer.json();
      // A web server in front of a dead session is quick to say so.
      if (answer.ok && !full && !closing && !waits) heard(performance.now() - start);
    } catch {
      // Only one more that did not answer.
    }
  }
}

/** The first of the regions `wanted` by name, such as one from the page's address, else the one that answers this page
 * fastest and has room. That takes a second, or on a slow line until the first answer. The first in the list counts if
 * none comes within four. */
export async function pickRegion<R extends Region>(regions: R[], wanted: (string | null | undefined)[] = []): Promise<R> {
  for (const name of wanted) {
    const known = regions.find((r) => r.name === name);
    if (known) return known;
  }
  if (regions.length === 1) return regions[0]!;
  if (!regions.length) throw new Error("There is no region to pick");
  const best = regions.map(() => Number.POSITIVE_INFINITY);
  const over = new AbortController();
  await new Promise<void>((done) => {
    let late = false;
    const timers = [
      setTimeout(() => {
        late = true;
        if (Math.min(...best) < Number.POSITIVE_INFINITY) done();
      }, PICK_MS),
      setTimeout(done, LAST_MS),
    ];
    const asked = regions.map(({ gateway }, i) => ask(gateway, over.signal, (ms) => {
      best[i] = Math.min(best[i]!, ms);
      if (late) done();
    }));
    void Promise.all(asked).then(() => {
      timers.forEach(clearTimeout);
      done();
    });
  });
  over.abort();
  return regions[best.indexOf(Math.min(...best))]!;
}
