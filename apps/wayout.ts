// The file with which players get their money from Stellar if the session is gone for good: `flyby.network/leave/` and `npm run leave` read it.

import { engineAddress, playerOf, type Status } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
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

/** The places of those saved in this visit, as the browser may have no room to note one. */
const savedHere = new Set<string>();
/** Notes that the player has the file, by the name of its place. */
export function note(place: string) {
  savedHere.add(place);
  try {
    localStorage.setItem(place, "saved");
  } catch (e) {
    console.warn("This browser has no room to note it:", e);
  }
}
/** Whether they have it, saved in any tab. */
export const isNoted = (place: string) => savedHere.has(place) || !!localStorage.getItem(place);

/** Does so for a page that has no purse. */
export function noteSaved({ status: { hub, operator } }: Left, app: string) {
  const me = engineAddress(playerOf(Keypair.fromRawEd25519Seed(keys(`${app}-test-keys`).engine).rawPublicKey()));
  note(`${app}-file-${hub}-${operator}-${toBase58(me)}`);
}
