import { Address, Asset, contract, hash, Keypair, nativeToScVal, Operation, scValToNative, StrKey, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { type ContractSigner, friendbot, lateBy, openRpc, readOptions, sendOnce, type StellarNetwork, TOKEN } from "@flyby/sdk";
import type { SmartAccountKit } from "smart-account-kit";
import { WalletError } from "./wallet.ts";
import { site, type Who } from "./who.ts";

/** Both are on the test network: an account's code, and the contract that checks a passkey's signature. */
const ACCOUNT_CODE = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
const VERIFIER = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
/** What an account gets before it is ready to sign: more than any app asks of it. */
const ENOUGH = 1100n * TOKEN;
/** Bytes of a passkey's public key. In a signer the credential follows it. */
const KEY = 65;
/** Pauses before the next try to make an account that nobody waits for. */
const AGAIN_MS = [2000, 5000, 15_000, 45_000];

/** The passkey is fine, but Stellar has no account for it. */
export class NoAccount extends Error {}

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
    // About two minutes, so an approval is void once its deposit can no longer land.
    signatureExpirationLedgers: 24,
  });
  return { kit, storage };
}

const unmade = (address: string) => `passkey-unmade-${address}`;
const bytesOf = (base64url: string) => Uint8Array.from(atob(base64url.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** An account's address follows from the passkey's credential alone, so it is known before the account is made. */
function addressFor(net: StellarNetwork, kit: SmartAccountKit, credential: string) {
  const from = new xdr.ContractIdPreimageFromAddress({
    address: Address.fromString(kit.deployerPublicKey).toScAddress(),
    salt: hash(bytesOf(credential)),
  });
  const preimage = new xdr.HashIdPreimageContractId({
    networkId: hash(new TextEncoder().encode(net.passphrase)),
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(from),
  });
  return StrKey.encodeContract(hash(xdr.HashIdPreimage.envelopeTypeContractId(preimage).toXdr()));
}

/** Who may sign for an account, as Stellar has it: the passkey's public key and its credential. Nothing if there is no account. */
async function signerOn(net: StellarNetwork, address: string) {
  let code: string | undefined;
  try {
    const { val } = await openRpc(net).getContractData(address, xdr.ScVal.scvLedgerKeyContractInstance());
    const held = val.type === "contractData" ? val.contractData.val : undefined;
    const run = held?.type === "scvContractInstance" ? held.instance.executable : undefined;
    if (run?.type === "contractExecutableWasm") code = xdr.encodeBytes(run.wasmHash.toBytes(), "hex");
  } catch (e) {
    if ((e as { code?: number }).code === 404) return;
    throw e;
  }
  if (code !== ACCOUNT_CODE) throw new Error(`${address} runs other code than a passkey's account`);
  const { result } = await contract.AssembledTransaction.build<{ signers: [string, string, Uint8Array][] }>({
    ...readOptions(net), contractId: address, method: "get_context_rule", args: [nativeToScVal(0, { type: "u32" })], parseResultXdr: scValToNative,
  });
  const [signer] = result.signers;
  if (result.signers.length !== 1 || signer![1] !== VERIFIER) throw new Error(`${address} has other signers than one passkey`);
  return Uint8Array.from(signer![2]);
}

/** Whether a passkey's answer was signed with the key that an account names. Without it, somebody who knows a credential
 * could have made its account first, for a key of their own. */
async function isSignedWith(signer: Uint8Array, credential: string, answer: { authenticatorData: string; clientDataJSON: string; signature: string }) {
  if (!same(signer.slice(KEY), bytesOf(credential))) return false;
  const data = bytesOf(answer.authenticatorData);
  const about = new Uint8Array(await crypto.subtle.digest("SHA-256", bytesOf(answer.clientDataJSON)));
  // Two numbers, each with its length before it, and with a zero byte in front or short of one.
  const der = bytesOf(answer.signature);
  const r = der.slice(4, 4 + der[3]!);
  const s = der.slice(6 + r.length);
  const plain = new Uint8Array(64);
  for (const [number, end] of [[r, 32], [s, 64]] as const) {
    const digits = number.slice(-32);
    plain.set(digits, end - digits.length);
  }
  const key = await crypto.subtle.importKey("raw", signer.slice(0, KEY), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, plain, Uint8Array.from([...data, ...about]));
}

/** Has the device make a passkey, and gives the account it stands for. That is made on Stellar by `ready`. */
export async function createPasskey(net: StellarNetwork, name: string): Promise<Who> {
  const { kit } = await openKit(net, name);
  return new Promise((done, fail) => {
    // Told as soon as the browser has kept it. The kit goes on to write the account's first transaction, which `ready` does itself.
    kit.events.on("credentialCreated", ({ credential: { credentialId, contractId } }) => {
      localStorage.setItem(unmade(contractId), "yes");
      done({ address: contractId, how: "passkey", id: credentialId });
    });
    ask(kit.createWallet(name, `${name} test account`, { authenticatorSelection: { residentKey: "required" } })).catch(fail);
  });
}

/** Lets the device offer the passkeys it has for this site, and gives the account of the one that was picked. */
export async function findPasskey(net: StellarNetwork, name: string): Promise<Who> {
  const { kit, storage } = await openKit(net, name);
  const { credentialId: id, rawResponse } = await ask(kit.authenticatePasskey());
  const address = addressFor(net, kit, id);
  // One that was made in this browser can have its account made here, too.
  if (!(await storage.get(id))) {
    const signer = await signerOn(net, address);
    if (!signer || !(await isSignedWith(signer, id, rawResponse.response))) throw new NoAccount(address);
  }
  return { address, how: "passkey", id };
}

const opened = new Map<string, Promise<ContractSigner>>();

/** A passkey's account, ready to sign. It is made on Stellar if it is not there yet, once however many ask. */
export function ready(net: StellarNetwork, name: string, who: Who) {
  let one = opened.get(who.address);
  if (!one) {
    one = navigator.locks.request(`passkey-${who.address}`, () => open(net, name, who));
    opened.set(who.address, one);
    one.catch(() => opened.delete(who.address));
  }
  return one;
}

/** Makes the account of a passkey that has none yet, while nobody waits for it. */
export async function readyBehind(net: StellarNetwork, name: string, who: Who) {
  for (const wait of [0, ...AGAIN_MS]) {
    if (!localStorage.getItem(unmade(who.address))) return;
    await new Promise((done) => setTimeout(done, wait));
    try {
      await ready(net, name, who);
    } catch (e) {
      console.warn("The passkey's account is not made yet:", e);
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

async function open(net: StellarNetwork, name: string, { address, id }: Who): Promise<ContractSigner> {
  const server = openRpc(net);
  const payer = feePayer();
  const paid = server.getAccount(payer.publicKey()).then(() => {}, () => friendbot(net, payer.publicKey()));
  const make = async () => {
    const signer = await signerOn(net, address);
    const { kit, storage } = signer && !localStorage.getItem(unmade(address)) ? {} : await openKit(net, name);
    const saved = await storage?.get(id);
    if (signer) {
      if (saved && !same(signer.slice(0, KEY), saved.publicKey)) throw new Error(`${address} belongs to another passkey`);
      return;
    }
    // Another app of ours made the passkey, and only that one knows its public key.
    if (!saved || !kit) throw new NoAccount(address);
    const { relayerPayload } = await kit.credentials.deploy(id);
    await paid;
    const place = `passkey-account-${address}`;
    await sendOnce(net, () => deployment(relayerPayload!), {
      get: () => localStorage.getItem(place),
      set: (tx) => (tx ? localStorage.setItem(place, tx) : localStorage.removeItem(place)),
    });
    localStorage.removeItem(place);
  };
  const fund = async () => {
    const { balanceEntry } = await server.getSACBalance(address, Asset.native(), net.passphrase);
    if (BigInt(balanceEntry?.amount ?? 0) < ENOUGH) await friendbot(net, address);
  };
  async function deployment({ func, auth }: { func: string; auth: string[] }): Promise<Transaction> {
    const operation = Operation.invokeHostFunction({
      func: xdr.HostFunction.fromXdr(func, "base64"),
      auth: auth.map((entry) => xdr.SorobanAuthorizationEntry.fromXdr(entry, "base64")),
    });
    const plain = new TransactionBuilder(await server.getAccount(payer.publicKey()), { fee: "100000", networkPassphrase: net.passphrase });
    const tx = await server.prepareTransaction(plain.addOperation(operation).setTimeout(60 + (await lateBy(server))).build());
    tx.sign(payer);
    return tx;
  }
  await Promise.all([make(), fund(), paid]);
  localStorage.removeItem(unmade(address));
  return {
    address,
    payer,
    approve: async (tx) => {
      const { kit } = await openKit(net, name);
      // `connectWallet` would first look the account up at an outside service. Whose it is was checked above, and Stellar
      // refuses a signature of anyone else.
      kit["setConnectedState"](address, id);
      await ask(kit.sign(tx));
    },
  };
}

/** The account of the passkey last made in this browser, or of a new one, ready to sign. */
export async function passkey(net: StellarNetwork, name: string): Promise<ContractSigner> {
  const { storage } = await openKit(net, name);
  const [saved] = (await storage.getAll()).sort((a, b) => b.createdAt - a.createdAt);
  return ready(net, name, saved ? { address: saved.contractId, how: "passkey", id: saved.credentialId } : await createPasskey(net, name));
}
