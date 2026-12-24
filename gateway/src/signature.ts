// Checks the signature of a call off the main thread. The client library's own check takes milliseconds of it,
// and anyone may send calls.

import { createPublicKey, verify } from "node:crypto";

const P = 2n ** 255n - 19n;
/** The heights of the eight points that make a signature fit more than one message. */
const SMALL = new Set([
  0n,
  1n,
  P - 1n,
  2707385501144840649318225287225658788936804267575313519463743609750303402022n,
  55188659117513257062467267217118295137698188065244968500265048394206261417927n,
]);
/** What comes before the 32 bytes of an Ed25519 key in the form that Node reads. */
const SPKI = Buffer.from("302a300506032b6570032100", "hex");

/** Whether these 32 bytes name a point in the one way every verifier agrees on. */
function sound(point: Uint8Array) {
  const height = BigInt(`0x${Buffer.from(point).reverse().toString("hex")}`) & (2n ** 255n - 1n);
  return height < P && !SMALL.has(height);
}

/** Takes only what every Ed25519 verifier takes, however strict. */
export async function isSigned(message: Uint8Array, signature: Uint8Array, key: Uint8Array) {
  if (signature.length !== 64 || key.length !== 32 || !sound(key) || !sound(signature.subarray(0, 32))) return false;
  const spki = Buffer.concat([SPKI, key]);
  return new Promise<boolean>((done) => {
    try {
      const publicKey = createPublicKey({ key: spki, format: "der", type: "spki" });
      verify(null, message, publicKey, signature, (error, good) => done(!error && good));
    } catch {
      done(false);
    }
  });
}
