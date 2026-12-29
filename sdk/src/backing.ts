import { ERC20 } from "./bindings/flyby_token.ts";
import type { Client } from "./engine.ts";
import { engineAddress, type Status } from "./flyby.ts";
import { openHub } from "./stellar.ts";

type Session = Pick<Status, "network" | "hub" | "operator" | "tokens">;

export interface Backing {
  symbol: string;
  /** What the hub's books on Stellar hold for this session. */
  held: bigint;
  /** What all accounts in the session have together, which is never more. */
  owed: bigint;
}

/** Reads what stands behind each token of a session: the hub from Stellar, not from the operator.
 * Another Stellar server can be a ledger behind, so only a shortfall that stays is one. */
export async function readBacking({ network, hub: address, operator, tokens }: Session, client: Client) {
  const hub = openHub(network, address);
  return Promise.all(tokens.map(async ({ symbol, stellar, engine }): Promise<Backing> => {
    const holds = async () => {
      const { deposited, paid } = (await hub.pool({ operator, token: stellar })).result;
      return deposited - paid;
    };
    // Read on both sides, as a deposit or a cash-out can come in between.
    const before = await holds();
    const { value: owed } = await ERC20.v0_1.totalSupply.view({ client, address: engineAddress(engine), args: undefined });
    const after = await holds();
    return { symbol, held: before > after ? before : after, owed };
  }));
}
