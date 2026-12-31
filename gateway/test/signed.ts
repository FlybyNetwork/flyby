import { contractAddress, Ed25519Signer } from "@thruputchain/client";
import { connect, gas, openWallet } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";

/** What an engine says that isn't there, by the method it is asked for. */
export const SAYS: Record<string, object> = {
  getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "sendTransaction", "faucet_requestAirdrop"] },
  getNetworkInfo: { networkHash: "1".repeat(32) },
  getChainTip: { blockHeight: "1000", blockHash: "1".repeat(32) },
};
export const push = () => FlybyFeed.v0_1.push.invocation(contractAddress(new Uint8Array(32).fill(9)), gas(), { price: 1n, seen: 0n, until: 0n });

/** A signed call, as it goes to the engine. */
export async function signedCall() {
  let body = "";
  const client = await connect("http://127.0.0.1:1", { fetch: async (_, request) => {
    const { id, method } = JSON.parse(body = String(request!.body));
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: SAYS[method] }), { status: method === "sendTransaction" ? 500 : 200 });
  } });
  await openWallet(client, Ed25519Signer.fromSeed(Buffer.alloc(32, 7))).execute({ invocation: push(), gasLimit: gas(), expiryBlocks: 100n }).catch(() => {});
  return body;
}
