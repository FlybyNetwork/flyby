import { readFileSync } from "node:fs";
import {
  Address,
  Asset,
  Contract,
  contract,
  hash,
  type Keypair,
  Operation,
  rpc,
  scvSortedMap,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { flyby_engine } from "./bindings/flyby_port.ts";
import { type ActionCall, type Commit, Client as Hub } from "./bindings/stellar/hub/index.js";

const ARTIFACTS = new URL("../../stellar/target/wasm32v1-none/release/", import.meta.url);

export interface StellarNetwork {
  rpcUrl: string;
  passphrase: string;
  friendbot: string;
}

export const NETWORKS = {
  /** `docker run -p 8400:8000 stellar/quickstart --local --enable rpc` */
  local: {
    rpcUrl: "http://127.0.0.1:8400/rpc",
    passphrase: "Standalone Network ; February 2017",
    friendbot: "http://127.0.0.1:8400/friendbot",
  },
  testnet: {
    rpcUrl: "https://soroban-testnet.stellar.org",
    passphrase: "Test SDF Network ; September 2015",
    friendbot: "https://friendbot.stellar.org",
  },
} satisfies Record<string, StellarNetwork>;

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

/** Options for any generated contract client, with `key` paying and signing. */
export function clientOptions(net: StellarNetwork, key: Keypair) {
  return {
    rpcUrl: net.rpcUrl,
    networkPassphrase: net.passphrase,
    allowHttp: net.rpcUrl.startsWith("http://"),
    publicKey: key.publicKey(),
    ...contract.basicNodeSigner(key, net.passphrase),
  };
}

export function openRpc(net: StellarNetwork) {
  return new rpc.Server(net.rpcUrl, { allowHttp: net.rpcUrl.startsWith("http://") });
}

export function openHub(net: StellarNetwork, contractId: string, key: Keypair) {
  return new Hub({ ...clientOptions(net, key), contractId });
}

/** Creates and funds a test account. */
export async function friendbot(net: StellarNetwork, address: string) {
  const answer = await fetch(`${net.friendbot}?addr=${encodeURIComponent(address)}`);
  if (!answer.ok) throw new Error(`Friendbot refused: ${answer.status}`);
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

type EngineStellarAddress = flyby_engine.v0_1.StellarAddress;

/** An address as the engine's contracts hold it. */
export function toEngine(address: string): EngineStellarAddress {
  return StrKey.isValidContract(address)
    ? { case: "Contract", value: [bytes32(StrKey.decodeContract(address))] }
    : { case: "Account", value: [bytes32(StrKey.decodeEd25519PublicKey(address))] };
}

export function fromEngine(address: EngineStellarAddress) {
  const raw = Uint8Array.from(address.value[0]);
  return address.case === "Contract"
    ? StrKey.encodeContract(raw)
    : StrKey.encodeEd25519PublicKey(raw);
}

function bytes32(raw: Uint8Array) {
  return Uint8Array.from(raw) as EngineStellarAddress["value"][0];
}
