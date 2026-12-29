// The file with which players get their money from Stellar if the session is gone for good: `flyby.network/leave/` and `npm run leave` read it.

import type { Flyby } from "@flyby/sdk";
import { keys } from "./account.ts";
import { refusedHere } from "./who.ts";

/** What goes in the file for whoever plays this app now. An app with an address of its own shares its list of refused accounts only so. */
export function wayOut({ status: { network, hub, operator, tokens } }: Pick<Flyby, "status">, app: string) {
  const key = Array.from(keys(`${app}-test-keys`).engine, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { app, network, hub, operator, tokens: tokens.map(({ stellar }) => stellar), key, refused: refusedHere() };
}

/** Has the browser save it. */
export function saveWayOut(flyby: Pick<Flyby, "status">, app: string) {
  const href = URL.createObjectURL(new Blob([JSON.stringify(wayOut(flyby, app), undefined, 2)], { type: "application/json" }));
  Object.assign(document.createElement("a"), { href, download: `flyby-${app}-way-out.json` }).click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}
