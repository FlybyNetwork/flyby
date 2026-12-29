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

/** Anyone can register one, and each is asked about by itself. */
const MOST_OPERATORS = 100;

/** What the hub's books say it holds of each of a session's tokens, for all its operators as they share one balance, and what it
 * really has. Of a hub with very many operators only the first are counted, so `isAll` is false. */
export async function holdings(session: Pick<Status, "network" | "hub" | "tokens">, read = from(session)) {
  // The hub numbers them from 1, without a gap.
  let count = 0;
  while (count <= MOST_OPERATORS && (await read.isOperator(count + 1))) count++;
  const isAll = count <= MOST_OPERATORS;
  const operators = Array.from({ length: Math.min(count, MOST_OPERATORS) }, (_, i) => i + 1);
  const tokens = await Promise.all(session.tokens.map(async ({ symbol, stellar }) => {
    // A server can be a ledger behind.
    for (let tries = 0; ; tries++) {
      // Read on both sides, as a deposit or a cash-out can come in between.
      const before = await read.balance(stellar);
      let books = 0n;
      for (const operator of operators) {
        const { deposited, paid } = await read.pool(operator, stellar);
        books += deposited - paid;
      }
      const after = await read.balance(stellar);
      const has = before > after ? before : after;
      if (has >= books || tries === 2) return { symbol, books, has };
      await new Promise((done) => setTimeout(done, 6000));
    }
  }));
  return { tokens, isAll };
}
