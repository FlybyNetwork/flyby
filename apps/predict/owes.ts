import { lumens, once, type Owing } from "../owed.ts";
import { predict, Predict } from "./src/predict.ts";

/** What players have in the contract, for --replace and live/owed.ts. */
export const owes: Owing = async (address, { all }) => {
  const [told, ended] = await Promise.all([all(address, "BetEvent", predict.v0_1.BetEvent), all(address, "SettleEvent", predict.v0_1.SettleEvent)]);
  // Each comes again with its start price.
  const bets = once(told, (e) => String(e.bet.id));
  const done = new Set(ended.map((e) => e.bet.id as bigint));
  return {
    parts: [
      { ask: Predict.v0_1.bank.viewRequest({ address, args: undefined }), owes: lumens, stays: true },
      ...bets.filter((e) => !done.has(e.bet.id)).map(({ player, bet }) => ({
        ask: Predict.v0_1.look.viewRequest({ address, args: { player, after: bet.id - 1n } }),
        // The stake, and as much from the bank.
        owes: ({ bets: [first] }: { bets: { id: bigint }[] }) => lumens(first?.id === bet.id ? 2n * bet.stake : 0n),
        isDue: true,
      })),
    ],
    says: Predict.v0_1.owed.viewRequest({ address, args: undefined }),
  };
};
