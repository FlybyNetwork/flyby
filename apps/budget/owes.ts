import { lumens, once, type Owing } from "../owed.ts";
import { budget, Budgets } from "./src/budget.ts";

/** What players have in the contract, for --replace and live/owed.ts. */
export const owes: Owing = async (address, { all }) => {
  const ids = once((await all(address, "FundEvent", budget.v0_1.FundEvent)).map((e) => e.budget as bigint));
  return { isXlmOnly: true, parts: ids.map((id) => ({ ask: Budgets.v0_1.budget.viewRequest({ address, args: { id } }), owes: (b) => lumens(b.over ? 0n : b.left) })) };
};
