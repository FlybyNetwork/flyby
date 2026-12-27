import { type Flyby, TOKEN } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";

/** Session tokens to ask the faucet for. A call needs more than five at hand and uses hardly any, and one who asks for few
 * leaves more for others behind the same address. */
export const STORAGE = 6;

/** Has the faucet give a player what a call needs, unless they have it. */
export async function fund(flyby: Flyby, player: ContractAddress) {
  const { rawBalance } = await flyby.client.getBalance({ address: player });
  if (rawBalance < BigInt(STORAGE) * TOKEN) await flyby.faucet(player, undefined, STORAGE);
}
