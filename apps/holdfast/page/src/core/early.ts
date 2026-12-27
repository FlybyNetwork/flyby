// Files a match reads, fetched while the player is still at the door (src/play/playMode.ts fetchMatchEarly), and handed
// to the loader that asks for them in the match, so each is fetched once.

/** Fetches started before they are asked for, by key: `start` begins one unless it is under way or was taken, `take`
 *  hands it over once or fetches anew. A failed early fetch is dropped, so the loader's own fetch fails the match. */
export function earlyFetches<T>() {
  const kept = new Map<string, Promise<T>>(),
    taken = new Set<string>();
  return {
    start(key: string, get: () => Promise<T>): void {
      if (kept.has(key) || taken.has(key)) return;
      const p = get();
      kept.set(key, p);
      p.catch(() => {
        if (kept.get(key) === p) kept.delete(key);
      });
    },
    take(key: string, get: () => Promise<T>): Promise<T> {
      const p = kept.get(key);
      kept.delete(key);
      taken.add(key);
      return p ?? get();
    },
  };
}
