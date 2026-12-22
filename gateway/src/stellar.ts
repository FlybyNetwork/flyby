import { readFileSync } from "node:fs";
import { openRpc, type StellarNetwork } from "@flyby/sdk";
import type { ActionCall, Commit, Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import {
  Address,
  Asset,
  Contract,
  hash,
  type Keypair,
  Operation,
  rpc,
  scvSortedMap,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

const ARTIFACTS = new URL("../../stellar/target/wasm32v1-none/release/", import.meta.url);

export interface Bundle {
  app: string;
  commits: Commit[];
  actions: ActionCall[];
}

export interface CashOut {
  token: string;
  player: Uint8Array;
  to: string;
  total: bigint;
}

/** Puts a built contract's code on Stellar and returns its hash. */
export async function uploadCode(net: StellarNetwork, key: Keypair, name: string) {
  const wasm = readFileSync(new URL(`${name}.wasm`, ARTIFACTS));
  await perform(net, key, Operation.uploadContractWasm({ wasm }));
  return hash(wasm);
}

/** The contract of Stellar's own XLM, created if this network does not have it yet. */
export async function nativeToken(net: StellarNetwork, key: Keypair) {
  const asset = Asset.native();
  const id = asset.contractId(net.passphrase);
  const { entries } = await openRpc(net).getLedgerEntries(new Contract(id).getFootprint());
  if (entries.length === 0) {
    await perform(net, key, Operation.createStellarAssetContract({ asset }));
  }
  return id;
}

async function perform(net: StellarNetwork, key: Keypair, operation: xdr.Operation) {
  const server = openRpc(net);
  const tx = new TransactionBuilder(await server.getAccount(key.publicKey()), {
    fee: "1000000",
    networkPassphrase: net.passphrase,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  const ready = await server.prepareTransaction(tx);
  ready.sign(key);
  const sent = await server.sendTransaction(ready);
  const done = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Transaction ${sent.hash} failed: ${done.status}`);
  }
}

/** Signs what `FlybyHub::commit` checks. */
export function signBundle(
  hub: Hub,
  operator: number,
  { app, commits, actions }: Bundle,
  signer: Keypair,
) {
  const args = { operator, app, commits, actions, signatures: [] };
  return sign(hub, "flyby_bundle_v1", "commit", args, signer);
}

/** Signs what `FlybyHub::cash_out` checks. */
export function signCashOut(hub: Hub, operator: number, out: CashOut, signer: Keypair) {
  return sign(hub, "flyby_cash_out_v1", "cash_out", { operator, ...out, signatures: [] }, signer);
}

/** Both signed messages are the call's own arguments plus where they are valid. */
function sign(hub: Hub, domain: string, method: string, args: object, signer: Keypair) {
  const names = hub.spec.getFunc(method).inputs.map((i) => i.name.toString());
  const values = hub.spec.funcArgsToScVals(method, args);
  const { contractId, networkPassphrase } = hub.options;
  const fields: Record<string, xdr.ScVal> = {
    ...Object.fromEntries(names.map((name, i) => [name, values[i]!])),
    domain: xdr.ScVal.scvSymbol(domain),
    network: xdr.ScVal.scvBytes(hash(new TextEncoder().encode(networkPassphrase))),
    hub: new Address(contractId).toScVal(),
  };
  delete fields.signatures;
  const message = scvSortedMap(
    Object.entries(fields).map(
      ([name, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val }),
    ),
  );
  return [{ signer: 0, signature: signer.sign(message.toXdr()) }];
}
