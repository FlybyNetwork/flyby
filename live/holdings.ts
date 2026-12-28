import { openHub, readOptions, type Status } from "@flyby/sdk";
import { contract } from "@stellar/stellar-sdk";

type Token = { balance: (args: { id: string }) => Promise<{ result: bigint }> };
type Read = { pool: (token: string) => Promise<{ deposited: bigint; paid: bigint }>; balance: (token: string) => Promise<bigint> };

/** What the hub's books say it holds of each token for a session, and what it really has. */
export async function holdings({ network, hub, operator, tokens }: Pick<Status, "network" | "hub" | "operator" | "tokens">, read: Read = {
  pool: async (token) => (await openHub(network, hub).pool({ operator, token })).result,
  balance: async (token) => {
    const client = (await contract.Client.from({ ...readOptions(network), contractId: token })) as unknown as Token;
    return (await client.balance({ id: hub })).result;
  },
}) {
  return Promise.all(tokens.map(async ({ symbol, stellar }) => {
    // A deposit or a cash-out can come between two reads, and a server can be a ledger behind.
    for (let tries = 0; ; tries++) {
      const { deposited, paid } = await read.pool(stellar);
      const has = await read.balance(stellar);
      if (has >= deposited - paid || tries === 2) return { symbol, books: deposited - paid, has };
      await new Promise((done) => setTimeout(done, 6000));
    }
  }));
}
