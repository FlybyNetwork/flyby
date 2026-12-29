import { openHub, readOptions, type Status } from "@flyby/sdk";
import { contract } from "@stellar/stellar-sdk";

type Token = { balance: (args: { id: string }) => Promise<{ result: bigint }> };
type Read = {
  isOperator: (operator: number) => Promise<boolean>;
  pool: (operator: number, token: string) => Promise<{ deposited: bigint; paid: bigint }>;
  balance: (token: string) => Promise<bigint>;
};

const from = ({ network, hub }: Pick<Status, "network" | "hub">): Read => ({
  isOperator: async (operator) => (await openHub(network, hub).operator({ operator })).result.isOk(),
  pool: async (operator, token) => (await openHub(network, hub).pool({ operator, token })).result,
  balance: async (token) => {
    const client = (await contract.Client.from({ ...readOptions(network), contractId: token })) as unknown as Token;
    return (await client.balance({ id: hub })).result;
  },
});

/** What the hub's books say it holds of each of a session's tokens, for all its operators as they share one balance, and what it really has. */
export async function holdings(session: Pick<Status, "network" | "hub" | "tokens">, read = from(session)) {
  // The hub numbers them from 1, without a gap.
  const operators: number[] = [];
  while (await read.isOperator(operators.length + 1)) operators.push(operators.length + 1);
  return Promise.all(session.tokens.map(async ({ symbol, stellar }) => {
    // A deposit or a cash-out can come between two reads, and a server can be a ledger behind.
    for (let tries = 0; ; tries++) {
      let books = 0n;
      for (const operator of operators) {
        const { deposited, paid } = await read.pool(operator, stellar);
        books += deposited - paid;
      }
      const has = await read.balance(stellar);
      if (has >= books || tries === 2) return { symbol, books, has };
      await new Promise((done) => setTimeout(done, 6000));
    }
  }));
}
