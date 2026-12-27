/** What other players' marks are drawn in: none is near the yellow of one's own squares, a win's green or a loss's red. */
const COLOURS = ["#6ea8ff", "#b690ff", "#ff8fce", "#63d3ec", "#8f9bff", "#e0a4ff", "#a9c6ea"];

/** The same colour for a player on every page, told by their address alone. */
export function colourOf(address: Uint8Array) {
  let sum = 2166136261;
  for (const byte of address) sum = Math.imul(sum ^ byte, 16777619);
  // The low bits of a sum like this are the least mixed.
  return COLOURS[(sum >>> 16) % COLOURS.length]!;
}
