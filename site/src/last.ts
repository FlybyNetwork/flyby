// Where to look on Stellar for a session that doesn't answer.

import type { Status } from "@flyby/sdk";

export type Place = Pick<Status, "network" | "hub" | "operator">;

const LAST = "flyby-session";

/** The session this browser saw last, for when it is gone: what it held is on Stellar still. */
export function remembered(): Status | undefined {
  try {
    return JSON.parse(localStorage.getItem(LAST) ?? "null") ?? undefined;
  } catch {
    return;
  }
}

export function remember(status: Status) {
  try {
    localStorage.setItem(LAST, JSON.stringify(status));
  } catch {
    // Only the next visit without a session needs it.
  }
}

/** This site's own session, as its setup wrote it down, or else the one this browser saw last. */
export async function lastPlace(): Promise<Place | undefined> {
  const own = await fetch("/counter.json", { cache: "no-store" }).then((r) => r.json() as Promise<Partial<Place>>).catch(() => undefined);
  return own?.network && own.hub && own.operator !== undefined ? (own as Place) : remembered();
}
