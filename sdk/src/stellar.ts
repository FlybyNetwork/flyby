import { contract, type Keypair, rpc, StrKey } from "@stellar/stellar-sdk";
import type { flyby_engine } from "./bindings/flyby_port.ts";
import { Client as Hub } from "./bindings/stellar/hub/index.js";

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

/** Options for any generated contract client, with `key` paying and signing. */
export function clientOptions(net: StellarNetwork, key: Keypair) {
  return {
    rpcUrl: net.rpcUrl,
    server: openRpc(net),
    allowHttp: net.rpcUrl.startsWith("http://"),
    networkPassphrase: net.passphrase,
    publicKey: key.publicKey(),
    ...contract.basicNodeSigner(key, net.passphrase),
  };
}

export function openRpc(net: StellarNetwork) {
  // One silent server must not hold up every app.
  return new rpc.Server(net.rpcUrl, {
    allowHttp: net.rpcUrl.startsWith("http://"),
    timeout: 30_000,
  });
}

export function openHub(net: StellarNetwork, contractId: string, key: Keypair) {
  return new Hub({ ...clientOptions(net, key), contractId });
}

/** Creates and funds a test account, unless it already exists. */
export async function friendbot(net: StellarNetwork, address: string) {
  const answer = await fetch(`${net.friendbot}?addr=${encodeURIComponent(address)}`);
  if (answer.ok) return;
  const exists = await openRpc(net).getAccount(address).then(() => true, () => false);
  if (!exists) throw new Error(`Friendbot refused: ${answer.status}`);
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
