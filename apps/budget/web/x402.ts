// x402, version 2, over HTTP, with its scheme `exact` on Stellar: what a shop and a buyer tell each other.
// https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_stellar.md

import { NETWORKS, type StellarNetwork } from "@flyby/sdk";
import { Address, buildAuthorizationEntryPreimage, type Operation, hash, type rpc, scValToNative, Transaction, xdr } from "@stellar/stellar-sdk";

export const VERSION = 2;
export const SCHEME = "exact";
/** Ledgers close at least this often, so a signature counted by it ends no later than the shop allows. */
export const LEDGER_S = 5;
/** Tells a shop that two requests are one purchase. */
export const PAYMENT_ID = "payment-identifier";

/** One way to pay that a shop takes. */
export interface Offer {
  scheme: string;
  network: string;
  /** In the token's smallest part. */
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra?: Record<string, unknown>;
}

interface Resource {
  url: string;
  description?: string;
  mimeType?: string;
}

type Extensions = Record<string, { info?: Record<string, unknown>; schema?: unknown } | undefined>;

export interface Asked {
  x402Version: number;
  error?: string;
  resource: Resource;
  accepts: Offer[];
  extensions?: Extensions;
}

export interface Payment {
  x402Version: number;
  resource?: Resource;
  accepted: Offer;
  payload: { transaction: string };
  extensions?: Extensions;
}

export interface Settled {
  success: boolean;
  errorReason?: string;
  errorMessage?: string;
  payer?: string;
  transaction: string;
  network: string;
}

export const pack = (message: Asked | Payment | Settled) => Buffer.from(JSON.stringify(message)).toString("base64");
export const unpack = (header: string) => JSON.parse(Buffer.from(header, "base64").toString()) as unknown;

export const networkOf = ({ passphrase }: StellarNetwork) => (passphrase === NETWORKS.testnet.passphrase ? "stellar:testnet" : "stellar:local");

/** The one transfer that a payment signs. */
export interface Transfer {
  asset: string;
  from: string;
  to: string;
  amount: bigint;
  /** What was signed, which names the payment: Stellar takes it once, in whatever transaction. */
  id: string;
  nonce: bigint;
  /** The last ledger that takes it. */
  until: number;
  isSigned: boolean;
  /** Who else is named in it: whoever sends the transaction must not be. */
  sources: string[];
  call: Operation.InvokeHostFunction;
}

/** Reads a payment's transaction. Throws the x402 name of what is wrong if it is anything but one transfer that one address agrees to. */
export function readTransfer(text: unknown, { passphrase }: Pick<StellarNetwork, "passphrase">): Transfer {
  const wrong = (what: string) => new Error(`invalid_exact_stellar_payload_${what}`);
  let tx: Transaction;
  try {
    tx = new Transaction(String(text), passphrase);
  } catch {
    throw wrong("malformed");
  }
  const [call, ...more] = tx.operations;
  if (call?.type !== "invokeHostFunction" || more.length || call.func.type !== "hostFunctionTypeInvokeContract") throw wrong("wrong_operation");
  const { contractAddress, functionName, args } = call.func.invokeContract;
  if (functionName.toString() !== "transfer" || args.length !== 3) throw wrong("wrong_function_name");
  if (!args.slice(0, 2).every((arg) => arg.type === "scvAddress") || args[2]!.type !== "scvI128") throw wrong("malformed");
  const [from, to, amount] = args.map((arg) => scValToNative(arg)) as [string, string, bigint];

  const [entry, ...others] = call.auth ?? [];
  if (!entry) throw wrong("no_auth_entries");
  if (others.length) throw wrong("unexpected_auth_entries");
  const signed = credentialsOf(entry.credentials);
  if (!signed) throw wrong("unsupported_credential_type");
  if (Address.fromScAddress(signed.address).toString() !== from) throw wrong("missing_payer_signature");
  const { function: agreed, subInvocations } = entry.rootInvocation;
  if (subInvocations.length) throw wrong("has_subinvocations");
  if (agreed.type !== "sorobanAuthorizedFunctionTypeContractFn" || agreed.contractFn.toXdr("base64") !== call.func.invokeContract.toXdr("base64")) {
    throw wrong("wrong_operation");
  }
  return {
    asset: Address.fromScAddress(contractAddress).toString(), from, to, amount,
    id: idOf(entry, signed.signatureExpirationLedger, passphrase),
    nonce: BigInt(signed.nonce), until: signed.signatureExpirationLedger, isSigned: signed.signature.type !== "scvVoid",
    sources: [tx.source, ...(call.source ? [call.source] : [])], call,
  };
}

/** What a signature is of. */
const idOf = (entry: xdr.SorobanAuthorizationEntry, until: number, passphrase: string) =>
  Buffer.from(hash(buildAuthorizationEntryPreimage(entry, until, passphrase).toXdr())).toString("hex");

/** Who signed what in a transaction, however the signature is wrapped. None for its sender, who signs the whole of it. */
export function signedOf(entry: xdr.SorobanAuthorizationEntry, passphrase: string) {
  const { credentials, rootInvocation } = entry;
  const isWrapped = credentials.type === "sorobanCredentialsAddressWithDelegates";
  const signed = isWrapped ? credentials.addressWithDelegates.addressCredentials : credentialsOf(credentials);
  if (!signed) return;
  // The payer signs the same with others beside it as without.
  const plain = isWrapped ? new xdr.SorobanAuthorizationEntry({ rootInvocation, credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(signed) }) : entry;
  return { address: Address.fromScAddress(signed.address).toString(), id: idOf(plain, signed.signatureExpirationLedger, passphrase) };
}

/** Undefined for those that the scheme doesn't take. */
function credentialsOf(credentials: xdr.SorobanCredentials) {
  if (credentials.type === "sorobanCredentialsAddress") return credentials.address;
  if (credentials.type === "sorobanCredentialsAddressV2") return credentials.addressV2;
}
