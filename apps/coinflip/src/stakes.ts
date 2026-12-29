import { engineAddress, type Flyby, TOKEN } from "@flyby/sdk";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import type { ContractAddress } from "@thruputchain/client";
import type { coinflip } from "./coinflip.ts";

export const STAKES = [1n, 5n, 10n, 25n].map((xlm) => xlm * TOKEN);
/** As in contract/src/lib.rs. */
export const LOST_MS = 60_000;
export const OPEN_MS = 3_600_000;

/** When `give_back` can end a coin that is still in the air, by the session's clock. */
export async function endsAt({ client, status }: Flyby, app: ContractAddress, { tag, at }: Pick<coinflip.v0_1.Flip, "tag" | "at">) {
  const { value } = await FlybyRandom.v0_1.sealed.view({ client, address: engineAddress(status.random), args: { app, tag } });
  return value?.answer ? Number(value.answer.at) + OPEN_MS : Number(at / 1_000_000n) + LOST_MS;
}

/** The end of a link to this game with this side and stake picked, and what such a link picks. */
export const linkTo = (heads: boolean, stake: bigint) => `?side=${heads ? "heads" : "tails"}&stake=${stake / TOKEN}`;
export function fromLink(search: string) {
  const asked = new URLSearchParams(search), xlm = asked.get("stake");
  return { heads: asked.get("side") !== "tails", stake: STAKES.find((one) => String(one / TOKEN) === xlm) ?? STAKES[1]! };
}
