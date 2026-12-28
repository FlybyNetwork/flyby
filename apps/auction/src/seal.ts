// What a bidder publishes of a bid: a hash, and a copy that only whoever opens the bids can read.

import { bytes32 } from "@flyby/sdk";
import { blake2b } from "@noble/hashes/blake2.js";
import type { ContractAddress } from "@thruputchain/client";
import nacl from "tweetnacl";

/** What is hidden. Without it a bid cannot be opened. */
export interface Secret {
  amount: bigint;
  salt: Uint8Array;
}

/** An amount as the contract writes it, in 16 bytes, and then the salt. */
function pack({ amount, salt }: Secret) {
  const bytes = new Uint8Array(48);
  const numbers = new DataView(bytes.buffer);
  numbers.setBigInt64(0, amount >> 64n);
  numbers.setBigUint64(8, BigInt.asUintN(64, amount));
  bytes.set(salt, 16);
  return bytes;
}

/** The same bytes as `seal` in contract/src/lib.rs. */
export async function sealOf(auction: bigint, bidder: ContractAddress, secret: Secret) {
  const sealed = new Uint8Array(88);
  new DataView(sealed.buffer).setBigUint64(0, auction);
  sealed.set(bidder, 8);
  sealed.set(pack(secret), 40);
  return bytes32(new Uint8Array(await crypto.subtle.digest("SHA-256", sealed)));
}

// A sealed box as in libsodium's `crypto_box_seal`: a box from a key that is used once and thrown away.
const nonce = (once: Uint8Array, reader: Uint8Array) => blake2b(new Uint8Array([...once, ...reader]), { dkLen: 24 });

/** The bid, for the holder of the key to `reader` alone. */
export function copyFor(reader: Uint8Array, secret: Secret) {
  const once = nacl.box.keyPair();
  return new Uint8Array([...once.publicKey, ...nacl.box(pack(secret), nonce(once.publicKey, reader), reader, once.secretKey)]);
}

/** What a copy says, or nothing if it was not made for this key. */
export function readCopy({ publicKey, secretKey }: nacl.BoxKeyPair, copy: Uint8Array): Secret | undefined {
  if (copy.length !== 96) return;
  const once = copy.subarray(0, 32);
  const bytes = nacl.box.open(copy.subarray(32), nonce(once, publicKey), once, secretKey);
  if (!bytes) return;
  const numbers = new DataView(bytes.buffer, bytes.byteOffset);
  return { amount: (numbers.getBigInt64(0) << 64n) | numbers.getBigUint64(8), salt: bytes.slice(16) };
}
