/** How far the engine's clock is ahead of ours. The price that travelled fastest
 * tells best, unless our clock was set since. */
export function clockGap(known: number, seen: number) {
  return seen < known - 5000 ? seen : Math.max(known, seen);
}
