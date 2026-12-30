import { clientOptions, type ContractSigner, readOptions, type StellarNetwork, type StellarSigner } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/stream/index.js";
import type { Numbered } from "../../out.ts";

/** A payer's streams on Stellar, for when no session answers. */
export function streams({ network, home }: { network: StellarNetwork; home: string }): Numbered {
  const as = (from: StellarSigner | ContractSigner) => new Home({ ...clientOptions(network, "payer" in from ? from.payer : from), contractId: home });
  return {
    count: async (payer) => (await new Home({ ...readOptions(network), contractId: home }).streams({ payer })).result,
    end: (from, payer, id) => as(from).end({ payer, id }),
    rollback: (from, payer, id) => as(from).rollback({ payer, id }),
  };
}
