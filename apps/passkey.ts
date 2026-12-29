import { Address, contract, FeeBumpTransaction, hash, Keypair, nativeToScVal, Operation, type rpc, scValToNative, StrKey, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { checkFee, type ContractSigner, friendbot, lateBy, openRpc, readOptions, refill, sendOnce, type StellarNetwork, TOKEN } from "@flyby/sdk";
import type { SmartAccountKit } from "smart-account-kit";
import { Told } from "./money.ts";
import { inTime } from "./trust.ts";
import { WalletError } from "./wallet.ts";
import { isRefused, refuse, site, type Who } from "./who.ts";

/** Both are on the test network: an account's code, and the contract that checks a passkey's signature. */
const ACCOUNT_CODE = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
const VERIFIER = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
/** What an account gets before it is ready to sign: more than any app asks of it. */
const ENOUGH = 1100n * TOKEN;
/** What the account's code keeps after one rule with one signer and no policy. The numbers of what was removed are not given out again,
 * so it also tells of a rule that is gone but may have let somebody approve a payment. */
const UNTOUCHED = "Count,1,NextId,1,NextSignerId,1";
/** About two minutes, so an approval is void once its deposit can no longer land. */
const APPROVED_LEDGERS = 24;
/** Bytes of a passkey's public key. In a signer the credential follows it. */
const KEY = 65;
/** So long nobody asks Stellar again whose account it is, before something is signed and for what goes there later. */
const [FRESH_MS, LATELY_MS] = [60_000, 3_600_000];
/** Stellar is asked several things in turn, which takes a while on a slow line. */
const LONGEST_MS = 20_000;
/** Pauses before the next try to make an account that nobody waits for. */
const AGAIN_MS = [2000, 5000, 15_000, 45_000];

/** The passkey is fine, but Stellar has no account for it. If the same one is used once more, the account can be made. */
export class NoAccount extends Error {}

/** Somebody else may be able to spend from the passkey's account, so no money may go there. The session's own keys can still send it elsewhere. */
export class NotTheirs extends Told {
  constructor(cause: string) {
    super("Somebody else may be able to spend from your passkey's account on Stellar, so nothing is sent to it. If you have money here and this app has \"Your money\", withdraw it there to another address of yours. Or log in another way.", { cause });
  }
}
/** For what goes to an account without asking Stellar about it first. */
export function notRefused(address?: string) {
  if (address && isRefused(address)) throw new NotTheirs("It was refused in this browser before");
}

/** The last check of whatever sends a player's money to an address, so that no page can leave it out: a passkey's account gets nothing before its
 * passkey has signed in this app and Stellar has said within the hour that the account is its alone. */
export function onlyTheirs(address: string) {
  if (!StrKey.isValidContract(address)) return;
  notRefused(address);
  if (!wasSeen(address, LATELY_MS)) throw new Told("This app couldn't check that this account is yours, so nothing was sent. Try again.");
}

async function ask<T>(question: Promise<T>) {
  try {
    return await question;
  } catch (e) {
    const { name, cause } = e as { name?: string; cause?: { name?: string } };
    if ([name, cause?.name].includes("NotAllowedError")) throw new WalletError(String(e));
    throw e;
  }
}

/** Large, so it comes only when somebody may use a passkey. */
export const loadPasskeys = () => import("smart-account-kit");

async function openKit(net: StellarNetwork, name: string) {
  const { IndexedDBStorage, SmartAccountKit } = await loadPasskeys();
  const storage = new IndexedDBStorage();
  const kit = new SmartAccountKit({
    rpcUrl: net.rpcUrl,
    networkPassphrase: net.passphrase,
    accountWasmHash: ACCOUNT_CODE,
    webauthnVerifierAddress: VERIFIER,
    storage,
    // It is not needed: what it knows is asked of Stellar itself.
    indexerUrl: false,
    rpId: site(),
    rpName: name,
  });
  return { kit, storage };
}

const unmade = (address: string) => `passkey-unmade-${address}`;
/** That this app has found the account to be theirs alone. */
const checked = (address: string) => `passkey-checked-${address}`;
/** The credential and the public key that the passkey itself has shown in this app. No money goes to an account without it: any of our apps can
 * write the shared sign-in, so that only says which account to ask about. */
const proven = (address: string) => `passkey-proven-${address}`;
const bytesOf = (base64url: string) => Uint8Array.from(atob(base64url.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const textOf = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
function proofOf(address: string) {
  const [id, key] = (localStorage.getItem(proven(address)) ?? "").split(".");
  return key ? { id, key } : undefined;
}
/** The public key that the passkey named in a sign-in has shown in this app, if it has. */
function provenKey({ address, id }: Pick<Who, "address" | "id">) {
  const proof = proofOf(address);
  return proof?.id === id ? proof?.key : undefined;
}
/** When Stellar last said that the account belongs to its proven key alone. */
function seenAt(address: string) {
  const [at, key] = (localStorage.getItem(checked(address)) ?? "").split(".");
  return key && key === proofOf(address)?.key ? Number(at) : 0;
}
/** Whether that was less than `ms` ago. */
function wasSeen(address: string, ms: number) {
  const age = Date.now() - seenAt(address);
  return age >= 0 && age < ms;
}
/** Only for a proven key. */
function found(address: string, key: string) {
  try {
    localStorage.setItem(checked(address), `${Date.now()}.${key}`);
  } catch (e) {
    console.warn("Nothing is kept here:", e);
  }
}
function refused(address: string) {
  refuse(address);
  localStorage.removeItem(checked(address));
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** An account's address follows from the passkey's credential alone, so it is known before the account is made. */
function addressFor(net: StellarNetwork, kit: SmartAccountKit, credential: string) {
  const from = new xdr.ContractIdPreimageFromAddress({
    address: Address.fromString(kit.deployerPublicKey).toScAddress(),
    salt: hash(bytesOf(credential)),
  });
  return addressOf(net, xdr.ContractIdPreimage.contractIdPreimageFromAddress(from));
}

/** Keeps what a passkey has shown, for the account that is really its own, and gives that one's address. */
function keepProof(net: StellarNetwork, kit: SmartAccountKit, id: string, key: Uint8Array) {
  const address = addressFor(net, kit, id);
  localStorage.setItem(proven(address), `${id}.${textOf(key)}`);
  return address;
}

function addressOf(net: StellarNetwork, contractIdPreimage: xdr.ContractIdPreimage) {
  const preimage = new xdr.HashIdPreimageContractId({ networkId: hash(new TextEncoder().encode(net.passphrase)), contractIdPreimage });
  return StrKey.encodeContract(hash(xdr.HashIdPreimage.envelopeTypeContractId(preimage).toXdr()));
}

/** Whether a transaction does nothing but make this account with the code that ours have. */
function makes(net: StellarNetwork, address: string, envelope: string | xdr.TransactionEnvelope) {
  const sent = TransactionBuilder.fromXdr(envelope, net.passphrase);
  const [operation] = (sent instanceof FeeBumpTransaction ? sent.innerTransaction : sent).operations;
  if (operation?.type !== "invokeHostFunction" || operation.func.type !== "hostFunctionTypeCreateContractV2") return false;
  const { contractIdPreimage, executable } = operation.func.createContractV2;
  return addressOf(net, contractIdPreimage) === address && executable.type === "contractExecutableWasm" && xdr.encodeBytes(executable.wasmHash.toBytes(), "hex") === ACCOUNT_CODE;
}

/** Rule and signer: what the making of an account tells of, and all that one of ours ever does. */
const MADE = 2;

/** The first events of an account, more than `MADE` only if there are more. The ledger of its last change mostly has them. Others can move
 * that on without a change, and Stellar does when it brings an old account back, so then all that Stellar remembers is looked through. */
async function historyOf(server: rpc.Server, address: string, changed: number, oldest: number) {
  const asked = { filters: [{ contractIds: [address] }], limit: MADE + 1 };
  const { events: last } = await server.getEvents({ ...asked, startLedger: changed, endLedger: changed + 1 });
  if (last.length) return last;
  const events: typeof last = [];
  let from: { startLedger: number } | { cursor: string } = { startLedger: oldest };
  for (;;) {
    const page = await server.getEvents({ ...asked, ...from });
    events.push(...page.events);
    // A cursor begins with the ledger that was looked at last.
    if (events.length > MADE || Number(BigInt(page.cursor.split("-")[0]!) >> 32n) >= changed) return events;
    if ("cursor" in from && from.cursor === page.cursor) throw new Error(`Stellar does not tell all about ${address}`);
    from = { cursor: page.cursor };
  }
}

/** Throws if anything but its making ever happened to the account. Another contract could have been there first, let somebody in where our
 * code does not show it, and then taken on our code. Stellar tells of the last seven days or so, and before that nobody knows. */
async function checkOrigin(net: StellarNetwork, address: string, changed: number) {
  const server = openRpc(net);
  // It forgets a ledger every few seconds, also while this asks.
  const oldest = (await server.getHealth()).oldestLedger + 20;
  if (changed <= oldest) return;
  const events = await historyOf(server, address, changed, oldest);
  if (!events.length) return;
  const { txHash } = events[0]!;
  if (events.length !== MADE || events[1]!.txHash !== txHash) throw new NotTheirs("More happened to it than its making");
  const made = await server.getTransaction(txHash);
  if (made.status !== "SUCCESS") {
    if (events[0]!.ledger <= made.oldestLedger) return;
    throw new Error(`Stellar does not have the transaction that made ${address}`);
  }
  if (!makes(net, address, made.envelopeXdr)) throw new NotTheirs("It was not made as ours are");
}

interface Rule { context_type: unknown[]; policies: string[]; signer_ids: number[]; signers: [string, string, Uint8Array][]; valid_until: number | null }

/** The public key of the passkey that alone may sign for its account, as Stellar has it. Nothing if there is no account. Anyone can make
 * the account of a passkey they have seen, with rules of their own, so whatever differs from what `ready` makes is refused. */
async function signerOn(net: StellarNetwork, address: string, credential: string) {
  let code: string | undefined;
  let state = "";
  let changed = 0;
  try {
    const { val, lastModifiedLedgerSeq } = await openRpc(net).getContractData(address, xdr.ScVal.scvLedgerKeyContractInstance());
    if (!lastModifiedLedgerSeq) throw new Error(`Stellar does not say when ${address} was changed`);
    changed = lastModifiedLedgerSeq;
    const held = val.type === "contractData" ? val.contractData.val : undefined;
    const instance = held?.type === "scvContractInstance" ? held.instance : undefined;
    if (instance?.executable.type === "contractExecutableWasm") code = xdr.encodeBytes(instance.executable.wasmHash.toBytes(), "hex");
    state = String((instance?.storage ?? []).map(({ key, val }) => [scValToNative(key), scValToNative(val)]));
  } catch (e) {
    if ((e as { code?: number }).code === 404) return;
    throw e;
  }
  if (code !== ACCOUNT_CODE) throw new NotTheirs("It runs other code");
  if (state !== UNTOUCHED) throw new NotTheirs(`Its rules were changed: ${state}`);
  await checkOrigin(net, address, changed);
  const { result: { context_type, policies, signer_ids, signers, valid_until } } = await contract.AssembledTransaction.build<Rule>({
    ...readOptions(net), contractId: address, method: "get_context_rule", args: [nativeToScVal(0, { type: "u32" })], parseResultXdr: scValToNative,
  });
  const [kind, verifier, signer] = signers[0] ?? [];
  // The first signer that the account ever had, as this is read a moment after the state.
  const isAlone = signers.length === 1 && String(signer_ids) === "0" && kind === "External" && verifier === VERIFIER;
  if (!isAlone || String(context_type) !== "Default" || policies.length || valid_until !== null) throw new NotTheirs("Its rule is not that of one passkey alone");
  const bytes = Uint8Array.from(signer!);
  if (!same(bytes.slice(KEY), bytesOf(credential))) throw new NotTheirs("It belongs to another passkey");
  return bytes.slice(0, KEY);
}

/** The public keys that may have signed a passkey's answer. There are two or so, and only the passkey's own is among those of
 * every answer it gives. */
async function signersOf(answer: { authenticatorData: string; clientDataJSON: string; signature: string }) {
  const { p256 } = await import("@noble/curves/nist.js");
  const digest = async (bytes: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const signed = await digest(Uint8Array.from([...bytesOf(answer.authenticatorData), ...(await digest(bytesOf(answer.clientDataJSON)))]));
  const signature = p256.Signature.fromBytes(bytesOf(answer.signature), "der");
  return [0, 1, 2, 3].flatMap((which) => {
    try {
      return [signature.addRecoveryBit(which).recoverPublicKey(signed).toBytes(false)];
    } catch {
      return [];
    }
  });
}

/** Has the device make a passkey, and gives the account it stands for. That is made on Stellar by `ready`.
 * Once `until` is over, nobody is asked, and what they still confirm is forgotten. */
export async function createPasskey(net: StellarNetwork, name: string, until?: AbortSignal): Promise<Who> {
  const { kit, storage } = await openKit(net, name);
  until?.throwIfAborted();
  return new Promise((done, fail) => {
    let forgotten: string | undefined;
    // Told as soon as the browser has kept it. The kit goes on to write the account's first transaction, which `ready` does itself.
    kit.events.on("credentialCreated", ({ credential: { credentialId, publicKey } }) => {
      if (until?.aborted) {
        forgotten = credentialId;
        return fail(until.reason);
      }
      const address = keepProof(net, kit, credentialId, publicKey);
      localStorage.setItem(unmade(address), "yes");
      done({ address, how: "passkey", id: credentialId, key: textOf(publicKey) });
    });
    const options = { nickname: site(), authenticatorSelection: { residentKey: "required" as const } };
    ask(kit.createWallet(name, `${name} test account`, options)).catch(fail)
      // By then the kit writes nothing more about it.
      .then(async () => { if (forgotten) await storage.delete(forgotten); }).catch(console.warn);
  });
}

/** By credential, the keys that may have signed the last answer of a passkey without an account. */
const seen = new Map<string, Uint8Array[]>();

/** Lets the device offer the passkeys it has for this site, and gives the account of the one that was picked. One that is not theirs alone is
 * given too, and noted as refused: with the keys of this browser they can still take out what they have on the session. */
export async function findPasskey(net: StellarNetwork, name: string, until?: AbortSignal): Promise<Who> {
  const { kit, storage } = await openKit(net, name);
  until?.throwIfAborted();
  const { credentialId: id, rawResponse } = await ask(kit.authenticatePasskey());
  const address = addressFor(net, kit, id);
  const known = (key: Uint8Array): Who => ({ address, how: "passkey", id, key: textOf(key) });
  const notTheirs = (why: NotTheirs) => {
    refused(address);
    // Without the note, this passkey would seem to have no account yet.
    if (!isRefused(address)) throw why;
  };
  const before = seenAt(address) ? provenKey({ address, id }) : undefined;
  let isSaid = true;
  const asked = signerOn(net, address, id).catch((e) => {
    if (!(e instanceof NotTheirs)) throw e;
    notTheirs(e);
  });
  // Without an answer it is as it was, and looked at behind it. Their money may be here, and this is the way to it.
  const theirs = before ? inTime(asked).catch((e) => {
    if (e instanceof NotTheirs) throw e;
    console.warn("Stellar does not say whose account it is, and it was theirs before:", e);
    isSaid = false;
    return bytesOf(before);
  }) : asked;
  const [key, saved, signers] = await Promise.all([theirs, storage.get(id), signersOf(rawResponse.response)]);
  const isIts = (key: Uint8Array) => signers.some((one) => same(one, key));
  if (key && isIts(key)) {
    keepProof(net, kit, id, key);
    if (isSaid) found(address, textOf(key));
    return known(key);
  }
  if (key) notTheirs(new NotTheirs("It belongs to another passkey"));
  // Never with a key that isn't theirs.
  if (isRefused(address)) return known(saved?.publicKey ?? signers[0]!);
  const keys = saved && isIts(saved.publicKey) ? [saved.publicKey] : (seen.get(id) ?? []).filter(isIts);
  if (keys.length !== 1) {
    seen.set(id, signers);
    throw new NoAccount(address);
  }
  until?.throwIfAborted();
  localStorage.setItem(unmade(address), "yes");
  keepProof(net, kit, id, keys[0]!);
  return known(keys[0]!);
}

/** Has the passkey sign once in this app, and rejects if the account isn't its own. `asks` is called just before. */
async function prove(net: StellarNetwork, name: string, who: Who, asks = () => {}) {
  if (provenKey(who)) return;
  asks();
  const { kit } = await openKit(net, name);
  const { credentialId: id, rawResponse } = await ask(kit.authenticatePasskey());
  const key = (await signersOf(rawResponse.response)).find((one) => same(one, bytesOf(who.key!)));
  if (!key || id !== who.id || addressFor(net, kit, id) !== who.address) {
    throw new Told("That isn't the passkey of this account, so nothing was sent. Try again with the right one, or log out and log in with your passkey again.");
  }
  keepProof(net, kit, id, key);
}

const opened = new Map<string, Promise<ContractSigner>>();

/** Whether Stellar has the passkey's account. Rejects with `NotTheirs` if it isn't theirs alone, and with a proven key no app uses it from then
 * on. Without one it is only compared with the shared sign-in, and nothing is noted. */
async function isMade(net: StellarNetwork, who: Who) {
  const { address, id, key } = who, own = provenKey(who);
  try {
    const signer = await signerOn(net, address, id);
    if (!signer) return false;
    if (!same(signer, bytesOf(own ?? key!))) throw new NotTheirs("It belongs to another passkey");
  } catch (e) {
    if (own && e instanceof NotTheirs) refused(address);
    throw e;
  }
  if (own) found(address, own);
  return true;
}

/** A passkey's account, ready to sign. It is made on Stellar if it is not there yet, once however many ask. Whose it is gets looked at
 * each time, as it may have been changed since. Rejects with `NotTheirs` from the first time that Stellar says so, in all apps. */
export async function ready(net: StellarNetwork, name: string, who: Who) {
  const { address } = who;
  notRefused(address);
  const before = opened.get(address);
  if (before && (await before.then(() => true, () => false)) && !wasSeen(address, FRESH_MS) && !(await isMade(net, who)) && opened.get(address) === before) opened.delete(address);
  let one = opened.get(address);
  if (!one) {
    one = navigator.locks.request(`passkey-${address}`, () => open(net, name, who));
    opened.set(address, one);
    one.catch(() => opened.delete(address));
  }
  const signer = await one;
  notRefused(address);
  return signer;
}

/** Sees to it that a passkey's account can be paid what its player takes out: its passkey has signed in this app, and Stellar says after that
 * that the account is its alone. XLM for fees is not needed for it. One that isn't there has to be made first, or somebody else could. */
export async function takesPayment(net: StellarNetwork, name: string, who: Who, asks?: () => void) {
  notRefused(who.address);
  await prove(net, name, who, asks);
  const isThere = await inTime(isMade(net, who), LONGEST_MS).catch((e) => {
    if (e instanceof Told) throw e;
    throw new Told("Stellar didn't answer, so nothing was sent. Try again in a moment.", { cause: e });
  });
  if (isThere) return;
  await navigator.locks.request(`passkey-${who.address}`, async () => {
    if (await isMade(net, who)) return;
    await make(net, name, who, payerOn(net));
    if (!(await isMade(net, who))) throw new Error(`Stellar does not show ${who.address} yet`);
  }).catch((e) => {
    if (e instanceof Told) throw e;
    throw new Told("Your passkey's account isn't on Stellar right now, and we couldn't make it. Nothing was sent. Try again in a moment.", { cause: e });
  });
}

/** For what goes to an account later on: like `takesPayment`, but Stellar isn't asked if it was lately. */
export async function seenLately(net: StellarNetwork, name: string, who: Who, asks?: () => void) {
  notRefused(who.address);
  if (!wasSeen(who.address, LATELY_MS)) await takesPayment(net, name, who, asks);
}

/** Makes the account of a passkey that has none yet, while nobody waits for it, and looks at another one if this app hasn't lately. */
export async function readyBehind(net: StellarNetwork, name: string, who: Who) {
  for (const wait of [0, ...AGAIN_MS]) {
    // Without a proof the passkey would be asked for here, where nobody pressed anything.
    const isUnmade = !!localStorage.getItem(unmade(who.address)) && !!provenKey(who);
    if (isRefused(who.address) || (!isUnmade && wasSeen(who.address, LATELY_MS))) return;
    await new Promise((done) => setTimeout(done, wait));
    try {
      await (isUnmade ? ready(net, name, who) : isMade(net, who));
      return;
    } catch (e) {
      console.warn("The passkey's account is not ready yet:", e);
    }
  }
}

/** Sends what a passkey approved, and pays the fee. It holds test money for fees and nothing else. */
function feePayer() {
  const saved = localStorage.getItem("passkey-payer");
  if (saved) return Keypair.fromSecret(saved);
  const fresh = Keypair.random();
  localStorage.setItem("passkey-payer", fresh.secret());
  return fresh;
}

/** Resolves once the account that pays the fees is on Stellar. */
function payerOn(net: StellarNetwork) {
  const address = feePayer().publicKey();
  const paid = openRpc(net).getAccount(address).then(() => {}, () => friendbot(net, address));
  // Awaited last if it fails, and the other failure is told by then.
  paid.catch(() => {});
  return paid;
}

/** Makes the account of a passkey on Stellar, which has none at its address. Only for a proven key. */
async function make(net: StellarNetwork, name: string, who: Who, paid: Promise<void>) {
  const { address, id } = who, key = provenKey(who);
  if (!key) throw new Error(`No passkey has shown here that ${address} is its own`);
  const server = openRpc(net);
  const payer = feePayer();
  const { kit, storage } = await openKit(net, name);
  const saved = await storage.get(id);
  // Another app of ours, or another device, may have made the passkey.
  if (!saved || !same(saved.publicKey, bytesOf(key))) {
    await storage.save({ credentialId: id, publicKey: bytesOf(key), contractId: address, nickname: site(), createdAt: Date.now(), isPrimary: true, deploymentStatus: "pending" });
  }
  const { relayerPayload } = await kit.credentials.deploy(id);
  await paid;
  const place = `passkey-account-${address}`;
  await sendOnce(net, () => deployment(relayerPayload!), {
    get: () => localStorage.getItem(place),
    set: (tx) => (tx ? localStorage.setItem(place, tx) : localStorage.removeItem(place)),
  });
  localStorage.removeItem(place);
  localStorage.removeItem(unmade(address));
  async function deployment({ func, auth }: { func: string; auth: string[] }): Promise<Transaction> {
    const operation = Operation.invokeHostFunction({
      func: xdr.HostFunction.fromXdr(func, "base64"),
      auth: auth.map((entry) => xdr.SorobanAuthorizationEntry.fromXdr(entry, "base64")),
    });
    const plain = new TransactionBuilder(await server.getAccount(payer.publicKey()), { fee: "1000000", networkPassphrase: net.passphrase });
    const tx = await server.prepareTransaction(plain.addOperation(operation).setTimeout(60 + (await lateBy(server))).build());
    checkFee(tx);
    tx.sign(payer);
    return tx;
  }
}

async function open(net: StellarNetwork, name: string, who: Who): Promise<ContractSigner> {
  const { address, id } = who;
  const paid = payerOn(net);
  if (!(await isMade(net, who))) {
    await prove(net, name, who);
    await make(net, name, who, paid);
  }
  await Promise.all([refill(net, address, ENOUGH), paid]);
  localStorage.removeItem(unmade(address));
  return {
    address,
    payer: feePayer(),
    approve: async (tx) => {
      // It may have been refused since this was handed out.
      notRefused(address);
      const { kit } = await openKit(net, name);
      // `connectWallet` would first look the account up at an outside service. Whose it is was checked above, and Stellar
      // refuses a signature of anyone else.
      kit["setConnectedState"](address, id);
      // Or it would last as long as the server's answer to the dry run says.
      const { sequence } = await openRpc(net).getLatestLedger();
      await ask(kit.sign(tx, { expiration: sequence + APPROVED_LEDGERS }));
    },
  };
}
