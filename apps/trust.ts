import { Asset, contract, Keypair, Operation, scValToNative, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { addressOf, friendbot, lateBy, openRpc, readOptions, refill, sendOnce, type StellarNetwork, type StellarSigner, TOKEN } from "@flyby/sdk";

/** A trustline costs a small fee, and has the account keep half an XLM. */
const ENOUGH = 5n * TOKEN;

/** The asset that a token's contract on Stellar stands for. */
async function assetOf(net: StellarNetwork, token: string) {
  const { result } = await contract.AssembledTransaction.build<string>({
    ...readOptions(net), contractId: token, method: "name", args: [], parseResultXdr: scValToNative,
  });
  const [code = "", issuer] = result.split(":");
  const asset = new Asset(code, issuer);
  // Only the session's own Stellar server says what it is called.
  if (asset.contractId(net.passphrase) !== token) throw new Error(`${result} is not the asset of ${token}`);
  return asset;
}

/** Sees to it that an account on the test network can be paid a token: makes it if it is new, and gives it a trustline,
 * which its owner has to approve once. `asks` is called just before. A contract's account needs none of this. */
export async function trust(net: StellarNetwork, owner: Keypair | StellarSigner, token: string, asks = () => {}) {
  const address = addressOf(owner);
  const server = openRpc(net);
  if (!(await server.getAccount(address).then(() => true, () => false))) await friendbot(net, address);
  const asset = await assetOf(net, token);
  const has = await server.getTrustline(address, asset).then(() => true, (e) => {
    if (!String(e).includes("not found")) throw e;
  });
  if (has) return;
  await refill(net, address, ENOUGH);
  const sign = async () => {
    const plain = new TransactionBuilder(await server.getAccount(address), { fee: "100000", networkPassphrase: net.passphrase })
      .addOperation(Operation.changeTrust({ asset }))
      // A person has to read and approve it.
      .setTimeout(300 + (await lateBy(server)))
      .build();
    if (owner instanceof Keypair) {
      plain.sign(owner);
      return plain;
    }
    asks();
    const { signedTxXdr } = await owner.signTransaction(plain.toXdr(), { address, networkPassphrase: net.passphrase });
    const signed = TransactionBuilder.fromXdr(signedTxXdr, net.passphrase) as Transaction;
    const key = Keypair.fromPublicKey(address);
    // A wallet may be on another account or network.
    if (!signed.signatures.some(({ signature }) => key.verify(plain.hash(), signature))) {
      throw new Error(`The wallet did not sign this transaction for ${address} on this network`);
    }
    return signed;
  };
  // After a reload the one that was approved goes on.
  const place = `trustline-${address}-${token}`;
  await sendOnce(net, sign, {
    get: () => localStorage.getItem(place),
    set: (xdr) => (xdr ? localStorage.setItem(place, xdr) : localStorage.removeItem(place)),
  });
  localStorage.removeItem(place);
}
