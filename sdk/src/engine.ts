import {
  blockHeight,
  type ContractAddress,
  createPubkeyAccount,
  createThruputClient,
  createWalletClient,
  defineCluster,
  type Ed25519Signer,
  gasAmount,
  HttpTransport,
  type HttpTransportOptions,
  type Invocation,
  classifyReadError,
  isThruputError,
  prepareContractDeployment,
  toBase58,
  type RpcFailureCause,
  type RpcParams,
  type TransportRequestOptions,
  UnsupportedRpcValue,
  type WaitForTransactionReceiptOptions,
} from "@thruputchain/client";
import { ERC20 } from "@thruputchain/client/contracts";
import { NATIVE_TOKEN_ADDRESS } from "@thruputchain/protocol";

const CALL_GAS = 25_000_000n;
const RESEND_MS = 20;
/** A contract's code takes long to send, so it is not sent again as soon. */
const LARGE = 10_000;
const LARGE_RESEND_MS = 2000;
const OVERTAKEN = -32050;
const TRIES = 5;
/** The gateway goes on for five seconds itself, so one that gave up after that is not asked again. */
const OVERTAKEN_MS = 4000;
/** The gateway refused it before the engine saw it, as this address asked for too much. */
const TOO_MANY = 429;
/** The same, as the request was too long to read. */
const TOO_LARGE = 413;
const REST_MS = 100;
/** How long a call waits before its sender's balance is looked at, and then between looks. */
const UNKNOWN_MS = 1000;

/** The first block that a session still has the events of, if `e` says that those asked for are from before it. Go on from there, and say
 * that what came in between was not seen. */
export const oldestKept = (e: unknown) =>
  isThruputError(e, "nativeRpcError") && e.context.data?.kind === "historyUnavailable" ? e.context.data.oldestIndexedBlockHeight : undefined;

/** Whether the gateway only turned a call away because this network asks for too much at once. */
export const isCrowded = (e: unknown) => isThruputError(e, "httpResponseError") && e.context.status === TOO_MANY;

/** Ends sooner once it is called off. */
const rest = (ms: number, signal?: AbortSignal) => new Promise<void>((done) => {
  const end = () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", end);
    done();
  };
  const timer = setTimeout(end, ms);
  signal?.addEventListener("abort", end);
});

/** One native token, which pays for storage on the engine. */
export const TOKEN = 10_000_000n;

export type Client = Awaited<ReturnType<typeof connect>>;
export type Wallet = ReturnType<typeof openWallet>;

/** What the client library asks first, one after the other. */
const OPENING = ["getVersionInfo", "getNetworkInfo", "getServerLimits"];

/** A gateway asked with `?receipt` answers a call with its receipt, if that comes soon. So a call takes
 * one trip there and back instead of seven, which is most of the wait for someone far away. */
class Transport extends HttpTransport {
  readonly #receipts = new Map<string, unknown>();
  #network?: { answer: unknown; at: number };
  /** When an account was last seen without tokens, as every account is in a session that has just come. */
  #empty = -Infinity;
  /** What calls are signed for: the hash of the session that was there first. */
  #own?: string;
  readonly #opening = new Map<string, Promise<unknown>>();

  /** Asks for all of `OPENING` at once, each for whoever wants it first. */
  open() {
    for (const method of OPENING) {
      const answer = this.request(method, {});
      // Whoever wants it hears of a failure.
      answer.catch(() => {});
      this.#opening.set(method, answer);
    }
    return this;
  }

  /** Asks again what the gateway had no room for, after a rest, and a read that new blocks overtook
   * twice, which says "retry the view": a slow machine with quick blocks does so often. */
  async #ask<T>(method: string, params?: RpcParams, options?: TransportRequestOptions): Promise<T> {
    const began = performance.now();
    for (let i = 1; ; i++) {
      try {
        return await super.request<T>(method, params, options);
      } catch (e) {
        const overtaken = isThruputError(e, "rpcError") && e.context.code === OVERTAKEN && !/^(send|faucet)/.test(method) && performance.now() - began < OVERTAKEN_MS;
        const crowded = isCrowded(e);
        if (i === TRIES || options?.signal?.aborted || !(overtaken || crowded)) throw e;
        if (crowded) await rest(REST_MS * 2 ** (i - 1) * (0.5 + Math.random()), options?.signal);
        // Nobody waits for it any more, and it never got through.
        if (options?.signal?.aborted) throw e;
      }
    }
  }

  async #isReplaced() {
    const now = await this.#ask<{ networkHash?: string }>("getNetworkInfo", {}).catch(() => undefined);
    return !!now && !!this.#own && now.networkHash !== this.#own;
  }

  override async request<T = unknown>(method: string, params?: RpcParams, options?: TransportRequestOptions): Promise<T> {
    const opening = this.#opening.get(method);
    if (opening) {
      this.#opening.delete(method);
      return opening as Promise<T>;
    }
    const { transactionHash: hash } = (params ?? {}) as { transactionHash?: string };
    if (method === "getTransactionReceipt" && hash && this.#receipts.has(hash)) {
      const receipt = this.#receipts.get(hash);
      this.#receipts.delete(hash);
      return receipt as T;
    }
    // The client library asks this for each receipt, and a session's answer never changes. Another session at the same address has another.
    if (method === "getNetworkInfo" && this.#network) return this.#network.answer as T;
    const asked = performance.now();
    const answer = await this.#ask<T>(method, params, options).catch(async (e) => {
      // Without a refusal the session before may have run it.
      throw method === "sendTransaction" && isThruputError(e, "rpcError") && isRefused(e.context.data) && (await this.#isReplaced()) ? new NotTaken(REPLACED, { cause: e }) : e;
    });
    if (method === "getNetworkInfo") {
      const { networkHash } = answer as { networkHash?: string };
      this.#own ??= networkHash;
      // Another session may be here for a short time only.
      this.#network = networkHash === this.#own && asked > this.#empty ? { answer, at: performance.now() } : undefined;
    }
    if (method === "getBalance" && !BigInt((answer as { rawBalance?: string }).rawBalance ?? 1)) {
      this.#empty = performance.now();
      this.#network = undefined;
    }
    // A call that takes long may wait for a session that is gone, so the next look asks who is there.
    if (method === "getTransactionReceipt" && !answer && this.#network && performance.now() > this.#network.at + UNKNOWN_MS) this.#network = undefined;
    if (method !== "sendTransaction" || !(answer as { receipt?: unknown }).receipt) return answer;
    const { receipt, ...sent } = answer as { transactionHash: string; receipt: unknown };
    this.#receipts.set(sent.transactionHash, receipt);
    // One that nobody waits for.
    if (this.#receipts.size > 100) this.#receipts.delete(this.#receipts.keys().next().value!);
    return sent as T;
  }
}

export async function connect(rpcUrl: string, options?: HttpTransportOptions) {
  return createThruputClient({ cluster: defineCluster({ name: "flyby", rpcUrl, capabilities: ["airdrop"] }), transport: new Transport(rpcUrl, options).open() });
}

/** A time counted in blocks of 10 ms, in those of a session that may make them this much sooner. */
export const blocksIn = (blocks: bigint, blockMs: number) => (blocks * 10n) / BigInt(Math.min(10, blockMs));

/** How `executeAndWait` waits for a call. `onSigned` gets the call's hash before it is sent. Keep it, and after a `NoAnswer` look the
 * call up: first read `latestIndexedBlockHeight`, which `client.getEvents` gives, then ask for `client.getTransactionReceipt`. No receipt proves
 * nothing unless that height was past the call's `blockExpiryHeight`: the call may still run, and sending it again can do it twice. A session
 * can let old blocks go, and their receipts with them: if `status.oldestBlock` is past the block in which you signed, nothing says any more
 * whether the call ran. A crash
 * can undo a session's newest block, so before you rely on either answer wait for `lasting` and ask again. If `onSigned` throws, nothing is sent. */
export interface CallWait extends WaitForTransactionReceiptOptions {
  onSigned?: (transactionHash: Uint8Array) => void | Promise<void>;
}

export function openWallet(client: Client, signer: Ed25519Signer, blockMs = 10) {
  const account = createPubkeyAccount({ signer, nonce: 0n });
  /** The client library gives a deployment 100 blocks from the newest one, and takes no other number. */
  const getDeployTip: Client["getChainTip"] = async () => {
    const tip = await client.getChainTip();
    return { ...tip, blockHeight: blockHeight(tip.blockHeight + blocksIn(100n, blockMs) - 100n) };
  };
  const plain = createWalletClient({ client, account });
  /** A call that lost to another in its block is tried by the engine a few times and
   * then forgotten, so this puts it in again: one signed call never runs twice. */
  const kept = async <T>(send: (wallet: typeof plain, wait: WaitForTransactionReceiptOptions) => Promise<T>, wait?: CallWait, more?: Partial<Client>): Promise<T> => {
    let signedTransaction: Uint8Array | undefined;
    let next = 0;
    let sending = false;
    let looks = performance.now() + UNKNOWN_MS;
    // Whether any try got past the gateway or still may, and what it said to the one that did not.
    let reached = false;
    let open = 0;
    let turnedAway: unknown;
    let empty: NoAnswer | undefined;
    let cause: RpcFailureCause | undefined;
    let dropped: NoAnswer | NotTaken | undefined;
    const stop = new AbortController();
    const given = wait?.signal;
    const end = () => stop.abort(given!.reason);
    if (given?.aborted) end();
    given?.addEventListener("abort", end, { once: true });
    const sendTransaction: Client["sendTransaction"] = async (...call) => {
      open++;
      try {
        const answer = await client.sendTransaction(...call);
        reached = true;
        return answer;
      } catch (e) {
        const no = notTaken(e);
        if (isCrowded(e)) turnedAway = e;
        // The gateway will not take it at all, and no other try got through.
        else if (no && !reached && open === 1) stop.abort((dropped = no));
        else reached = true;
        throw e;
      } finally {
        open--;
      }
    };
    /** The engine knows nothing of an account that never had tokens, and goes on waiting for it. */
    const look = async () => {
      const { rawBalance } = await client.getBalance({ address: account.address });
      if (rawBalance) return;
      // Another session says the same of every account it never saw.
      const { networkHash } = await client.getNetworkInfo();
      if (toBase58(networkHash) === toBase58(client.network.networkHash)) empty = new NoTokens("This account has no session tokens, which every call needs. Ask flyby.faucet for some first");
    };
    const onSigned = async (call: { signedTransaction: Uint8Array; transactionHash: Uint8Array }) => {
      // Before anything here counts it as sent: if this throws, it is not.
      await wait?.onSigned?.(call.transactionHash);
      signedTransaction = call.signedTransaction;
      if (signedTransaction.length > LARGE) next = Date.now() + LARGE_RESEND_MS;
    };
    try {
      return await send(createWalletClient({ client: { ...client, ...more, sendTransaction }, account, onSigned }), {
        ...wait,
        signal: stop.signal,
        onStatus: (s) => {
          wait?.onStatus?.(s);
          if (!(s instanceof UnsupportedRpcValue)) {
            // The last word on a call often leaves out what an earlier one said.
            if (s.status === "recentFailure") cause = s.cause;
            else if ("recentFailure" in s) cause = s.recentFailure?.cause ?? cause;
            // The client library would go on asking after it. A try still on its way is taken as a new call, so that comes first.
            if (s.status === "dropped" && !open) return stop.abort((dropped = gaveUp(s.error, cause)));
          }
          if (s instanceof UnsupportedRpcValue || (s.status !== "retry" && s.status !== "unknown")) return void (empty = undefined);
          // Still waiting since, so it did not run and take the last token.
          if (empty) return stop.abort(empty);
          if (performance.now() > looks) {
            looks = Infinity;
            look().catch(() => {}).finally(() => (looks = performance.now() + UNKNOWN_MS));
          }
          if (!signedTransaction || sending || Date.now() < next) return;
          next = Date.now() + (signedTransaction.length > LARGE ? LARGE_RESEND_MS : RESEND_MS) * (0.5 + Math.random());
          sending = true;
          // What became of it shows in the next status.
          sendTransaction({ signedTransaction }, { signal: stop.signal }).catch(() => {}).finally(() => (sending = false));
        },
      });
    } catch (e) {
      if (given?.aborted) throw e;
      if (empty && stop.signal.reason === empty) throw empty;
      if (dropped) throw dropped;
      // No try goes out after this, and one on its way now may yet run.
      stop.abort();
      if (open) await new Promise((done) => setTimeout(done, 20));
      if ((turnedAway && !reached && !open) || (!signedTransaction && isCrowded(e))) throw new NotTaken("The gateway turned the call away every time: this address asks for too much at once", { cause: e });
      const why = unheard(e);
      throw signedTransaction || !(why instanceof NoAnswer) ? why : new NotTaken(`Nothing was sent: ${isLost(e) ? "the session did not answer" : messages(e)}`, { cause: e });
    } finally {
      given?.removeEventListener("abort", end);
    }
  };
  /** The client library gives a call 100 blocks if nobody says. */
  const inTime = <R extends { expiryBlocks?: bigint; blockExpiryHeight?: unknown }>(request: R) =>
    request.blockExpiryHeight === undefined ? { ...request, expiryBlocks: blocksIn(request.expiryBlocks ?? 100n, blockMs) } : request;
  return {
    ...plain,
    deployContractAndWait: ((code, options, wait) => kept((w, wait) => w.deployContractAndWait(code, options, wait), wait, { getChainTip: getDeployTip })) as typeof plain.deployContractAndWait,
    execute: ((request) => plain.execute(inTime(request))) as typeof plain.execute,
    executeAndWait: ((request, wait) => kept((w, wait) => w.executeAndWait(inTime(request), wait), wait)) as (request: Parameters<typeof plain.executeAndWait>[0], wait?: CallWait) => ReturnType<typeof plain.executeAndWait>,
    executeCallsAndWait: ((request, wait) => kept((w, wait) => w.executeCallsAndWait(inTime(request), wait), wait)) as typeof plain.executeCallsAndWait,
  };
}

export function gas(limit = CALL_GAS) {
  return gasAmount(limit);
}

/** How long to wait, and how often to look. A session that stood still for some seconds may yet run a call. */
const patience = (timeoutMs = 20_000, pollingIntervalMs = 5): WaitForTransactionReceiptOptions => ({ pollingIntervalMs, timeoutMs });

const TOO_POOR = "This account has too few session tokens for this: most calls need 5 at hand";

/** What to tell of a call that the engine gave up. */
function gaveUp(error: object, cause?: RpcFailureCause) {
  const name = "name" in error ? String(error.name) : "unknown";
  if (name === "insufficientNativeTokens") return new TooFewTokens(TOO_POOR);
  return cause && !(cause instanceof UnsupportedRpcValue) && cause.kind === "contractRejected"
    ? new NotTaken(`The engine cannot run this contract: ${told(cause)}`)
    : new NoAnswer(`No answer to the call: The engine dropped the transaction: ${name}${cause ? `, as ${told(cause)}` : ""}`);
}

/** Why the engine gave a call up, for people to read. */
export function told(cause: RpcFailureCause): string {
  if (cause instanceof UnsupportedRpcValue) return JSON.stringify(cause.raw);
  if (cause.kind !== "dbConflict") return JSON.stringify(cause);
  const { code, address } = cause.conflict;
  return code === "insufficientFunds" ? `${toBase58(address)} has too few session tokens for what the call stores or moves` : `${code} at ${toBase58(address)}`;
}

/** Nobody said what became of a call. It may have run, so look before you send it again. */
export class NoAnswer extends Error {
  override name = "NoAnswer";
}

/** The session did not take a call or a deposit, so nothing happened. The message says why. */
export class NotTaken extends Error {
  override name = "NotTaken";
}

/** The test faucet, ours or Stellar's, has nothing for this network address right now. Nothing was given. */
export class FaucetEmpty extends NotTaken {}

/** The account never had any of the session tokens that pay for calls. */
export class NoTokens extends NoAnswer {}
/** It has too few of them left for the call. */
export class TooFewTokens extends NotTaken {}
/** Whether a call failed only for want of session tokens, which `flyby.faucet` gives. */
export const needsTokens = (e: unknown) => e instanceof NoTokens || e instanceof TooFewTokens;

/** Sends one call and waits for it; throws if the contract refuses it. Given
 * the contract's `method`, the error's message is the refusal's name. It looks every 5 ms, or `pollMs`, and sends again no more often. */
export async function run(
  wallet: Wallet,
  invocation: Invocation,
  method?: { decodeException(data: Uint8Array): unknown },
  timeoutMs?: number,
  pollMs?: number,
) {
  try {
    // In blocks of 10 ms, and no call is given up before its caller does who said for how long.
    const expiryBlocks = BigInt(Math.max(300, Math.ceil((timeoutMs ?? 0) / 10)));
    return await wallet.executeAndWait({ invocation, gasLimit: gas(2n * CALL_GAS), expiryBlocks }, patience(timeoutMs, pollMs));
  } catch (e) {
    const name = method && reason(e, method);
    if (name) throw new Error(name, { cause: e });
    throw unheard(e);
  }
}

const REPLACED = "Another session runs here now, and it takes no call that was signed for the one before. Open it anew";
const cameFrom = (e: unknown, is: (e: Error) => boolean): Error | undefined => (e instanceof Error ? (is(e) ? e : cameFrom(e.cause, is)) : undefined);

/** Whether this says of a call that was sent that it was not taken. */
const isRefused = (data: unknown) => ["transactionRejected", "transactionInvalid", "invalidParams"].includes((data as { kind?: string } | undefined)?.kind ?? "");

/** What the gateway or the engine said if it will not take a call as it is. */
function notTaken(e: unknown) {
  const own = cameFrom(e, (e) => e instanceof NotTaken);
  if (own) return own as NotTaken;
  if (isThruputError(e, "httpResponseError") && e.context.status === TOO_LARGE) return new NotTaken("It is too large for the gateway", { cause: e });
  const no = isThruputError(e, "nativeRpcError") ? e : isThruputError(e) ? e.cause : undefined;
  if (!isThruputError(no, "nativeRpcError")) return;
  const { data, rpcMessage } = no.context;
  if (data?.kind === "transactionRejected") {
    const name = data.error && "name" in data.error ? data.error.name : undefined;
    return name === "insufficientNativeTokens" ? new TooFewTokens(TOO_POOR, { cause: e }) : new NotTaken(rpcMessage, { cause: e });
  }
  return isRefused(data) ? new NotTaken(rpcMessage, { cause: e }) : undefined;
}

/** What a failed call throws: a contract's refusal as it is, else whether it may have run. */
function unheard(e: unknown) {
  if (e instanceof NotTaken || e instanceof NoAnswer || refusal(e)) return e;
  const isReplaced = cameFrom(e, (e) => isThruputError(e, "rpcIncompatible") && e.context.kind === "network");
  return notTaken(e) ?? new NoAnswer(`No answer to the call: ${isReplaced ? REPLACED : messages(e)}`, { cause: e });
}

/** Whether a request got no answer that says anything: the line, what stands before a gateway, or an engine that is busy. */
function isLost(e: unknown): boolean {
  if (classifyReadError(e) === "transient" || isThruputError(e, "rpcResponseInvalid")) return true;
  return e instanceof Error && isLost(e.cause);
}

/** An error's message with those of what caused it, as a page or a log shows no more than that. */
function messages(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  return e.cause === undefined ? e.message : `${e.message}: ${messages(e.cause)}`;
}

/** Whether a contract said no, rather than the call not getting through. */
export function refusal(e: unknown): boolean {
  if (isThruputError(e)) return e.transaction?.outcome === "failed";
  return e instanceof Error && e.cause !== undefined && refusal(e.cause);
}

function reason(e: unknown, method: { decodeException(data: Uint8Array): unknown }) {
  if (!isThruputError(e, "transactionFailed")) return;
  const execution = e.transaction?.receipt?.execution;
  if (!execution || execution instanceof UnsupportedRpcValue || execution.result !== "abort") return;
  return (method.decodeException(execution.abortData) as { variant?: string }).variant;
}

/** Deploys a built contract with `fund` native tokens for its storage. */
export async function deploy(
  wallet: Wallet,
  code: Uint8Array,
  fund: bigint,
  initializer?: (address: ContractAddress) => Invocation,
) {
  const deployment = prepareContractDeployment({
    deployer: wallet.account.address,
    contract: code,
  });
  const { address } = await wallet.deployContractAndWait(
    deployment,
    {
      gasLimit: gas(4n * CALL_GAS),
      amount: fund,
      initializer: initializer?.(deployment.address),
    },
    patience(),
  );
  return address;
}

/** Gives an account native tokens so it can hold storage. */
export function fund(wallet: Wallet, receiver: ContractAddress, amount: bigint) {
  return run(
    wallet,
    ERC20.v0_1.transfer.invocation(NATIVE_TOKEN_ADDRESS, gas(), { receiver, amount }),
  );
}

/** Waits until no crash of the engine can undo what is done by now: only its newest
 * block can be lost, and what it calls the newest may be one behind. */
export async function lasting({ client }: { client: Client }) {
  const height = async () => (await client.getChainTip()).blockHeight;
  const safe = (await height()) + 2n;
  for (let i = 0; (await height()) < safe; i++) {
    if (i > 600) throw new Error("The engine makes no new blocks");
    await new Promise((done) => setTimeout(done, 100));
  }
}
