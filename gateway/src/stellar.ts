import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { BID, errorCode, lacksCall, openRpc, randomKeyName, randomKeyAt, type StellarNetwork, uploadCode as upload } from "@flyby/sdk";
import type { Account, ActionCall, Commit, Client as Hub, SignerChange, Standing, TokenResults } from "@flyby/sdk/bindings/stellar/hub/index.js";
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
import { askCouncil, type Claim, type Council, OTHER_STATE, UNLIKE } from "./council.ts";
import type { Line } from "./line.ts";
import { answered } from "./within.ts";

const ARTIFACTS = new URL("../../contracts/stellar/", import.meta.url);

export interface Bundle {
  app: string;
  commits: Commit[];
  actions: ActionCall[];
}

/** What a commit follows is only known when it is sent. */
export interface Queued extends Omit<Bundle, "commits" | "actions"> {
  commits: (Omit<Commit, "after"> & {
    /** Of a record that went straight back, as too many of its contract waited. It gets nothing that releases get. */
    isExtra?: true;
  })[];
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
  /** Who sent this part on the engine, if that isn't the player: with `pay_out` that is the receiver, whoever pays them. */
  payer?: Uint8Array;
}

/** What players won less what they lost, up to and including the session's `block`. */
export interface Results {
  number: bigint;
  tokens: TokenResults[];
  block: bigint;
  /** The hash of all that the session's contracts stored after it. A council's members come to another one if the session's engine began
   * with a first account of its own. */
  state?: Uint8Array;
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
    await submit(openRpc(net), net.passphrase, [key], Operation.createStellarAssetContract({ asset }), undefined, MOST_RENT);
  }
  return id;
}

/** Has the operator's account say which key the session's random values follow from. Said once, it stays. */
export async function tellRandomKey(net: StellarNetwork, owner: Keypair, port: string, key: Uint8Array, sending: (tx: Transaction) => Promise<void>) {
  const said = await randomKeyAt(net, owner.publicKey(), port);
  if (said) {
    if (!Buffer.from(said.key).equals(key)) throw new Refused(`The account ${owner.publicKey()} names another key for this session's random values on Stellar`);
    return;
  }
  const server = openRpc(net);
  const tx = new TransactionBuilder(await server.getAccount(owner.publicKey()), { fee: BID, networkPassphrase: net.passphrase })
    .addOperation(Operation.manageData({ name: randomKeyName(port), value: Buffer.from(key) }))
    .setTimeout(VALID_SECONDS)
    .build();
  tx.sign(owner);
  await sending(tx);
  await land(server, tx);
}

/** Stellar looked at the transaction and will not take it as it is. `why` is the number of the error that a contract refused with, if
 * one did. From 9 on, those of a cash-out are the token's. */
export class Refused extends Error {
  why: number;
  /** What it cost all the same, in stroops, as one that fails on Stellar is paid for too. */
  fee = 0n;
  constructor(message: string, why = errorCode(message) || 0) {
    super(message);
    this.why = why;
  }
}

export { lacksCall };

/** Whether an app took a record back by itself that was gone by `ledger`, or a commit brought it home. Undefined if the hub is too old to say. */
export async function wasTakenBack(hub: Pick<Hub, "taken_back">, operator: number, delegation: bigint, ledger: number) {
  try {
    const { result, simulation } = await hub.taken_back({ operator, delegation });
    if (simulation!.latestLedger < ledger) throw new Error("Stellar's server is behind");
    return result;
  } catch (e) {
    if (!lacksCall(e)) throw e;
  }
}

/** How many ledgers announced signers have to take over, as in stellar/hub/src/lib.rs. */
const SIGNERS_OPEN = 103_680;

/** The ledger from which other signers that were announced on the hub can take the operator's place, if there are any. */
export async function newSigners(hub: Pick<Hub, "signer_change" | "operator">, operator: number) {
  try {
    const { result, simulation } = await hub.signer_change({ operator });
    if (result?.from == null || simulation!.latestLedger >= result.from + SIGNERS_OPEN) return;
    const present = (await hub.operator({ operator })).result.unwrap();
    // Announcing the present ones calls off another change.
    const list = (of: { signers: Uint8Array[]; threshold: number }) => [of.threshold, ...of.signers.map((key) => Buffer.from(key).toString("hex"))].join();
    return list(result) === list(present) ? undefined : result.from;
  } catch (e) {
    // A hub from before keys could be replaced.
    if (!lacksCall(e)) throw e;
  }
}

export const refusedWith = (e: unknown) => (e instanceof Refused ? e.why : 0);
/** What the token says of whoever has too little or is frozen, which can be the hub, or takes no more. */
export const BALANCE = 10;
export const DEAUTHORIZED = 11;
/** The hub does not know yet that the player won this. */
export const WRONG_NUMBER = 32;
export const NOT_COUNTED = 33;
/** All results of a token together would be above zero. */
export const UNBALANCED = 35;
export const NO_TRUSTLINE = 13;
/** The hub's: the app's own contract does not allow a commit. */
export const AGAINST_RULES = 40;
/** A new account takes 1 XLM to open. */
export const TOO_LITTLE = 14;
/** Our own number: one of the first two, and it isn't the hub. */
export const FULL_OR_FROZEN = 100;
/** One of the first two, and nobody could be asked whose matter it is. */
export const UNSURE = 101;
/** The hub's own: its owner paused payouts, or a day's limit is reached. */
export const PAUSED = 20;
export const OVER_LIMIT = 22;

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
export const VALID_SECONDS = 60;
/** How long the token may take to say what the hub has of it: the other cash-outs wait meanwhile. */
const ASK_MS = 5000;
/** In stroops: 1 XLM. We pay for whatever the apps' code does, storage rent included. */
const MAX_FEE = 10_000_000n;
/** 20 XLM, for what no app has a say in: a token's contract, and the rent of the hub with its code. Months of that cost about 6. */
const MOST_RENT = 200_000_000n;
/** For results, which cost about 0.02 XLM for each new player. */
const MAX_RESULTS_FEE = 40_000_000n;
/** More than any network takes. An RPC server answers half a megabyte in base64 with
 * errors that look like its own trouble, which would be tried again unchanged. */
const MOST_BYTES = 300_000;

/** Sends one operation and waits for it. The first of `keys` pays, and their signatures stand
 * for nothing beyond what the operation itself says it authorises. */
async function submit(
  server: rpc.Server,
  passphrase: string,
  keys: [Keypair, ...Keypair[]],
  operation: xdr.Operation,
  signal?: AbortSignal,
  maxFee?: bigint,
  sending?: (tx: Transaction) => Promise<void>,
  footprint?: xdr.SorobanTransactionData,
  since = 0,
) {
  const builder = new TransactionBuilder(await server.getAccount(keys[0].publicKey()), {
    fee: BID,
    networkPassphrase: passphrase,
  });
  if (footprint) builder.setSorobanData(footprint);
  const tx = builder.addOperation(operation).setTimeout(VALID_SECONDS).build();
  if (tx.toEnvelope().toXdr().length > MOST_BYTES) throw new Refused("It is too large");
  // "enforce" fails on a missing authorisation; the default would add it for us to sign.
  const simulated = await asked(server.simulateTransaction(tx, undefined, footprint ? undefined : "enforce"));
  if (simulated.latestLedger < since) throw new Error("Stellar's server is behind");
  if (rpc.Api.isSimulationError(simulated)) throw new Refused(simulated.error);
  if (maxFee !== undefined && BigInt(simulated.minResourceFee) > maxFee) {
    throw new Refused(`It would cost ${simulated.minResourceFee} stroops, over the limit`);
  }
  const ready = rpc.assembleTransaction(tx, simulated).build();
  ready.sign(...keys);
  signal?.throwIfAborted();
  await sending?.(ready);
  signal?.throwIfAborted();
  return land(server, ready, { signal });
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
      if (found?.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw Object.assign(new Refused(`Transaction ${hash} failed`), { fee: BigInt(found.resultXdr.feeCharged) });
      }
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
  await submit(server, net.passphrase, [key], Operation.extendFootprintTtl({ extendTo: most }), undefined, MOST_RENT, sending, footprint);
}

/** Whether Stellar has a contract. Throws if the server doesn't say, while `getAccount` calls that "not found" too. */
export async function isThere(server: Pick<rpc.Server, "getLedgerEntries">, contractId: string) {
  const { entries, latestLedger } = await server.getLedgerEntries(new Contract(contractId).getFootprint());
  if (!latestLedger) throw new Error("Stellar's server gave an answer without a ledger");
  return entries.length > 0;
}

/** A call that landed, and what it cost in stroops. */
export interface Landed {
  hash: string;
  fee: bigint;
  ledger: number;
}

export interface HubCalls {
  hub: Pick<Hub, "record" | "held" | "taken_back" | "sender" | "paid" | "parseEvent" | "spec" | "options" | "paused" | "limit">;
  operator: number;
  /** How many commits can be on their way at once. */
  atOnce(): number;
  /** Both throw `Refused`, or something else when it may work later or has worked unseen. A server of Stellar's that has not
   * come to ledger `since` is not believed. */
  commit(bundle: Bundle, signal?: AbortSignal, since?: number): Promise<Landed>;
  /** `paid` is what it brought, which the operator's limit can make less than what is due. */
  cashOut(out: CashOut, signal?: AbortSignal): Promise<Landed & { paid: bigint }>;
  /** Not on a hub from before players could leave by themselves. */
  results?: ResultCalls;
}

export interface ResultCalls {
  /** With the ledger that it is from. */
  standing(): Promise<Standing & { ledger: number }>;
  /** Throws as `commit` does. */
  post(results: Results, signal?: AbortSignal): Promise<Landed>;
  /** What the hub has of each of these, in their order, if anything, as of `ledger` or later. Of those that `isThere` it must have something:
   * Stellar's server leaves out what nobody touched for a month, and a call still finds it. */
  accounts(of: { token: string; player: Uint8Array; isThere?: boolean }[], ledger: number): Promise<(Account | undefined)[]>;
}

/** Whether players can leave this hub without the operator. */
export const letsLeave = async (server: Pick<rpc.Server, "getContractWasmByContractId">, contractId: string) =>
  Buffer.from(await server.getContractWasmByContractId(contractId)).includes("post_results");

export function hubCalls(o: {
  stellar: rpc.Server;
  hub: Hub;
  operator: number;
  owner: Keypair;
  payer: Keypair;
  signer: Keypair;
  /** Accounts that send the commits, as Stellar takes one transaction of each a ledger. Without any the owner's does, and others can
   * be given at any time. */
  channels?: () => Keypair[];
  council?: Council;
  line?: Line;
  /** What `letsLeave` says of the hub. */
  hasResults?: boolean;
  /** The session's engine began as each member's does, so they come to the same states. */
  isAlike?: boolean;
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
  // Stellar takes one transaction of an account at a time. In their order, so that a sign of life gets its turn among many cash-outs.
  let paying: Promise<unknown> = Promise.resolve();
  const send = (from: Keypair, invocation: xdr.InvokeContractArgs, asOwner: boolean, { signal, since, maxFee = MAX_FEE }: { signal?: AbortSignal; since?: number; maxFee?: bigint }) => {
    const isForOwner = asOwner && from !== o.owner;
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
      source: isForOwner ? o.owner.publicKey() : undefined,
      func: xdr.HostFunction.hostFunctionTypeInvokeContract(invocation),
      auth: asOwner ? [entry] : [],
    });
    const go = () => submit(o.stellar, networkPassphrase, isForOwner ? [from, o.owner] : [from], operation, signal, maxFee, o.sending, undefined, since);
    if (from !== o.payer) return go();
    const mine = paying.then(go);
    paying = mine.catch(() => {});
    return mine;
  };
  const landed = ({ txHash, resultXdr, ledger }: rpc.Api.GetSuccessfulTransactionResponse) => ({ hash: txHash, fee: BigInt(resultXdr.feeCharged), ledger });
  const sign = async (what: Claim, message: Uint8Array, signal?: AbortSignal) => [
    { signer: 0, signature: o.signer.sign(message) },
    ...(o.council ? await askCouncil(o.council, o.signer, what, message, signal, o.line) : []),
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
  const results: ResultCalls = {
    standing: async () => {
      const { result, simulation } = await hub.standing({ operator }, { publicKey: undefined });
      return { ...result, ledger: simulation!.latestLedger };
    },
    post: async (given, signal) => {
      const all = (results: Results) => sign({ results }, resultsMessage(hub, operator, results), signal);
      let results = o.council && !o.isAlike ? { ...given, state: undefined } : given;
      const signatures = await all(results).catch((e) => {
        // Players' money waits for this, and the hash is only for those who check later. But one whose engine came to another state is heard.
        if (!results.state || !String(e).includes(UNLIKE) || String(e).includes(OTHER_STATE)) throw e;
        return all(results = { ...given, state: undefined });
      });
      const { number, block, state, tokens } = results;
      return landed(await send(o.payer, call("post_results", { operator, number, block, state, tokens, signatures }), false, { signal, maxFee: MAX_RESULTS_FEE }));
    },
    accounts: async (of, ledger) => {
      const keys = of.map(({ token, player }) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
        contract: new Address(contractId).toScAddress(),
        key: xdr.ScVal.scvVec([
          xdr.ScVal.scvSymbol("Account"), nativeToScVal(operator, { type: "u32" }), new Address(token).toScVal(), xdr.ScVal.scvBytes(Buffer.from(player)),
        ]),
        durability: xdr.ContractDataDurability.persistent,
      })));
      const { entries, latestLedger } = await o.stellar.getLedgerEntries(...keys);
      if (latestLedger < ledger) throw new Error("Stellar's server is behind");
      const found = new Map(entries.flatMap((e) =>
        e.val.type === "contractData" ? [[Buffer.from(e.key.toXdr()).toString("hex"), scValToNative(e.val.contractData.val) as Account] as const] : []));
      const all: (Account | undefined)[] = [];
      for (const [i, { token, player, isThere }] of of.entries()) {
        const one = found.get(Buffer.from(keys[i]!.toXdr()).toString("hex"));
        all.push(one ?? (isThere ? (await hub.account({ operator, token, player: Buffer.from(player) }, { publicKey: undefined })).result : undefined));
      }
      return all;
    },
  };
  const channels = () => {
    const given = o.channels?.() ?? [];
    return given.length ? given : [o.owner];
  };
  /** The last to be used is at the end, as a server can be behind on its number. */
  const used: Keypair[] = [];
  const busy = new Set<Keypair>();
  /** The first commit since the start goes by itself. Two copies started together then take the same number, and the one that lost sends nothing more. */
  let hasLanded = false;
  return {
    hub,
    operator,
    atOnce: () => (hasLanded ? channels().length : 1),
    ...(o.hasResults && { results }),
    commit: async (bundle, signal, since) => {
      const signatures = await sign({ bundle }, bundleMessage(hub, operator, bundle), signal);
      const from = channels().filter((key) => !busy.has(key)).sort((a, b) => used.indexOf(a) - used.indexOf(b))[0];
      if (!from) throw new Error("Every account that sends commits is at work");
      busy.add(from);
      try {
        const done = await send(from, call("commit", { operator, ...bundle, signatures }), true, { signal, since });
        hasLanded = true;
        return landed(done);
      } catch (e) {
        if (!(e instanceof Refused && e.message.includes("Error(Auth"))) throw e;
        const sender = (await hub.sender({ operator })).result.unwrap();
        // Then it says nothing about the bundle, which would be split and set aside for it.
        throw sender === o.owner.publicKey() ? e : new Error(`The hub takes commits only from ${sender}, so all of them wait`);
      } finally {
        busy.delete(from);
        used.splice(0, used.length, ...used.filter((key) => key !== from), from);
      }
    },
    cashOut: async (out, signal) => {
      const signatures = await sign({ out }, cashOutMessage(hub, operator, out), signal);
      try {
        const done = await send(o.payer, call("cash_out", { operator, ...out, signatures }), false, { signal });
        return { ...landed(done), paid: scValToNative(done.returnValue!) as bigint };
      } catch (e) {
        const code = refusedWith(e);
        if (code !== BALANCE && code !== DEAUTHORIZED) throw e;
        // On the same error, which also says whether it failed on the ledger.
        (e as Refused).why = await canPay(out).then((can) => (can ? FULL_OR_FROZEN : code), () => UNSURE);
        throw e;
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

/** What `FlybyHub::post_results` wants signed. */
export function resultsMessage(hub: Hub, operator: number, { number, block, state, tokens }: Results) {
  return message(hub, "flyby_results_v1", "post_results", { operator, number, block, state, tokens, signatures: [] });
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
