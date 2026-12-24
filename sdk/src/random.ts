import type { flyby_engine } from "./bindings/flyby_random.ts";
import { bytes32 } from "./stellar.ts";

type Asked = Pick<flyby_engine.v0_1.RandomRequestEvent, "topics" | "fields">;
type Answered = Pick<flyby_engine.v0_1.RandomEvent, "topics" | "fields">;

/** A fresh seed for a contract that asks for a random value. With one from the player, nobody
 * knows the value before the player asks. */
export const randomSeed = () => bytes32(crypto.getRandomValues(new Uint8Array(32)));

/** Whether a random value is the one that follows from the request and the secret whose
 * hash was published when the call ran. Takes the two events of the random contract: the request, and the answer to it. */
export async function checkRandom(asked: Asked, answered: Answered) {
  const { tag, seed, round } = asked.fields;
  const { secret, value } = answered.fields;
  const app = asked.topics.app;
  if (!same(app, answered.topics.app) || tag !== answered.fields.tag || round.number !== answered.fields.round) return false;
  const source = new Uint8Array(104);
  source.set(secret);
  source.set(app, 32);
  new DataView(source.buffer).setBigUint64(64, tag);
  source.set(seed, 72);
  return same(await sha256(secret), round.commitment) && same(await sha256(source), value);
}

async function sha256(bytes: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

function same(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
