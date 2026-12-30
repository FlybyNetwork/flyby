export interface Names { app?: string; hub?: string; operator?: number }

/** Calls `moved`, with what it says now, once `file` names another contract than `app`, or than it did at
 * first: a new session has new contracts, and a page opened on the old one has to
 * start over. */
export const whenMoved = (file: string, moved: (now: Names) => void, app?: string) => watch(file, moved, { app });

function watch(file: string, moved: (now: Names) => void, own: Names) {
  const check = async () => {
    const before = own.app;
    const now = await fetch(file, { cache: "no-store" })
      .then((r) => r.json() as Promise<Names>)
      .catch(() => undefined);
    if (now?.app) {
      own.app ??= now.app;
      // An answer that took longer than the page did to load another one is old.
      if (now.app !== own.app && before === own.app) return moved(now);
    }
    // Until it knows what to compare with, a move would go unseen.
    setTimeout(check, own.app ? 15_000 : 1000);
  };
  if (own.app) setTimeout(check, 15_000);
  else void check();
}

/** What the page has loaded last from each file that it watches. */
const loaded = new Map<string, Names>();
/** Whether the page has loaded that by now. For whoever doesn't start over at once. */
export const hasLoaded = (file: string, now: Names) => loaded.get(file)?.app === now.app;
/** Has the page start over, or do what `moved` does, once `file` names another contract than `app`, or than the one that the
 * page has loaded from it since. For each load, also before the session answers: a page from before a new session must not go on with it. */
export function startOver(file: string, app?: string, moved: (now: Names) => void = () => location.reload()) {
  const own = loaded.get(file);
  if (own) return void (own.app = app ?? own.app);
  loaded.set(file, { app });
  watch(file, moved, loaded.get(file)!);
}
