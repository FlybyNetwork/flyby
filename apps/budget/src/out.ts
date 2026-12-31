import { clientOptions, type ContractSigner, readOptions, type StellarNetwork, type StellarSigner } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/budget/index.js";
import type { Numbered } from "../../out.ts";

/** An owner's budgets on Stellar, for when no session answers. */
export function budgets({ network, home }: { network: StellarNetwork; home: string }): Numbered {
  const as = (from: StellarSigner | ContractSigner) => new Home({ ...clientOptions(network, "payer" in from ? from.payer : from), contractId: home });
  return {
    count: async (owner) => (await new Home({ ...readOptions(network), contractId: home }).budgets({ owner })).result,
    end: (from, owner, id) => as(from).end({ owner, id }),
    rollback: (from, owner, id) => as(from).rollback({ owner, id }),
  };
}
