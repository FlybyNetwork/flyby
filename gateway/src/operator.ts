import { contract, Keypair } from "@stellar/stellar-sdk";
import { friendbot, openHub, type StellarNetwork } from "@flyby/sdk";

/** Has the hub do what an operator's owner signs. A new account sends it, as the gateway takes a transaction of the owner's
 * account that it didn't make for another copy of the session. */
export async function asOwner(net: StellarNetwork, contractId: string, owner: Keypair) {
  const sender = Keypair.random();
  await Promise.all([sender, owner].map((key) => friendbot(net, key.publicKey())));
  const hub = openHub(net, contractId, sender);
  const { signAuthEntry } = contract.basicNodeSigner(owner, net.passphrase);
  return {
    hub,
    async send<T>(call: Promise<contract.AssembledTransaction<contract.Result<T>>>) {
      const ready = await call;
      // What the hub refuses is not sent.
      ready.result.unwrap();
      await ready.signAuthEntries({ address: owner.publicKey(), signAuthEntry });
      return (await ready.signAndSend()).result.unwrap();
    },
  };
}
