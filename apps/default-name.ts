import { engineAddress } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";

export const FIRST = ["Bold", "Cold", "Dark", "Far", "Fast", "High", "Late", "Lone", "Low", "Odd", "Prime", "Quiet", "Sharp", "Still", "Thin", "Wide"];
export const LAST = ["Array", "Beacon", "Carrier", "Cipher", "Delta", "Lattice", "Mesh", "Node", "Orbit", "Phase", "Prism", "Pulse", "Relay", "Sector", "Vector", "Vertex"];

/** What a player is called until they pick a name, from the address alone: one of the session, or on Stellar. */
export function defaultName(address: string) {
  const [a, b, c] = StrKey.isValidContract(address) ? StrKey.decodeContract(address)
    : StrKey.isValidEd25519PublicKey(address) ? StrKey.decodeEd25519PublicKey(address) : engineAddress(address);
  const [last, number] = [LAST[b! % 16], (c! % 99) + 1];
  // The rules read 55 as two letters, and 17 behind Mesh as a word. They are too large for a page to ask them here.
  const isRefused = number === 55 || (last === "Mesh" && number === 17);
  return `${FIRST[a! % 16]} ${last} ${isRefused ? number + 1 : number}`;
}
