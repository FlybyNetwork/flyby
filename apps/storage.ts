import { type Flyby, TOKEN } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";

/** Session tokens to ask the faucet for. A call needs more than five at hand and uses hardly any, and one who asks for few
 * leaves more for others behind the same address. */
export const STORAGE = 6;
/** One who holds this much needs no more for a long time. */
export const ENOUGH = (11n * TOKEN) / 2n;

/** Has the faucet give a player what a call needs, unless they have it, and with it their account on `stellar`. */
export async function fund(flyby: Flyby, player: ContractAddress, stellar?: string) {
  // Asked for all the same if nobody says what they hold.
  const held = await flyby.client.getBalance({ address: player }).then((b) => b.rawBalance, () => 0n);
  if (held < ENOUGH) await flyby.faucet(player, stellar, STORAGE);
}
