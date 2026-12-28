import { TOKEN } from "@flyby/sdk";

export const STAKES = [1n, 5n, 10n, 25n].map((xlm) => xlm * TOKEN);
/** As in contract/src/lib.rs. */
export const LOST_MS = 60_000;

/** The end of a link to this game with this side and stake picked, and what such a link picks. */
export const linkTo = (heads: boolean, stake: bigint) => `?side=${heads ? "heads" : "tails"}&stake=${stake / TOKEN}`;
export function fromLink(search: string) {
  const asked = new URLSearchParams(search), xlm = asked.get("stake");
  return { heads: asked.get("side") !== "tails", stake: STAKES.find((one) => String(one / TOKEN) === xlm) ?? STAKES[1]! };
}
