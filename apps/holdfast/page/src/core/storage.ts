type Kind = "localStorage" | "sessionStorage";

/** The browser's storage of `kind` (local: kept between visits; session: this tab's), or null where there is none or the
 *  browser blocks the site's data: reading the store itself then throws. */
export function browserStore(
  kind: Kind = "localStorage",
  w: { readonly [K in Kind]?: Storage } = globalThis,
): Storage | null {
  try {
    return w[kind] ?? null;
  } catch {
    return null;
  }
}

/** What `store` keeps under `key`; null where nothing is kept or the read is refused. */
export function kept(key: string, store: Pick<Storage, "getItem"> | null = browserStore()): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Keeps `value` under `key`, or forgets it when null; false where there is no storage or the write is refused (full, blocked). */
export function keep(
  key: string,
  value: string | null,
  store: (Pick<Storage, "setItem"> & Partial<Pick<Storage, "removeItem">>) | null = browserStore(),
): boolean {
  if (!store) return false;
  try {
    if (value === null) store.removeItem?.(key);
    else store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/** Where text found under `key` that this build cannot read is kept; a second one goes under `.2`, and so on. */
export const unreadKey = (key: string) => `${key}.unread`;

/** Keeps `raw`, unreadable text found under `key`, beside it before it is written over: once for the same text. False where the write is refused. */
export function keepUnread(key: string, raw: string, store: Pick<Storage, "getItem" | "setItem">): boolean {
  try {
    let at = unreadKey(key);
    for (let n = 2, was = store.getItem(at); was !== null && was !== raw; was = store.getItem(at))
      at = `${unreadKey(key)}.${n++}`;
    store.setItem(at, raw);
    return true;
  } catch {
    return false;
  }
}
