// The price guard that an app's contract on Stellar asks.

import { existsSync, readFileSync } from "node:fs";
import { clientOptions, NETWORKS, type StellarNetwork, uploadCode } from "@flyby/sdk";
import { Client as Guard } from "@flyby/sdk/bindings/stellar/guard/index.js";
import type { Keypair } from "@stellar/stellar-sdk";

/** Oracles on testnet that aren't ours: https://developers.stellar.org/docs/data/oracles/oracle-providers */
export const OTHERS = ([
  ["Reflector", "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63"],
  ["RedStone", "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3"],
  ["Chainlink", "CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4"],
] as const).map(([tag, address]) => ({ kind: { tag, values: undefined }, address }));

const code = new URL("../contracts/stellar/flyby_guard.wasm", import.meta.url);

/** Makes a guard that asks those three. Ours can't be a fourth: it reads the hub, which runs the check and can't be called meanwhile.
 * Other networks have no such oracles, and a project of its own doesn't have the guard's code. Then there is none. */
export async function guardOf(network: StellarNetwork, owner: Keypair) {
  if (network.passphrase !== NETWORKS.testnet.passphrase || !existsSync(code)) {
    console.log("There is no price guard here, so no price on Stellar counts as checked");
    return null;
  }
  const wasmHash = await uploadCode(network, owner, readFileSync(code));
  const made = await Guard.deploy({ sources: OTHERS }, { ...clientOptions(network, owner), wasmHash });
  return (await made.signAndSend()).result.options.contractId;
}
