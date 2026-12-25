/** Calls `moved` once `file` names another contract than `app`, or than it did at
 * first: a new session has new contracts, and a page opened on the old one has to
 * start over. */
export function whenMoved(file: string, moved: () => void, app?: string) {
  const check = async () => {
    const now = await fetch(file, { cache: "no-store" })
      .then((r) => r.json() as Promise<{ app?: string }>)
      .catch(() => undefined);
    if (now?.app) {
      app ??= now.app;
      if (now.app !== app) return moved();
    }
    // Until it knows what to compare with, a move would go unseen.
    setTimeout(check, app ? 15_000 : 1000);
  };
  if (app) setTimeout(check, 15_000);
  else void check();
}
