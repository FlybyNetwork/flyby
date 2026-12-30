// Where to look on Stellar for a session that doesn't answer.

import type { Status } from "@flyby/sdk";

export type Place = Pick<Status, "network" | "hub" | "operator" | "tokens">;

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

/** This site's own session, as its setup wrote it down, or else the one this browser saw last. Only a browser that saw it knows its tokens. */
export async function lastPlace(): Promise<Place | undefined> {
  const own = await fetch("/counter.json", { cache: "no-store" }).then((r) => r.json() as Promise<Partial<Place>>).catch(() => undefined);
  const last = remembered();
  if (!own?.network || !own.hub || own.operator === undefined) return last;
  const isSame = last && isSession(own, last);
  return { network: own.network, hub: own.hub, operator: own.operator, tokens: isSame ? last.tokens : [] };
}

/** Whether both are the same session: a hub can have several operators. */
export const isSession = (one: Partial<Pick<Place, "hub" | "operator">>, other: Partial<Pick<Place, "hub" | "operator">>) => one.hub === other.hub && one.operator === other.operator;

/** Whether what a page shows of one session is wrong for the other. */
export const hasMoved = (was: Place, now: Place) => !isSession(now, was) || now.tokens.length !== was.tokens.length;
