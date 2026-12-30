// The file with which players get their money from Stellar if the session is gone for good: `flyby.network/leave/` and `npm run leave` read it.

import type { Status } from "@flyby/sdk";
import { keys } from "./account.ts";
import { refusedHere } from "./who.ts";

/** A session with the tokens that its hub may hold for the player. */
export interface Left {
  status: Pick<Status, "network" | "hub" | "operator"> & { tokens: { stellar: string }[] };
  /** The session has more tokens than the browser knows. */
  partial?: true;
}

/** What goes in the file for whoever plays this app now. An app with an address of its own shares its list of refused accounts only so. */
export function wayOut({ status: { network, hub, operator, tokens }, partial }: Left, app: string, seed = keys(`${app}-test-keys`).engine) {
  const key = Array.from(seed, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { app, network, hub, operator, tokens: tokens.map(({ stellar }) => stellar), key, refused: refusedHere(), partial };
}

/** Has the browser save it. `more` tells the file of an earlier session from the one of now, and `seed` is of keys that were put aside. */
export function saveWayOut(left: Left, app: string, more = "", seed?: Uint8Array<ArrayBuffer>) {
  const href = URL.createObjectURL(new Blob([JSON.stringify(wayOut(left, app, seed), undefined, 2)], { type: "application/json" }));
  Object.assign(document.createElement("a"), { href, download: `flyby-${app}-way-out${more}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}
