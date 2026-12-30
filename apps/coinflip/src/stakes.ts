import { engineAddress, type Flyby, TOKEN } from "@flyby/sdk";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import type { ContractAddress } from "@thruputchain/client";
import { Coinflip, type coinflip } from "./coinflip.ts";

export const STAKES = [1n, 5n, 10n, 25n].map((xlm) => xlm * TOKEN);
/** As in contract/src/lib.rs. Whoever has had the operator's part for as long is asked for their secret with an hour's notice. */
export const LOST_MS = 60_000;

/** From when on `give_back` is worth a call for a coin that is still in the air, by the session's clock. Not while the players' hour
 * to open their secrets runs. The contract's timer ends that, and only if it doesn't come is a call needed. */
export async function lostAt({ client, status }: Flyby, app: ContractAddress, { player, tag, at }: Pick<coinflip.v0_1.Flip, "player" | "tag" | "at">) {
  const { value } = await FlybyRandom.v0_1.sealed.view({ client, address: engineAddress(status.random), args: { app, tag } });
  if (!value?.answer) return Number(at / 1_000_000n) + LOST_MS;
  const ends = await Coinflip.v0_1.ends.view({ client, address: app, args: { player: player.address } });
  return (ends.value ? Number(ends.value / 1_000_000n) : Number(value.answer.at)) + LOST_MS;
}

/** The end of a link to this game with this side and stake picked, and what such a link picks. */
export const linkTo = (heads: boolean, stake: bigint) => `?side=${heads ? "heads" : "tails"}&stake=${stake / TOKEN}`;
export function fromLink(search: string) {
  const asked = new URLSearchParams(search), xlm = asked.get("stake");
  return { heads: asked.get("side") !== "tails", stake: STAKES.find((one) => String(one / TOKEN) === xlm) ?? STAKES[1]! };
}
