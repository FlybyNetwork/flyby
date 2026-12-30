import { Asset, contract, Keypair, Operation, scValToNative, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { addressOf, friendbot, isLocked, lateBy, needsMemo, NotTaken, openRpc, readOptions, refill, sendOnce, type StellarNetwork, type StellarSigner, TOKEN } from "@flyby/sdk";
import type { SignedIn } from "./signin.ts";
import { Told } from "./money.ts";
import { brief } from "./who.ts";
import { FROZEN } from "./why.ts";

const RESERVE = TOKEN / 2n;
/** The XLM that an account can't use: half of one for each thing it holds and two for itself, and what it offers for sale. */
export function tied({ numSubEntries, ext }: Pick<xdr.AccountEntry, "numSubEntries" | "ext">) {
  const more = ext.type === "v1" ? ext.v1 : undefined;
  // What it reserves for others, and others for it.
  const { numSponsoring = 0, numSponsored = 0 } = more?.ext.type === "v2" ? more.ext.v2 : {};
  return RESERVE * BigInt(numSubEntries + numSponsoring - numSponsored + 2) + (more?.liabilities.selling ?? 0n);
}
/** With less room than this under its limit, a trustline is made to take any amount. It is far more than people play for. */
const ROOM = 100_000n * TOKEN;

/** The asset that a token's contract on Stellar stands for. */
async function assetOf(net: StellarNetwork, token: string) {
  if (isXlm(net, token)) return Asset.native();
  const { result } = await contract.AssembledTransaction.build<string>({
    ...readOptions(net), contractId: token, method: "name", args: [], parseResultXdr: scValToNative,
  });
  const [code = "", issuer] = result.split(":");
  const asset = new Asset(code, issuer);
  // Only the session's own Stellar server says what it is called.
  if (asset.contractId(net.passphrase) !== token) throw new Error(`${result} is not the asset of ${token}`);
  return asset;
}

export const isXlm = (net: StellarNetwork, token: string) => token === Asset.native().contractId(net.passphrase);

/** Whether an account on Stellar can be paid this much of a token. A contract's account always can, and any that is there can take XLM. One
 * that isn't is opened by 1 XLM or more. */
export async function isTrusting(net: StellarNetwork, address: string, token: string, amount = 0n) {
  if (address.startsWith("C")) return true;
  if (isXlm(net, token)) return amount >= TOKEN || !!(await entryOf(net, address));
  const room = await roomFor(net, address, token);
  return typeof room === "bigint" && room >= amount;
}

/** What an account on Stellar can send of a token. Without a trustline for it that is nothing. */
export async function heldThere(net: StellarNetwork, address: string, token: string) {
  const asset = await assetOf(net, token);
  if (!address.startsWith("C")) {
    const line = isXlm(net, token) ? await entryOf(net, address) : await lineOf(net, address, asset);
    // What it offers for sale on Stellar's own exchange can't leave.
    return line ? line.balance - (line.ext.type === "v1" ? line.ext.v1.liabilities.selling : 0n) : 0n;
  }
  return BigInt((await openRpc(net).getSACBalance(address, asset, net.passphrase)).balanceEntry?.amount ?? 0);
}

/** An account as Stellar keeps it, if it is there. Not with `getAccount`, which says "not found" also when Stellar did not answer. */
export async function entryOf(net: StellarNetwork, address: string) {
  const key = new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() });
  const [entry] = (await openRpc(net).getLedgerEntries(xdr.LedgerKey.account(key))).entries;
  return entry && (entry.val.value as xdr.AccountEntry);
}

/** How much more of a token an account can take, or undefined without a trustline. One that the issuer has frozen, or not allowed yet, takes nothing. */
export async function roomFor(net: StellarNetwork, address: string, token: string): Promise<bigint | "frozen" | undefined> {
  const line = await lineOf(net, address, await assetOf(net, token));
  if (!line) return undefined;
  if (isFrozen(line)) return "frozen";
  return line.limit - line.balance - (line.ext.type === "v1" ? line.ext.v1.liabilities.buying : 0n);
}

const isFrozen = ({ flags }: xdr.TrustLineEntry) => !(flags & 1);
const frozen = (isWithdrawal: boolean) => new Told(isWithdrawal ? `${FROZEN} Nothing was sent. Withdraw to another address.` : FROZEN);
/** Keeps a deposit from asking for a signature that can't lead to anything. Without Stellar's answer it goes on, as nothing is lost by it. */
export async function checkFrozen(net: StellarNetwork, { how, address }: Pick<SignedIn, "how" | "address">, token: string) {
  if (how === "passkey" || isXlm(net, token)) return;
  if ((await inTime(roomFor(net, address, token)).catch(() => undefined)) === "frozen") throw new Told(`${FROZEN} Nothing was sent.`);
}

/** An account's trustline, if it has one. Not with `getTrustline`, which says "not found" also when Stellar did not answer. */
async function lineOf(net: StellarNetwork, address: string, asset: Asset) {
  const key = new xdr.LedgerKeyTrustLine({ accountId: Keypair.fromPublicKey(address).xdrAccountId(), asset: asset.toTrustLineXdrObject() });
  const [line] = (await openRpc(net).getLedgerEntries(xdr.LedgerKey.trustline(key))).entries;
  return line && (line.val.value as xdr.TrustLineEntry);
}

/** Sees to it that an account on the test network can be paid a token: makes it if it is new, and gives it a trustline with room,
 * which its owner has to approve once. `asks` is called just before. A contract's account needs none of this. Throws if the issuer lets nobody
 * pay that account, also if that only shows once the trustline is there, and if Stellar doesn't show the trustline soon. */
export async function trust(net: StellarNetwork, owner: Keypair | StellarSigner, token: string, asks = () => {}, isWithdrawal = false) {
  const address = addressOf(owner);
  const server = openRpc(net);
  if (!(await entryOf(net, address))) await friendbot(net, address);
  const asset = await assetOf(net, token);
  const line = await lineOf(net, address, asset);
  if (line && isFrozen(line)) throw frozen(isWithdrawal);
  const [made, raised] = ["trustline", "trustline-room"].map((what) => `${what}-${address}-${token}`) as [string, string];
  const buying = line?.ext.type === "v1" ? line.ext.v1.liabilities.buying : 0n;
  if (line && line.limit - line.balance - buying >= ROOM) {
    // Or one that landed after the page was closed would count as done when the owner changes the trustline later.
    for (const place of [made, raised]) localStorage.removeItem(place);
    return;
  }
  // For the new trustline, and fees.
  await refill(net, address, tied(await server.getAccountEntry(address)) + RESERVE + TOKEN);
  const sign = async () => {
    const plain = new TransactionBuilder(await server.getAccount(address), { fee: "1000000", networkPassphrase: net.passphrase })
      .addOperation(Operation.changeTrust({ asset }))
      // A person has to read and approve it.
      .setTimeout(300 + (await lateBy(server)))
      .build();
    if (owner instanceof Keypair) {
      plain.sign(owner);
      return plain;
    }
    asks();
    const { signedTxXdr } = await owner.signTransaction(plain.toXdr(), { address, networkPassphrase: net.passphrase });
    const signed = TransactionBuilder.fromXdr(signedTxXdr, net.passphrase) as Transaction;
    const key = Keypair.fromPublicKey(address);
    // A wallet may be on another account or network.
    if (!signed.signatures.some(({ signature }) => key.verify(plain.hash(), signature))) {
      throw new Error(`The wallet did not sign this transaction for ${address} on this network`);
    }
    return signed;
  };
  // After a reload the one that was approved goes on.
  const place = line ? raised : made;
  const isLeft = localStorage.getItem(place) !== null;
  await sendOnce(net, sign, {
    get: () => localStorage.getItem(place),
    set: (xdr) => (xdr ? localStorage.setItem(place, xdr) : localStorage.removeItem(place)),
  });
  for (const one of [made, raised]) localStorage.removeItem(one);
  // This server may not have heard of it yet, and would have it approved again. Or its owner has changed the trustline since.
  let room: Awaited<ReturnType<typeof roomFor>>;
  const look = async () => {
    for (let tries = 5; tries; tries--) {
      room = await roomFor(net, address, token).catch(() => undefined);
      if (room === "frozen" || (room !== undefined && (!isLeft || room >= ROOM))) return;
      await new Promise((done) => setTimeout(done, 1000));
    }
  };
  await inTime(look(), NEEDED_MS).catch(() => {});
  if (room === "frozen") throw frozen(isWithdrawal);
  // A new one may be there and frozen. One that was approved long ago may be gone again, and is asked for anew.
  if (room === undefined && !line && !isLeft) throw new Told(`You approved it, but Stellar doesn't show it on your account yet${isWithdrawal ? ", so nothing was sent" : ""}. Try again in a moment.`);
  if (isLeft) await trust(net, owner, token, asks, isWithdrawal);
}

/** How long a person waits for what Stellar only might tell. */
const ANSWER_MS = 5000;
/** For an answer without which nothing is sent, so a slow connection gets longer. */
export const NEEDED_MS = 10_000;
/** The answer to what has to be known of an account before anything goes there. */
const needed = <T>(question: Promise<T>) => inTime(question, NEEDED_MS).catch((e): never => {
  throw new Told("Stellar didn't answer, so nothing was sent. Try again in a moment.", { cause: e });
});
/** Whether the player's own account is locked. */
export const isStuckAt = (net: StellarNetwork, address: string) => needed(isLocked(net, address));
export const THEIRS_LOCKED = "Your account on Stellar is locked: no key can move money out of it any more. Nothing was sent.";
/** Friendbot needs a ledger to make an account, and may be busy. */
const FRIENDBOT_MS = 15_000;
/** The answer to a question, or an error if it takes too long. What comes after that is dropped. */
export function inTime<T>(question: Promise<T>, ms = ANSWER_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const over = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error(`No answer in ${ms} ms`)), ms)));
  return Promise.race([question, over]).finally(() => clearTimeout(timer));
}

/** Said before a passkey is asked for though nothing is paid with it. */
export const CONFIRM = "Confirm it with your passkey. Each app now asks for that once, also if you've used it before, so it only pays the account that is really yours";

/** Sees to it that whoever signed in can be paid a token, just before that. `step` is told what they wait for. A wallet's withdrawal goes on
 * without Stellar's answer about what the account can take, as a silent server mustn't hold up everybody. What it can't take waits at the hub,
 * and if it's frozen, only the issuer can end that. Nothing goes to a wallet's account that may be locked or need a memo, or to a passkey's
 * that may not be theirs alone, so that waits for the answer. A passkey's account doesn't need the XLM for fees that Friendbot gives. Returns how much more of the token a wallet's account can
 * take, if Stellar says so. */
export async function payable(net: StellarNetwork, who: SignedIn, token: string, step: (text: string) => void, isWithdrawal = false): Promise<bigint | undefined> {
  if (who.how === "passkey") {
    step(isWithdrawal ? "Looking up your account on Stellar" : "Getting your account on Stellar ready. The first time takes a few seconds");
    await (isWithdrawal && who.takesPayment ? who.takesPayment(() => step(CONFIRM)) : who.signer(() => step(CONFIRM)));
    return;
  }
  step(`Looking up ${brief(who.address)}`);
  const isCoin = !isXlm(net, token), ask = <T>(question: Promise<T>) => (isWithdrawal ? inTime(question) : question);
  const unsaid = (what: string) => (e: unknown) => void console.warn(`Stellar does not say ${what}:`, e);
  const [hasMemo, isMissing, line, isStuck] = await Promise.all([
    isWithdrawal ? needed(needsMemo(net, who.address)) : needsMemo(net, who.address),
    // Without an answer it goes on: what is sent to an account that isn't there yet waits for it.
    isCoin ? undefined : ask(entryOf(net, who.address)).then((entry) => !entry, unsaid("whether the account is there")),
    isCoin && isWithdrawal ? inTime(roomFor(net, who.address, token), NEEDED_MS).then((room) => ({ room }), unsaid("how much the account can take")) : undefined,
    isWithdrawal ? isStuckAt(net, who.address) : undefined,
  ]);
  if (hasMemo) throw new NotTaken("Your address needs a memo, which a withdrawal can't carry. Log in with an account of your own, not an exchange's");
  if (isStuck) throw new Told(`${THEIRS_LOCKED} Withdraw to another address.`);
  if (!isCoin) {
    const made = isMissing ? friendbot(net, who.address) : undefined;
    // What is sent to it waits until it is there.
    await (isWithdrawal && made ? inTime(made, FRIENDBOT_MS).catch(unsaid("that the account was made")) : made);
    return;
  }
  const room = line?.room;
  if (room === "frozen") throw frozen(isWithdrawal);
  if (isWithdrawal && (!line || room !== undefined)) return room;
  const owner = (await who.signer()) as StellarSigner;
  await trust(net, owner, token, () => step("Approve one thing in your wallet: that your account may hold this token"), isWithdrawal);
}
