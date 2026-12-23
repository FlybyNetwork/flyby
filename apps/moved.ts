/** Calls `moved` once `file` names another contract than `app`: a new session has
 * new contracts, and a page opened on the old one has to start over. */
export function whenMoved(file: string, app: string, moved: () => void) {
  const timer = setInterval(async () => {
    const now = await fetch(file, { cache: "no-store" })
      .then((r) => r.json() as Promise<{ app?: string }>)
      .catch(() => undefined);
    if (!now?.app || now.app === app) return;
    clearInterval(timer);
    moved();
  }, 15_000);
}
