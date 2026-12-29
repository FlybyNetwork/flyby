import { ristretto255 } from "@noble/curves/ed25519.js";
import type { FixedBytes } from "@thruputchain/client/contract";
import type { flyby_engine } from "./bindings/flyby_random.ts";
import { bytes32 } from "./stellar.ts";

type Asked = Pick<flyby_engine.v0_1.RandomRequestEvent, "topics" | "fields">;
type Answered = Pick<flyby_engine.v0_1.RandomEvent, "topics" | "fields">;
type Request = { app: Uint8Array; tag: bigint; count: bigint; seed: Uint8Array };

const { Point } = ristretto255;
const { BASE, Fn } = Point;
type Point = typeof BASE;

/** A fresh seed for a contract that asks for a random value. With one from the player, nobody
 * knows the value before the player asks. */
export const randomSeed = () => bytes32(crypto.getRandomValues(new Uint8Array(32)));

/** Whether a random value is the only one that its request could have with the operator's
 * key. Takes the two events of the random contract, the request and the answer to it, and
 * the key as `FlybyRandom.key` gave it before the request: one chosen later proves nothing.
 * Another tag or count gives another value, so compare those of the request with what you expected
 * before the seed was sent. */
export async function checkRandom(asked: Asked, answered: Answered, operator: Uint8Array) {
  const { app } = asked.topics;
  const { tag, count, seed, key } = asked.fields;
  const { proof, value } = answered.fields;
  // With zeros for a key, every value would be the same.
  if (!same(key, operator) || key.every((byte) => byte === 0)) return false;
  if (!same(app, answered.topics.app) || tag !== answered.fields.tag || count !== answered.fields.count) return false;
  const on = await pointOf({ app, tag, count, seed });
  let u, v;
  try {
    const [challenge, response] = [little(proof.challenge), little(proof.response)];
    if (response >= Fn.ORDER) return false;
    const from = (base: Point, times: Point) => base.multiplyUnsafe(response).add(times.multiplyUnsafe(challenge)).toBytes();
    [u, v] = [from(BASE, Point.fromBytes(key)), from(on, Point.fromBytes(proof.point))];
  } catch {
    // One of them is not a point.
    return false;
  }
  const expected = await hash("flyby_random/pro", key, on.toBytes(), proof.point, u, v);
  return same(expected.slice(0, 16), proof.challenge) && same(await hash("flyby_random/val", proof.point), value);
}

/** What a sealed request is for, and the hashes of the secrets that open it. */
export type Seal = Pick<flyby_engine.v0_1.RandomSealEvent["fields"], "terms" | "hashes">;
export type Ledger = flyby_engine.v0_1.Ledger;

/** A secret for a sealed request, and the hash to send with it. Nobody may get the secret before the operator has answered. */
export async function randomSecret() {
  const secret = randomSeed();
  return { secret, hash: await secretHash(secret) };
}

/** What to send of a secret before it may go out. */
export const secretHash = async (secret: Uint8Array) => bytes32(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(secret))));

/** Whether the operator's part of a sealed request is the only one it could give, as `checkRandom` finds, and is for these terms
 * and hashes. Check before you open: what the operator then can't know is what your secret makes of it. */
export async function checkSealed(asked: Asked, { terms, hashes }: Seal, answered: Answered, operator: Uint8Array) {
  return same(asked.fields.seed, await hash("flyby_random/sea", terms, ...hashes)) && (await checkRandom(asked, answered, operator));
}

/** The number of a sealed request, from the operator's part and the secrets in the order of their hashes. */
export const openedNumber = async (part: Uint8Array, secrets: readonly Uint8Array[]) =>
  bytes32(await hash("flyby_random/end", part, ...secrets));

/** The number of a request that a ledger opens. */
export async function ledgerNumber(part: Uint8Array, { transactions, closed_ms }: Pick<Ledger, "transactions" | "closed_ms">) {
  const at = new Uint8Array(8);
  new DataView(at.buffer).setBigUint64(0, closed_ms);
  return bytes32(await hash("flyby_random/led", part, transactions, at));
}

/** The operator's side: the public key of a secret of 32 bytes, and what proves each value. */
export function randomProver(secret: Uint8Array) {
  const wide = async (...parts: Uint8Array[]) =>
    Fn.create(little(new Uint8Array(await crypto.subtle.digest("SHA-512", joined(parts)))));
  const scalar = wide(new TextEncoder().encode("flyby_random/key"), secret);
  const key = scalar.then((x) => bytes32(BASE.multiply(x).toBytes()));
  return {
    key,
    async prove(request: Request) {
      const x = await scalar;
      const on = await pointOf(request);
      // The same for the same request, as a second one for another would give the key away.
      const once = await wide(new TextEncoder().encode("flyby_random/one"), secret, on.toBytes());
      const point = on.multiply(x).toBytes();
      const [u, v] = [BASE.multiply(once).toBytes(), on.multiply(once).toBytes()];
      const challenge = (await hash("flyby_random/pro", await key, on.toBytes(), point, u, v)).slice(0, 16);
      const response = Fn.create(once - little(challenge) * x);
      return {
        point: bytes32(point),
        challenge: challenge as FixedBytes<16>,
        response: bytes32(Uint8Array.from({ length: 32 }, (_, i) => Number((response >> BigInt(8 * i)) & 255n))),
      };
    },
  };
}

/** The point of a request, as the contract finds it. */
async function pointOf({ app, tag, count, seed }: Request) {
  const numbers = new Uint8Array(16);
  new DataView(numbers.buffer).setBigUint64(0, tag);
  new DataView(numbers.buffer).setBigUint64(8, count);
  for (let n = 0; n < 256; n++) {
    const bytes = await hash("flyby_random/ask", app, numbers, seed, Uint8Array.of(n));
    bytes[0]! &= 0xfe;
    bytes[31]! &= 0x7f;
    try {
      return Point.fromBytes(bytes);
    } catch {
      // Three in four are not points.
    }
  }
  throw new Error("No point for this request");
}

function joined(parts: Uint8Array[]) {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let end = 0;
  for (const part of parts) {
    all.set(part, end);
    end += part.length;
  }
  return all;
}

const hash = async (name: string, ...parts: Uint8Array[]) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", joined([new TextEncoder().encode(name), ...parts])));

const little = (bytes: Uint8Array) => bytes.reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);

function same(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
