export interface Names { app?: string; hub?: string; operator?: number }

/** Calls `moved`, with what it says now, once `file` names another contract than `app`, or than it did at
 * first: a new session has new contracts, and a page opened on the old one has to
 * start over. */
export function whenMoved(file: string, moved: (now: Names) => void, app?: string) {
  const check = async () => {
    const now = await fetch(file, { cache: "no-store" })
      .then((r) => r.json() as Promise<Names>)
      .catch(() => undefined);
    if (now?.app) {
      app ??= now.app;
      if (now.app !== app) return moved(now);
    }
    // Until it knows what to compare with, a move would go unseen.
    setTimeout(check, app ? 15_000 : 1000);
  };
  if (app) setTimeout(check, 15_000);
  else void check();
}

/** What the page has loaded last from each file that it watches. */
const loaded = new Map<string, string | undefined>();
/** Has the page start over, or do what `moved` does, once `file` names another contract than `app`, or than the one that the
 * page has loaded from it since. For each load, also before the session answers: a page from before a new session must not go on with it. */
export function startOver(file: string, app?: string, moved: (now: Names) => void = () => location.reload()) {
  const isWatched = loaded.has(file);
  loaded.set(file, app);
  const watch = (from?: string) => whenMoved(file, (now) => (now.app === loaded.get(file) ? watch(now.app) : moved(now)), from);
  if (!isWatched) watch(app);
}
