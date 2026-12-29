import { addressOf, checkAllowed, type ContractSigner, NotTaken, signFor, type StellarSigner } from "@flyby/sdk";
import type { contract, Keypair } from "@stellar/stellar-sdk";
import { unsure } from "./send.ts";
import { WalletError } from "./wallet.ts";

/** Has the account of whoever signed in agree to a call, sends it to Stellar and gives what it returned. `check` throws if more would be
 * agreed to than that. Unless it's given, the call may move none of their money. */
export async function sendAs<T>(tx: contract.AssembledTransaction<T>, from: Keypair | StellarSigner | ContractSigner, check = () => {
  const self = addressOf(from);
  // Of nothing, to themselves, is the one transfer that may go with it.
  checkAllowed(tx, tx.options.contractId, self, self, 0n);
}) {
  // Throws if Stellar would refuse the call, before anybody is asked about it.
  void tx.simulationData;
  check();
  await signFor(tx, from).catch((e) => {
    throw e instanceof WalletError ? new NotTaken("You did not confirm it, so nothing was signed", { cause: e }) : e;
  });
  return (await tx.send().catch(unsure)).result;
}
