import { addressOf, checkAllowed, type ContractSigner, NotTaken, signFor, type StellarSigner } from "@flyby/sdk";
import type { contract, Keypair } from "@stellar/stellar-sdk";
import { unsure } from "./send.ts";
import { WalletError } from "./wallet.ts";

/** Has the account of whoever signed in agree to a call that moves none of their money, sends it to Stellar and gives what it returned. */
export async function sendAs<T>(tx: contract.AssembledTransaction<T>, from: Keypair | StellarSigner | ContractSigner) {
  // Throws if Stellar would refuse the call, before anybody is asked about it.
  void tx.simulationData;
  const self = addressOf(from);
  // No money goes with it: of nothing, to themselves, is the one transfer that may.
  checkAllowed(tx, tx.options.contractId, self, self, 0n);
  await signFor(tx, from).catch((e) => {
    throw e instanceof WalletError ? new NotTaken("You did not confirm it, so nothing was signed", { cause: e }) : e;
  });
  return (await tx.send().catch(unsure)).result;
}
