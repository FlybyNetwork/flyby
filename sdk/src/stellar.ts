import { Address, Asset, Contract, contract, hash, Keypair, Memo, nativeToScVal, Operation, rpc, scValToNative, StrKey, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import type { FixedBytes } from "@thruputchain/client/contract";
import { FaucetEmpty, NoAnswer, NotTaken, TOKEN } from "./engine.ts";
import type { flyby_engine } from "./bindings/flyby_port.ts";
import type { Ledger } from "./random.ts";
import { Client as Hub, Error as HUB_ERRORS } from "./bindings/stellar/hub/index.js";

export interface StellarNetwork {
  rpcUrl: string;
  passphrase: string;
  friendbot: string;
  /** Whose word counts for a ledger. If not given, that of whoever signed the latest ones. */
  validators?: string[];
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
    /** The three of the Stellar Development Foundation, https://www.stellar.org/.well-known/stellar.toml */
    validators: [
      "GDKXE2OZMJIPOSLNA6N6F2BVCI3O777I2OOC4BV7VOYUEHYX7RTRYA7Y",
      "GCUCJTIYXSOXKBSNFGNFWW5MUQ54HKRPGJUTQFJ5RQXZXNOLNXYDHRAP",
      "GC2V2EFSXN6SQTWVYA5EPJPBWWIMSD2XQNKUOHGEKB535AQE2I6IXV2Z",
    ],
  },
} satisfies Record<string, StellarNetwork>;

/** Signs for a Stellar account whose key the app never sees, such as a browser wallet. */
export interface StellarSigner {
  address: string;
  signTransaction: contract.SignTransaction;
}

/** A contract account, such as one behind a passkey. It can approve a call but not
 * send one, so `payer` sends it and pays the fee. */
export interface ContractSigner {
  address: string;
  payer: Keypair;
  approve: (tx: contract.AssembledTransaction<any>) => Promise<unknown>;
}

export const addressOf = (key: Keypair | StellarSigner | ContractSigner) => ("address" in key ? key.address : key.publicKey());

/** Options for a generated contract client that only reads. */
export function readOptions(net: StellarNetwork) {
  return {
    rpcUrl: net.rpcUrl,
    server: openRpc(net),
    allowHttp: net.rpcUrl.startsWith("http://"),
    networkPassphrase: net.passphrase,
  };
}

/** 20 XLM. Most calls cost a small part of one, but some pay for months of storage: 6 for the hub and its code. */
const MOST_FEE = 200_000_000;

/** The most to bid for a place in a ledger, 0.1 XLM. Stellar takes what the cheapest place costs, and the least
 * that the library bids never gets in when it is busy. */
export const BID = "1000000";

/** Throws before a transaction is signed that could cost too much. Stellar's server says what a call costs, and the page's own key signs unseen. */
export function checkFee({ fee }: { fee: string }, most = MOST_FEE) {
  if (!(Number(fee) <= most)) throw new Error(`Stellar's server asks for a fee of over ${most / Number(TOKEN)} XLM, so nothing was signed`);
}

/** Options for any generated contract client, with `key` paying and signing. */
export function clientOptions(net: StellarNetwork, key: Keypair | StellarSigner) {
  const { signTransaction } = "address" in key ? key : contract.basicNodeSigner(key, net.passphrase);
  const address = addressOf(key);
  return {
    ...readOptions(net),
    publicKey: address,
    fee: BID,
    signTransaction: (async (xdr, options) => {
      checkFee(TransactionBuilder.fromXdr(xdr, net.passphrase));
      return signTransaction(xdr, { ...options, address });
    }) as contract.SignTransaction,
  };
}

/** What a server says when it has too many dry runs to do. */
const BUSY = -32004;

/** Asks a busy server again. A dry run sends nothing, so it can be asked for as often as it takes. */
class Patient extends rpc.Server {
  override async simulateTransaction(...asked: Parameters<rpc.Server["simulateTransaction"]>) {
    for (let wait = 500; ; wait *= 2) {
      try {
        return await super.simulateTransaction(...asked);
      } catch (e) {
        if ((e as { code?: unknown })?.code !== BUSY || wait > 4000) throw e;
        await new Promise((done) => setTimeout(done, wait));
      }
    }
  }
}

export function openRpc(net: StellarNetwork): rpc.Server {
  // One silent server must not hold up every app.
  return new Patient(net.rpcUrl, {
    allowHttp: net.rpcUrl.startsWith("http://"),
    timeout: 30_000,
  });
}

/** Throws unless the hub can pay this address: that of an account or a contract. What was typed isn't repeated, as it may be a secret key. */
export function checkPayee(address: string) {
  if (StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address)) return;
  throw new Error(StrKey.isValidMed25519PublicKey(address)
    ? "The hub pays accounts, not the addresses that start with M and stand for a part of one. Use the account's own, which starts with G, unless it's an exchange's: that needs a memo, which the hub cannot give"
    : "This is not the address of an account or a contract on Stellar. Those start with G or C");
}

/** Whether an account asks that payments to it say who they are for, as those of exchanges
 * do (SEP-29). What the hub pays out cannot, so it would be lost to its owner there. */
export async function needsMemo(net: StellarNetwork, account: string) {
  if (!StrKey.isValidEd25519PublicKey(account)) return false;
  const accountId = Keypair.fromPublicKey(account).xdrAccountId();
  const key = xdr.LedgerKey.data(new xdr.LedgerKeyData({ accountId, dataName: "config.memo_required" }));
  return (await openRpc(net).getLedgerEntries(key)).entries.length > 0;
}

/** Whether no key can move money out of an account on Stellar any more: all of them together weigh less than a payment needs. */
export async function isLocked(net: StellarNetwork, account: string) {
  if (!StrKey.isValidEd25519PublicKey(account)) return false;
  const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(account).xdrAccountId() }));
  const [found] = (await openRpc(net).getLedgerEntries(key)).entries;
  if (found?.val.type !== "account") return false;
  const { thresholds, signers } = found.val.account, [own = 0, , needed = 0] = thresholds.toBytes();
  return signers.reduce((sum, { weight }) => sum + weight, own) < Math.max(needed, 1);
}

/** Under what name an operator's account has the key of its random values, for the session with this port. */
export const randomKeyName = (port: string) => `flyby_random/${port}`;

/** The key that this account names there, and the ledger that it is there since. */
export async function randomKeyAt(net: StellarNetwork, owner: string, port: string) {
  const accountId = Keypair.fromPublicKey(owner).xdrAccountId();
  const name = xdr.LedgerKey.data(new xdr.LedgerKeyData({ accountId, dataName: randomKeyName(port) }));
  const [found] = (await openRpc(net).getLedgerEntries(name)).entries;
  if (found?.val.type !== "data") return;
  return { key: bytes32(found.val.data.dataValue.value), since: found.lastModifiedLedgerSeq ?? Infinity };
}

/** Whether a contract has no such call, as a hub from before it was added. */
export const lacksCall = (e: unknown) => String(e).includes("MissingValue");

/** The key that a session's operator put on Stellar before it let anyone in. All its random values follow from that one. It is on the
 * account that sends the commits, which stays when the operator goes to another owner. */
export async function randomKeyOf({ network, hub, operator, port }: { network: StellarNetwork; hub: string; operator: number; port: string }) {
  const reader = openHub(network, hub);
  const [owner, sender] = await Promise.all([
    reader.operator({ operator }).then(({ result }) => result.unwrap().owner),
    reader.sender({ operator }).then(({ result }) => result.unwrap()).catch((e) => {
      if (!lacksCall(e)) throw e;
    }),
  ]);
  const [key, other] = (await Promise.all([...new Set([owner, sender ?? owner])].map((account) => randomKeyAt(network, account, port)))).filter((one) => !!one);
  // With another account to send from, both can have it. The owner's counts, and the older of the two if they are the same.
  return key && other && `${key.key}` === `${other.key}` ? { ...key, since: Math.min(key.since, other.since) } : key;
}

/** Puts a secret of a sealed request on Stellar, for a session that doesn't take it: as the memo of the smallest payment to its
 * operator. Any account may send it, so on a test network a new one does. With the same `kept` after a reload it goes on with the
 * payment from before. */
export async function putSecret({ network, hub, operator }: { network: StellarNetwork; hub: string; operator: number }, secret: Uint8Array, kept: Kept) {
  const { owner } = (await openHub(network, hub).operator({ operator })).result.unwrap();
  const server = openRpc(network);
  const sign = async () => {
    const from = Keypair.random();
    await friendbot(network, from.publicKey());
    const tx = new TransactionBuilder(await server.getAccount(from.publicKey()), { fee: BID, networkPassphrase: network.passphrase })
      .addOperation(Operation.payment({ destination: owner, asset: Asset.native(), amount: "0.0000001" }))
      .addMemo(Memo.hash(secret))
      .setTimeout(60 + (await lateBy(server)))
      .build();
    tx.sign(from);
    return tx;
  };
  await sendOnce(network, sign, kept);
}

/** Without a key it can only read. */
export function openHub(net: StellarNetwork, contractId: string, key?: Keypair | StellarSigner) {
  return new Hub({ ...(key ? clientOptions(net, key) : readOptions(net)), contractId });
}

/** What keeps an account from being paid a token: it has no trustline, its issuer has frozen that or not allowed it yet, its trustline has no
 * room, or there is no account and less than the 1 XLM that opens one. */
export type Trouble = "missing" | "frozen" | "full" | "reserve";
/** What Stellar's own token contract says most. */
const TOKEN_ERRORS: Record<number, [why: string, kind?: Trouble]> = {
  // Either side's, so `checkTransfer` asks which.
  10: ["the balance is too low"], 11: ["the account or the hub may not use it"],
  13: ["the account has no trustline for it", "missing"], 14: ["there is no account yet, and it takes 1 XLM or more to open it", "reserve"],
};

/** The number of the error that a contract refused the call with, if one did. */
export const errorCode = (error: string) => Number(/Error\(Contract, #(\d+)\)/.exec(error)?.[1]);

/** Why an account can't be paid a token, by the token's address on Stellar: it has no trustline for it, or its issuer has frozen that or
 * hasn't allowed it yet. Undefined also if Stellar's first answer fails or takes over ten seconds, as that must keep nobody from cashing out.
 * Once it said so, it is asked again after five seconds, and only that all is well undoes it. So a reason takes 5 to 25 seconds. */
export async function trustlineTrouble(net: StellarNetwork, token: string, account: string): Promise<"missing" | "frozen" | undefined> {
  if (!StrKey.isValidEd25519PublicKey(account) || token === Asset.native().contractId(net.passphrase)) return;
  const look = async () => {
    const asked = await contract.AssembledTransaction.build<boolean>({
      ...readOptions(net), contractId: token, method: "authorized", args: [new Address(account).toScVal()], parseResultXdr: scValToNative,
    });
    if (asked.simulation && "error" in asked.simulation) return errorCode(asked.simulation.error) === 13 ? "missing" : undefined;
    return asked.result ? "fine" : "frozen";
  };
  const inTime = () => new Promise<Awaited<ReturnType<typeof look>>>((done) => {
    const timer = setTimeout(done, 10_000, undefined);
    void look().catch(() => undefined).then(done).finally(() => clearTimeout(timer));
  });
  const first = await inTime();
  if (!first || first === "fine") return;
  // This server may not have heard yet of what changed a ledger ago.
  await new Promise((done) => setTimeout(done, 5000));
  const then = (await inTime()) ?? first;
  return then === "fine" ? undefined : then;
}

/** Whether an account has no trustline for a token that it could be paid with. See `trustlineTrouble` for why, and how long it takes. */
export const lacksTrustline = async (net: StellarNetwork, token: string, account: string) => !!(await trustlineTrouble(net, token, account));

/** Throws why Stellar would refuse the call, by the name of the hub's error if it is one. A token's has its `Trouble` in `kind`, if it's surely the account's. */
export function checkHub({ simulation, result, options }: contract.AssembledTransaction<contract.Result<unknown>>) {
  // The library's own message comes from the contract's comments, and these have none.
  const error = simulation && "error" in simulation ? simulation.error : "";
  const code = errorCode(error);
  // The first contract that says so is the one that refused: a token can, too.
  const refused = simulation?.events.map(({ event }) => event).find(({ body }) => scValToNative(body.v0.topics[0]!) === "error");
  const by = refused?.contractId && StrKey.encodeContract(Uint8Array.from(String(refused.contractId).match(/../g)!, (byte) => parseInt(byte, 16)));
  if (by && by !== options.contractId) {
    const [why, kind] = TOKEN_ERRORS[code] ?? [`error ${code}`];
    throw Object.assign(new Error(`The token refused: ${why}`, { cause: error }), { code, kind });
  }
  const known = HUB_ERRORS[code as keyof typeof HUB_ERRORS];
  if (known) throw new Error(`The hub refused: ${known.message}`, { cause: error });
  result.unwrap();
}

/** The same for a call that moves a token to or from the hub. The token has the same errors for both, so it is asked whether the hub can move it.
 * `pays` is how much the hub would pay, and undefined if it is paid. */
export async function checkTransfer(net: StellarNetwork, tx: contract.AssembledTransaction<contract.Result<unknown>>, token: string, pays?: bigint) {
  try {
    checkHub(tx);
  } catch (e) {
    const { code } = e as { code?: number };
    if (code !== 11 && (code !== 10 || pays === undefined)) throw e;
    const ask = async <T>(method: string) => (await contract.AssembledTransaction.build<T>({
      ...readOptions(net), contractId: token, method, args: [new Address(tx.options.contractId).toScVal()], parseResultXdr: scValToNative,
    })).result;
    const both = Promise.all([ask<boolean>("authorized"), pays === undefined ? 0n : ask<bigint>("balance")]).catch(() => []);
    const [isFree, has] = await Promise.race([both, new Promise<[]>((done) => setTimeout(done, 5000, []))]);
    const refused = (why: string, kind?: Trouble) => Object.assign(new Error(`The token refused: ${why}`, { cause: e }), { kind });
    if (isFree === undefined || has === undefined) throw refused("Stellar doesn't say whether that is the account's fault or the hub's");
    if (!isFree) throw refused("the hub may not use it");
    if (has < (pays ?? 0n)) throw refused("the hub has too little of it");
    throw code === 11 ? refused("the account may not use it", "frozen") : refused("the account's trustline has no room for it", "full");
  }
}

/** Has a call signed and returns it. A wallet may be on another account or network,
 * and Stellar would refuse what it signs there again on every retry. */
export async function signCall<T>(tx: contract.AssembledTransaction<T>, address: string) {
  await tx.sign();
  const signed = tx.signed!;
  const key = Keypair.fromPublicKey(address);
  const hash = tx.built!.hash();
  if (!signed.signatures.some(({ signature }) => key.verify(hash, signature))) {
    throw new Error(`The wallet did not sign this transaction for ${address} on this network`);
  }
  return signed;
}

const callOf = ({ contractAddress, functionName, args }: xdr.InvokeContractArgs) =>
  [Address.fromScAddress(contractAddress), functionName, ...args.map((arg) => arg.toXdr("base64"))].join(" ");

/** Throws if signing a call would allow more than the call itself and this one transfer in it. What there
 * is to allow comes from the Stellar server, which someone who takes a gateway's address over can name. */
export function checkAllowed<T>({ built }: contract.AssembledTransaction<T>, token: string, from: string, to: string, amount: bigint) {
  const { func, auth = [] } = built!.operations[0] as Operation.InvokeHostFunction;
  const args = [Address.fromString(from).toScVal(), Address.fromString(to).toScVal(), nativeToScVal(amount, { type: "i128" })];
  const transfer = [token, "transfer", ...args.map((arg) => arg.toXdr("base64"))].join(" ");
  const is = ({ function: asked }: xdr.SorobanAuthorizedInvocation, call: string) =>
    asked.type === "sorobanAuthorizedFunctionTypeContractFn" && callOf(asked.contractFn) === call;
  // One alone, as each of several could pay for a deposit of its own.
  const fits = func.type === "hostFunctionTypeInvokeContract" && auth.length <= 1 && auth.every(({ rootInvocation: root }) =>
    is(root, callOf(func.invokeContract)) && root.subInvocations.length <= 1 && root.subInvocations.every((sub) => is(sub, transfer) && !sub.subInvocations.length));
  if (!fits) throw new Error("The session's Stellar server asks for more than this deposit, so nothing was signed");
}

/** Has the account behind `from` agree to a call, and returns the call signed. */
export async function signFor<T>(tx: contract.AssembledTransaction<T>, from: Keypair | StellarSigner | ContractSigner) {
  if (!("payer" in from)) return signCall(tx, addressOf(from));
  await from.approve(tx);
  // Checking the approval costs more, which only a second look tells. It throws if Stellar would refuse it.
  // Nobody is asked to approve again because that answer was lost.
  for (let tries = 5; ; tries--) {
    try {
      await tx.simulate();
      break;
    } catch (e) {
      if (tries <= 1) throw e;
      await new Promise((done) => setTimeout(done, 1000));
    }
  }
  void tx.simulationData;
  return signCall(tx, from.payer.publicKey());
}

/** Remembers a signed transaction for a caller that may stop before its answer. */
export interface Kept {
  get(): string | null | undefined;
  set(xdr?: string): void;
  /** False if what is kept was never sent, so that Stellar's refusal of it is final. */
  sent?: boolean;
  /** Called before `deposit` has another one signed, as Stellar can't take the one that was kept any more. If it throws, none is. */
  anew?(): void;
}

/** Seconds that the clock here is behind the ledgers', a day at most. A transaction gets its end from this clock, and
 * would be over before it is sent. */
export async function lateBy(server: Pick<rpc.Server, "getLatestLedger">) {
  const { closeTime } = await server.getLatestLedger();
  return Math.min(86_400, Math.max(0, (Number(closeTime) || 0) - Math.floor(Date.now() / 1000)));
}

/** What a ledger's validator signed, as the random contract takes it, and the ledger's number. */
export type SignedLedger = Ledger & { sequence: number };

/** Nothing on a network that signs no milliseconds yet. */
function signedLedger({ ledgerSeq, scpValue }: xdr.LedgerHeader): SignedLedger | undefined {
  const { ext } = scpValue;
  if (ext.type !== "stellarValueSignedMs") return;
  const { closeTimeMs, lcValueSignature: by } = ext.signedMsValue;
  return {
    sequence: ledgerSeq,
    transactions: bytes32(scpValue.txSetHash.value),
    closed: BigInt(scpValue.closeTime),
    closed_ms: BigInt(closeTimeMs),
    validator: bytes32(by.nodeId.ed25519.value),
    signature: by.signature.value as Ledger["signature"],
  };
}

/** A new ledger is looked for this often. */
const LEDGER_LOOK_MS = 250;
/** Ledgers read at once. Stellar's server sends all that was in them, so more take seconds. */
const LEDGERS = 10;
/** About how long there is between two. */
const LEDGER_MS = 5000;

const latestLedger = async (server: Pick<rpc.Server, "getLatestLedger">) => signedLedger((await server.getLatestLedger()).headerXdr);

/** The first ledger that closed after this time, in milliseconds, and that one of these validators signed, or any if none are named. Waits for it if there
 * is none yet, and throws if Stellar's server no longer has the ones around that time. */
export async function ledgerAfter(server: Pick<rpc.Server, "getLatestLedger" | "getLedgers">, ms: number, validators?: readonly Uint8Array[], signal?: AbortSignal) {
  const isAfter = (one: SignedLedger) => Number(one.closed_ms) > ms;
  const counts = (one?: SignedLedger): one is SignedLedger => !!one && isAfter(one) && (!validators || validators.some((key) => key.every((byte, i) => byte === one.validator[i])));
  let first = await latestLedger(server);
  let last = first;
  for (; !counts(first); first = await latestLedger(server)) {
    last = first;
    await new Promise((done) => setTimeout(done, LEDGER_LOOK_MS));
    signal?.throwIfAborted();
  }
  if (last && !isAfter(last) && last.sequence + 1 === first.sequence) return first;
  const read = async (from: number) => {
    const { ledgers } = await server.getLedgers({ startLedger: from, pagination: { limit: LEDGERS } });
    signal?.throwIfAborted();
    const some = ledgers.flatMap(({ headerXdr }) => signedLedger(headerXdr.header) ?? []);
    if (!some.length) throw new Error("Stellar's server has no ledgers of that time that say when they closed");
    return some;
  };
  const back = (one: SignedLedger) => Math.max(1, one.sequence - Math.max(LEDGERS / 2, Math.ceil((Number(one.closed_ms) - ms) / LEDGER_MS) + 2));
  // Only after one from before can the first be told.
  let from = back(first), some = await read(from);
  while (isAfter(some[0]!) && from > 1) some = await read(from = back(some[0]!));
  for (;;) {
    const found = some.find(counts);
    if (found) return found;
    some = await read(some.at(-1)!.sequence + 1);
  }
}

/** The keys of the validators whose word a session on this network takes for a ledger. */
export async function validatorsOf(net: StellarNetwork) {
  if (net.validators) return net.validators.map((key) => bytes32(StrKey.decodeEd25519PublicKey(key)));
  const server = openRpc(net);
  const { sequence } = await server.getLatestLedger();
  const { ledgers } = await server.getLedgers({ startLedger: Math.max(1, sequence - LEDGERS), pagination: { limit: LEDGERS } });
  const signers = ledgers.flatMap(({ headerXdr }) => signedLedger(headerXdr.header)?.validator ?? []);
  return signers.filter((key, i) => signers.findIndex((other) => other.every((byte, n) => byte === key[n])) === i);
}

/** Ledgers close every five seconds or so. */
const STILL_MS = 120_000;

/** Sends a transaction and returns its hash once it is on the ledger. Called
 * again with the same `kept`, it finishes the earlier one, and signs a new one
 * only when that failed or can no longer land. When Stellar cannot say, it throws
 * and forgets it: look at what the transaction was for before trying again. */
export async function sendOnce(
  net: StellarNetwork,
  sign: () => Promise<Transaction>,
  kept: Kept,
  server: Pick<rpc.Server, "getTransaction" | "getAccount" | "sendTransaction"> = openRpc(net),
  /** Asked right before it is sent. One that `NotTaken` speaks against is not sent any more, and another failure has it asked again. */
  mayGo?: () => Promise<void>,
) {
  for (;;) {
    const earlier = kept.get();
    const tx = earlier ? (TransactionBuilder.fromXdr(earlier, net.passphrase) as Transaction) : await sign();
    if (!earlier) kept.set(tx.toXdr());
    const mayHaveLanded = earlier && kept.sent !== false;
    const hash = Array.from(tx.hash(), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const last = Number(tx.timeBounds!.maxTime);
    let sent = false;
    let whyNot: unknown;
    const isWanted = async () => {
      try {
        await mayGo?.();
        whyNot = undefined;
        return true;
      } catch (e) {
        // What may be on its way already is waited for.
        whyNot = e;
        if (!(e instanceof NotTaken) || mayHaveLanded) return false;
        kept.set();
        throw e;
      }
    };
    let [ledger, since] = [0, Date.now()];
    for (;;) {
      const found = await server.getTransaction(hash);
      if (found.latestLedgerCloseTime !== ledger) [ledger, since] = [found.latestLedgerCloseTime, Date.now()];
      if (found.status === "SUCCESS") return hash;
      if (found.status === "FAILED") {
        kept.set();
        throw new Error(`Stellar refused the transaction ${hash}`);
      }
      // Half a minute more, as the next answer may come from a server behind this one.
      if (found.latestLedgerCloseTime > last + 30) break;
      // What is kept stays, as it may land once ledgers close again.
      if (Date.now() - since > STILL_MS) throw new NoAnswer("Stellar has closed no ledger for two minutes. Try again later");
      if (!sent && found.latestLedgerCloseTime <= last && (await isWanted())) {
        kept.sent = true;
        const answer = await server.sendTransaction(tx);
        // One from before may have landed already, and a server that is behind has not seen it.
        if (answer.status === "ERROR" && !mayHaveLanded) {
          kept.set();
          throw new Declined(`Stellar did not take the transaction ${hash}`);
        }
        sent = answer.status !== "TRY_AGAIN_LATER";
      }
      await new Promise((done) => setTimeout(done, 1000));
    }
    // An unused account number proves that it never landed. A used one proves nothing.
    const now = (await server.getAccount(tx.source)).sequenceNumber();
    kept.set();
    if (BigInt(now) >= BigInt(tx.sequence)) throw new Error(`Stellar cannot say whether the transaction ${hash} landed`);
    if (!earlier && whyNot) throw notTaken(whyNot);
    if (!earlier) throw new Error(`The transaction ${hash} did not land in time`);
  }
}

class Declined extends Error {}
const notTaken = (why: unknown) => new NotTaken(why instanceof Error ? why.message : String(why), { cause: why });

/** `sendOnce` for a caller that is there for one answer: while Stellar does not answer it asks on, as a
 * transaction that was sent may have landed, and whoever hears that it failed sends another one. */
export async function sendSurely(net: StellarNetwork, sign: () => Promise<Transaction>, kept: Kept, server?: Parameters<typeof sendOnce>[3], tries = 60, mayGo?: Parameters<typeof sendOnce>[4]) {
  // `kept` may be cleared from outside while this one is still out: that must not have another one signed.
  let ours = kept.get() ?? undefined;
  let isDone = false;
  let signed = false;
  const held: Kept = {
    get: () => ours,
    set: (xdr) => {
      held.sent = false;
      const isOurs = (kept.get() ?? undefined) === ours;
      if (!xdr) {
        isDone = !isOurs;
        ours = xdr;
      }
      // Another deposit may be in its place by now.
      if (xdr || isOurs) kept.set(xdr);
      // Only now, as one that could not be kept must not be sent.
      ours = xdr;
    },
  };
  const signOnce = async () => {
    if (isDone) throw new Error("The transaction did not land, and is not wanted any more");
    // Nobody is asked twice for one answer.
    if (signed) throw against ? notTaken(against) : new Error("The transaction did not land in time");
    signed = true;
    return sign();
  };
  /** What spoke against sending it when that was last asked. */
  let against: unknown;
  const asked = async () => {
    against = undefined;
    await mayGo!().catch((e) => {
      against = e;
      throw e;
    });
  };
  for (;;) {
    try {
      return await sendOnce(net, signOnce, held, server, mayGo && asked);
    } catch (e) {
      if (!ours || e instanceof Declined || e instanceof NoAnswer) throw e;
      if (--tries <= 0) throw new NoAnswer("Stellar does not say what became of the transaction. Look at the account before you send it again", { cause: e });
      await new Promise((done) => setTimeout(done, 1000));
    }
  }
}

/** Puts a built contract's code on Stellar and returns its hash, which a contract is deployed from. It signs nothing
 * that costs more than `mostXlm`, which code of over 100 KB or so may need more of. */
export async function uploadCode(net: StellarNetwork, key: Keypair, wasm: Uint8Array, { mostXlm = MOST_FEE / Number(TOKEN) } = {}) {
  const server = openRpc(net);
  let kept: string | undefined;
  await sendSurely(net, async () => {
    const tx = new TransactionBuilder(await server.getAccount(key.publicKey()), { fee: "1000000", networkPassphrase: net.passphrase })
      .addOperation(Operation.uploadContractWasm({ wasm }))
      .setTimeout(60 + (await lateBy(server)))
      .build();
    const ready = await server.prepareTransaction(tx);
    checkFee(ready, mostXlm * Number(TOKEN));
    ready.sign(key);
    return ready;
  }, { get: () => kept, set: (xdr) => void (kept = xdr) }).catch((e) =>
    // Of two who put the same new code up at once, Stellar refuses one, and the code is there for both.
    server.getContractWasmByHash(hash(wasm)).catch(() => { throw e; }));
  return hash(wasm);
}

/** Whether a kept transaction is this very call. */
export function isCall(net: StellarNetwork, kept: string, { spec, options }: contract.Client, name: string, args: object) {
  const { operations } = TransactionBuilder.fromXdr(kept, net.passphrase) as Transaction;
  const { func } = operations[0] as Operation.InvokeHostFunction;
  if (func.type !== "hostFunctionTypeInvokeContract") return false;
  const { contractAddress, functionName, args: sent } = func.invokeContract;
  const plain = (values: typeof sent) => values.map((v) => v.toXdr("base64")).join(" ");
  return (
    Address.fromScAddress(contractAddress).toString() === options.contractId &&
    functionName.toString() === name &&
    plain(sent) === plain(spec.funcArgsToScVals(name, args))
  );
}

/** Creates and funds a test account, unless it already exists. */
export async function friendbot(net: StellarNetwork, address: string) {
  const ask = () => fetch(`${net.friendbot}?addr=${encodeURIComponent(address)}`, { signal: AbortSignal.timeout(10_000) }).catch((e) => {
    // It may have made the account all the same.
    if (e.name !== "TimeoutError") throw e;
  });
  const server = openRpc(net);
  const isThere = () => (StrKey.isValidContract(address)
    ? server.getLedgerEntries(new Contract(address).getFootprint()).then(({ entries }) => entries.length > 0)
    : server.getAccount(address).then(() => true)).catch(() => false);
  let answer = await ask();
  // It pays from a few accounts in turn. When many ask at once, one gets an account that is still busy: that fails, or hangs while others
  // are answered in seconds.
  for (let tries = 1, wait = 1000; tries < 4 && (!answer || answer.status >= 500); tries++) {
    if (answer) {
      await new Promise((done) => setTimeout(done, wait));
      wait *= 2;
    } else if (await isThere()) return;
    answer = await ask();
  }
  if (answer?.ok || (await isThere())) return;
  if (answer?.status === 429) throw new FaucetEmpty("Friendbot refused: 429");
  throw new Error(answer ? `Friendbot refused: ${answer.status}` : "Friendbot did not answer, though asked four times");
}

/** Tops up a test account that is low from a new one, which signs by itself: a
 * payment signed by the account would clash with whatever else it is sending. Friendbot pays a contract account itself, each time. */
export async function refill(net: StellarNetwork, address: string, below = 1000n * 10_000_000n) {
  const server = openRpc(net);
  if (StrKey.isValidContract(address)) {
    const { balanceEntry } = await server.getSACBalance(address, Asset.native(), net.passphrase);
    if (BigInt(balanceEntry?.amount ?? 0) < below) await friendbot(net, address);
    return;
  }
  if ((await server.getAccountEntry(address)).balance >= below) return;
  const spare = Keypair.random();
  await friendbot(net, spare.publicKey());
  const sign = async () => {
    const tx = new TransactionBuilder(await server.getAccount(spare.publicKey()), {
      fee: "10000",
      networkPassphrase: net.passphrase,
    })
      .addOperation(Operation.accountMerge({ destination: address }))
      .setTimeout(60 + (await lateBy(server)))
      .build();
    tx.sign(spare);
    return tx;
  };
  await sendOnce(net, sign, { get: () => undefined, set: () => {} });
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

/** An address, a hash or a salt as a session contract takes it. Pass 32 bytes: the length is not checked. */
export function bytes32(raw: Uint8Array): FixedBytes<32> {
  return Uint8Array.from(raw) as EngineStellarAddress["value"][0];
}
