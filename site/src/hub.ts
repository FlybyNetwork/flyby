import { NETWORKS, type StellarNetwork } from "@flyby/sdk";

/** Where a page asks for what the operator shall not vouch for: Stellar's own public server if the session is on the test network. The one
 * that the session names is the operator's choice, so it's asked only on networks that we know no other for. */
export const serverOf = (named: StellarNetwork): StellarNetwork => (named.passphrase === NETWORKS.testnet.passphrase ? NETWORKS.testnet : named);
