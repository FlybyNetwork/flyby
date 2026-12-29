import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { BID, errorCode, openRpc, type StellarNetwork, uploadCode as upload } from "@flyby/sdk";
import type { ActionCall, Commit, Client as Hub, SignerChange } from "@flyby/sdk/bindings/stellar/hub/index.js";
import {
  Address,
  Asset,
  Contract,
  contract,
  hash,
  type Keypair,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  scvSortedMap,
  SorobanDataBuilder,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { askCouncil, type Claim, type Council } from "./council.ts";
import { answered } from "./within.ts";

const ARTIFACTS = new URL("../../contracts/stellar/", import.meta.url);

export interface Bundle {
  app: string;
  commits: Commit[];
  actions: ActionCall[];
}

/** What a commit follows is only known when it is sent. */
export interface Queued extends Omit<Bundle, "commits" | "actions"> {
  commits: Omit<Commit, "after">[];
  /** Each with the record it was sent for. */
  actions: (ActionCall & { delegation: bigint })[];
}

export interface CashOut {
  token: string;
  player: Uint8Array;
  to: string;
  total: bigint;
  /** How much of the total is still to be paid, as far as we know. */
  amount: bigint;
}

/** Puts our build of a contract on Stellar and returns its hash. */
export const uploadCode = (net: StellarNetwork, key: Keypair, name: string) => upload(net, key, readFileSync(new URL(`${name}.wasm`, ARTIFACTS)));

/** Whether a contract on Stellar runs our build of `name`. */
export async function runsOurs(server: Pick<rpc.Server, "getContractWasmByContractId">, contractId: string, name: string) {
  const code = await server.getContractWasmByContractId(contractId);
  return Buffer.from(code).equals(readFileSync(new URL(`${name}.wasm`, ARTIFACTS)));
}

/** The contract of a Stellar asset, created if this network does not have it yet. */
export async function assetContract(net: StellarNetwork, key: Keypair, asset = Asset.native()) {
  const id = asset.contractId(net.passphrase);
  const { entries } = await openRpc(net).getLedgerEntries(new Contract(id).getFootprint());
  if (entries.length === 0) {
    await perform(net, key, Operation.createStellarAssetContract({ asset }));
  }
  return id;
}

function perform(net: StellarNetwork, key: Keypair, operation: xdr.Operation) {
  return submit(openRpc(net), net.passphrase, key, operation);
}

/** Stellar looked at the transaction and will not take it as it is. `why` is the number of the error that a contract refused with, if
 * one did. From 9 on, those of a cash-out are the token's. */
export class Refused extends Error {
  readonly why: number;
  constructor(message: string, why = errorCode(message) || 0) {
    super(message);
    this.why = why;
  }
}

export const refusedWith = (e: unknown) => (e instanceof Refused ? e.why : 0);
/** What the token says of whoever has too little or is frozen, which can be the hub, or takes no more. */
export const BALANCE = 10;
export const DEAUTHORIZED = 11;
export const NO_TRUSTLINE = 13;
/** A new account takes 1 XLM to open. */
export const TOO_LITTLE = 14;
/** Our own number: one of the first two, and it isn't the hub. */
export const FULL_OR_FROZEN = 100;
/** One of the first two, and nobody could be asked whose matter it is. */
export const UNSURE = 101;

/** Refusals that say nothing about the call itself. */
const PASSING = new Set([
  "txBadSeq",
  "txInsufficientBalance",
  "txInsufficientFee",
  "txInternalError",
  "txNoAccount",
  "txTooEarly",
  "txTooLate",
]);
const VALID_SECONDS = 60;
/** How long the token may take to say what the hub has of it: the other cash-outs wait meanwhile. */
const ASK_MS = 5000;
/** In stroops: 1 XLM. We pay for whatever the apps' code does, storage rent included. */
const MAX_FEE = 10_000_000n;
/** More than any network takes. An RPC server answers half a megabyte in base64 with
 * errors that look like its own trouble, which would be tried again unchanged. */
const MOST_BYTES = 300_000;

/** Sends one operation and waits for it. `key` pays, and its signature stands
 * for nothing beyond what the operation itself says it authorises. */
async function submit(
  server: rpc.Server,
  passphrase: string,
  key: Keypair,
  operation: xdr.Operation,
  signal?: AbortSignal,
  maxFee?: bigint,
  sending?: (tx: Transaction) => Promise<void>,
  footprint?: xdr.SorobanTransactionData,
) {
  const builder = new TransactionBuilder(await server.getAccount(key.publicKey()), {
    fee: BID,
    networkPassphrase: passphrase,
  });
  if (footprint) builder.setSorobanData(footprint);
  const tx = builder.addOperation(operation).setTimeout(VALID_SECONDS).build();
  if (tx.toEnvelope().toXdr().length > MOST_BYTES) throw new Refused("It is too large");
  // "enforce" fails on a missing authorisation; the default would add it for us to sign.
  const simulated = await asked(server.simulateTransaction(tx, undefined, footprint ? undefined : "enforce"));
  if (rpc.Api.isSimulationError(simulated)) throw new Refused(simulated.error);
  if (maxFee !== undefined && BigInt(simulated.minResourceFee) > maxFee) {
    throw new Refused(`It would cost ${simulated.minResourceFee} stroops, over the limit`);
  }
  const ready = rpc.assembleTransaction(tx, simulated).build();
  ready.sign(key);
  signal?.throwIfAborted();
  await sending?.(ready);
  signal?.throwIfAborted();
  return (await land(server, ready, { signal })).txHash;
}

/** Refusals that can also come when the same transaction has landed already. */
const UNTOLD = new Set(["txBadSeq", "txTooLate", "txInsufficientFee", "txInternalError"]);

/** Sends a signed transaction and waits until it has landed or no longer can, as Stellar takes no other of its account before.
 * An answer that does not come says nothing, so it looks for it and sends it again. Calls `queued` once Stellar has it, or may have it. */
export async function land(
  server: Pick<rpc.Server, "sendTransaction" | "getTransaction">,
  tx: Transaction,
  { signal, queued }: { signal?: AbortSignal; queued?: () => void } = {},
) {
  const hash = Buffer.from(tx.hash()).toString("hex");
  const last = Number(tx.timeBounds!.maxTime);
  let [isIn, isUnsure] = [false, false];
  // Stellar's own clock says when it is over, and ours only if Stellar says nothing. It may be set meanwhile, so what is left is counted.
  const end = performance.now() + (last + 30) * 1000 - Date.now();
  for (; performance.now() < end; await sleep(500, undefined, { signal })) {
    if (isIn || isUnsure) {
      const found = await server.getTransaction(hash).catch(() => undefined);
      if (found?.status === rpc.Api.GetTransactionStatus.SUCCESS) return found;
      if (found?.status === rpc.Api.GetTransactionStatus.FAILED) throw new Refused(`Transaction ${hash} failed`);
      if (found && found.latestLedgerCloseTime > last) break;
      if (isIn) continue;
    }
    const sent = await asked(server.sendTransaction(tx)).catch((e) => {
      if (e instanceof Refused) throw e;
    });
    if (sent?.status === "ERROR") {
      const why = sent.errorResult?.result.type ?? "unknown";
      const text = `Stellar refused the transaction: ${why}`;
      if (!isUnsure || !UNTOLD.has(why)) throw PASSING.has(why) ? new Error(text) : new Refused(text);
    }
    if (sent?.status === "TRY_AGAIN_LATER" && !isUnsure) throw new Error("Stellar is busy: TRY_AGAIN_LATER");
    queued?.();
    if (sent?.status === "PENDING" || sent?.status === "DUPLICATE") isIn = true;
    else isUnsure = true;
  }
  throw new Error(`Transaction ${hash} did not land`);
}

/** The RPC server answers a transaction it finds too large with an error of its own. */
async function asked<T>(answer: Promise<T>) {
  try {
    return await answer;
  } catch (e) {
    const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
    if (code === -32602 || code === -32600) throw new Refused(String(message));
    throw e;
  }
}

/** In ledgers of five seconds: 30 days, as the hub gives itself when less than half is left. */
const RENT = 518_400;

/** Pays the hub's rent well before then. Whoever's call finds half of it gone pays for the
 * hub's whole code, which is more than we let a commit or a cash-out cost. */
export async function payRent(
  net: StellarNetwork,
  key: Keypair,
  contractId: string,
  sending?: (tx: Transaction) => Promise<void>,
  most = RENT,
) {
  const server = openRpc(net);
  const instance = new Contract(contractId).getFootprint();
  const code = hash(await server.getContractWasmByContractId(contractId));
  const keys = [instance, xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: code }))];
  const { entries, latestLedger } = await server.getLedgerEntries(...keys);
  const least = Math.min(...entries.map((e) => e.liveUntilLedgerSeq ?? 0)) - latestLedger;
  if (entries.length === 2 && least > (most * 2) / 3) return;
  const footprint = new SorobanDataBuilder().setReadOnly(keys).build();
  await submit(server, net.passphrase, key, Operation.extendFootprintTtl({ extendTo: most }), undefined, undefined, sending, footprint);
}

/** Whether Stellar has a contract. Throws if the server doesn't say, while `getAccount` calls that "not found" too. */
export async function isThere(server: Pick<rpc.Server, "getLedgerEntries">, contractId: string) {
  const { entries, latestLedger } = await server.getLedgerEntries(new Contract(contractId).getFootprint());
  if (!latestLedger) throw new Error("Stellar's server gave an answer without a ledger");
  return entries.length > 0;
}

export interface HubCalls {
  hub: Pick<Hub, "record" | "paid" | "parseEvent" | "spec" | "options">;
  operator: number;
  /** Both throw `Refused`, or something else when it may work later or has worked unseen. */
  commit(bundle: Bundle, signal?: AbortSignal): Promise<string>;
  cashOut(out: CashOut, signal?: AbortSignal): Promise<string>;
}

export function hubCalls(o: {
  stellar: rpc.Server;
  hub: Hub;
  operator: number;
  owner: Keypair;
  payer: Keypair;
  signer: Keypair;
  council?: Council;
  /** Told of each transaction before it is sent. */
  sending?: (tx: Transaction) => Promise<void>;
}): HubCalls {
  const { hub, operator } = o;
  const { contractId, networkPassphrase } = hub.options;
  const call = (method: string, args: object) =>
    new xdr.InvokeContractArgs({
      contractAddress: new Address(contractId).toScAddress(),
      functionName: method,
      args: hub.spec.funcArgsToScVals(method, args),
    });
  const send = (key: Keypair, invocation: xdr.InvokeContractArgs, asOwner: boolean, signal?: AbortSignal) => {
    // A bundle runs code of apps we do not know. Signing for the hub call alone, with
    // nothing below it, means none of them can spend or act in the owner's name.
    const entry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invocation),
        subInvocations: [],
      }),
    });
    const operation = Operation.invokeHostFunction({
      func: xdr.HostFunction.hostFunctionTypeInvokeContract(invocation),
      auth: asOwner ? [entry] : [],
    });
    return submit(o.stellar, networkPassphrase, key, operation, signal, MAX_FEE, o.sending);
  };
  const sign = async (what: Claim, message: Uint8Array, signal?: AbortSignal) => [
    { signer: 0, signature: o.signer.sign(message) },
    ...(o.council ? await askCouncil(o.council, o.signer, what, message, signal) : []),
  ];
  /** Whether the hub could pay this. Throws if the token's contract isn't Stellar's own, whose errors could mean anything. */
  const canPay = async ({ token, amount }: CashOut) => {
    const ask = async <T>(method: string) => {
      const of = { ...hub.options, publicKey: undefined, contractId: token, method, args: [new Address(contractId).toScVal()], parseResultXdr: scValToNative };
      return (await answered(contract.AssembledTransaction.build<T>(of), ASK_MS)).result;
    };
    const [isFree, holds] = await Promise.all([ask<boolean>("authorized"), ask<bigint>("balance")]);
    return isFree && holds >= amount;
  };
  return {
    hub,
    operator,
    commit: async (bundle, signal) => {
      const signatures = await sign({ bundle }, bundleMessage(hub, operator, bundle), signal);
      return send(o.owner, call("commit", { operator, ...bundle, signatures }), true, signal);
    },
    cashOut: async (out, signal) => {
      const signatures = await sign({ out }, cashOutMessage(hub, operator, out), signal);
      try {
        return await send(o.payer, call("cash_out", { operator, ...out, signatures }), false, signal);
      } catch (e) {
        const code = refusedWith(e);
        if (code !== BALANCE && code !== DEAUTHORIZED) throw e;
        const why = await canPay(out).then((can) => (can ? FULL_OR_FROZEN : code), () => UNSURE);
        throw new Refused((e as Refused).message, why);
      }
    },
  };
}

/** What `FlybyHub::commit` wants signed. */
export function bundleMessage(hub: Hub, operator: number, { app, commits, actions }: Bundle) {
  return message(hub, "flyby_bundle_v1", "commit", { operator, app, commits, actions, signatures: [] });
}

/** What `FlybyHub::cash_out` wants signed. */
export function cashOutMessage(hub: Hub, operator: number, { token, player, to, total }: Omit<CashOut, "amount">) {
  // Each by name: a claim comes from outside, and could name another operator.
  return message(hub, "flyby_cash_out_v1", "cash_out", { operator, token, player, to, total, signatures: [] });
}

/** What `FlybyHub::change_signers` wants signed, or `accept_signers`. */
export function signersMessage(hub: Hub, step: "change" | "accept", operator: number, change: Omit<SignerChange, "from">) {
  const { number, signers, threshold } = change;
  const args = { operator, signers, threshold, signatures: [] };
  return message(hub, `flyby_${step}_signers_v1`, "change_signers", args, { number: nativeToScVal(number, { type: "u64" }) });
}

/** The signed messages are the call's own arguments plus where, and in what turn, they are valid. */
function message(hub: Hub, domain: string, method: string, args: object, turn: Record<string, xdr.ScVal> = {}) {
  const names = hub.spec.getFunc(method).inputs.map((i) => i.name.toString());
  const values = hub.spec.funcArgsToScVals(method, args);
  const { contractId, networkPassphrase } = hub.options;
  const fields: Record<string, xdr.ScVal> = {
    ...Object.fromEntries(names.map((name, i) => [name, values[i]!])),
    ...turn,
    domain: xdr.ScVal.scvSymbol(domain),
    network: xdr.ScVal.scvBytes(hash(new TextEncoder().encode(networkPassphrase))),
    hub: new Address(contractId).toScVal(),
  };
  delete fields.signatures;
  return scvSortedMap(
    Object.entries(fields).map(
      ([name, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val }),
    ),
  ).toXdr();
}
