// What a stake on a round of the contracts before this one pays.

import type { predict } from "./rounds.ts";

/** On up and on down. */
type Pair = readonly [bigint, bigint];

/** What a stake pays, as `due` in those contracts works it out. */
export function due({ outcome, up, down }: Pick<predict.v0_1.Closed, "outcome" | "up" | "down">, [mineUp, mineDown]: Pair) {
  if (outcome === 2n) return mineUp + mineDown;
  const [right, wrong, won, lost] = outcome === 0n ? [up, down, mineUp, mineDown] : [down, up, mineDown, mineUp];
  const matched = right < wrong ? right : wrong;
  return won + (won * matched) / right + (lost * (wrong - matched)) / wrong;
}
