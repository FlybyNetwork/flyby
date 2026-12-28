import { type Keypair, StrKey } from "@stellar/stellar-sdk";
import { type ContractAddress, createPubkeyAccount, type Ed25519Signer, toBase58 } from "@thruputchain/client";
import { bytes32 } from "./stellar.ts";

/** Signs a text for a Stellar account, as SEP-53 has it. A browser wallet does this without a transaction. */
export interface MessageSigner {
  address: string;
  /** `signedMessage` is the signature in base64. */
  signMessage: (message: string) => Promise<{ signedMessage: string }>;
}

/** What a session key may do, as its owner reads it. Times are in Unix seconds. */
export interface KeyTerms {
  app: ContractAddress;
  key: ContractAddress;
  /** What the session's key contract says it is called. */
  place: string;
  issued: number;
  ends: number;
}

const date = (seconds: number) => `${new Date(seconds * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC`;

/** The text an owner signs. The key contract writes the same, letter for letter, and checks the signature against it. */
export const keyMessage = ({ app, key, place, issued, ends }: KeyTerms) =>
  `Let a key in this page act for me.

App: ${toBase58(app)}
Key: ${toBase58(key)}
Session: ${place}
Signed: ${date(issued)}
Until: ${date(ends)}`;

/** Has the owner sign, and gives what the key contract takes. */
export async function signKey(owner: Keypair | MessageSigner, terms: KeyTerms): Promise<{ app: ContractAddress; pass: { account: ReturnType<typeof bytes32>; issued: bigint; ends: bigint }; signature: Uint8Array & { readonly length: 64 } }> {
  const text = keyMessage(terms);
  const signature = "address" in owner
    ? Uint8Array.from(atob((await owner.signMessage(text)).signedMessage), (c) => c.charCodeAt(0))
    : owner.signMessage(text);
  const account = "address" in owner ? owner.address : owner.publicKey();
  const pass = {
    account: bytes32(StrKey.decodeEd25519PublicKey(account)),
    issued: BigInt(terms.issued),
    ends: BigInt(terms.ends),
  };
  if (signature.length !== 64) throw new Error("The wallet did not answer with a signature");
  return { app: terms.app, pass, signature: signature as Uint8Array & { readonly length: 64 } };
}

/** The address that a key plays as on the engine. */
export const playerOf = (key: Uint8Array) => {
  const signer = { publicKey: { scheme: 0, ed25519: key }, sign: () => Promise.reject(new Error("Only its public key is here")) } as unknown as Ed25519Signer;
  return toBase58(createPubkeyAccount({ signer, nonce: 0n }).address);
};

/** What a player's key signs to be called `name`. `at` is the gateway's time in milliseconds, later for each new name. */
export const nameMessage = (name: string, at: number) => new TextEncoder().encode(`My name on Flyby\nName: ${name}\nAt: ${at}`);
