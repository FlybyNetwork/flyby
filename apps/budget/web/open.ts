import { readFileSync } from "node:fs";
import { clientOptions, type StellarNetwork, uploadCode } from "@flyby/sdk";
import { Client as Account } from "@flyby/sdk/bindings/stellar/allowance/index.js";
import type { contract, Keypair } from "@stellar/stellar-sdk";

const CODE = new URL("../../../contracts/stellar/flyby_allowance.wasm", import.meta.url);

export interface Terms {
  /** The program's address on Stellar. */
  agent: Keypair;
  token: string;
  /** The only ones that it can pay. */
  to: string[];
  perMinute: bigint;
  /** In seconds. */
  time: number;
  total: bigint;
}

/** Puts `total` of the owner's money in a budget of its own on Stellar, and returns its address. One transaction, which the owner signs. */
export async function open(net: StellarNetwork, owner: Keypair, { agent, token, to, perMinute, time, total }: Terms) {
  const wasmHash = await uploadCode(net, owner, readFileSync(CODE));
  const made = await Account.deploy(
    { owner: owner.publicKey(), agent: Buffer.from(agent.rawPublicKey()), token, to, per_minute: perMinute, time: BigInt(time), total },
    { ...clientOptions(net, owner), wasmHash },
  );
  return ((await made.signAndSend()).result as contract.Client).options.contractId;
}

/** Ends a budget, and has what is left sent to its owner. */
export async function close(net: StellarNetwork, owner: Keypair, budget: string) {
  const tx = await new Account({ ...clientOptions(net, owner), contractId: budget }).close();
  return (await tx.signAndSend()).result;
}
