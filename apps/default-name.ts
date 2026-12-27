import { engineAddress } from "@flyby/sdk";

export const FIRST = ["Bold", "Cold", "Dark", "Far", "Fast", "High", "Late", "Lone", "Low", "Odd", "Prime", "Quiet", "Sharp", "Still", "Thin", "Wide"];
export const LAST = ["Array", "Beacon", "Carrier", "Cipher", "Delta", "Lattice", "Mesh", "Node", "Orbit", "Phase", "Prism", "Pulse", "Relay", "Sector", "Vector", "Vertex"];

/** What everybody reads until a player has a name, from the address alone. */
export function defaultName(address: string) {
  const [a, b, c] = engineAddress(address);
  return `${FIRST[a! % 16]} ${LAST[b! % 16]} ${(c! % 99) + 1}`;
}
