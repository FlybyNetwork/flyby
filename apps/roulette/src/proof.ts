// The rounds behind the latest numbers: what was asked for each, what came back, and whether it had to be that.

import { checkRandom, engineAddress, type Flyby } from "@flyby/sdk";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { roulette } from "./roulette.ts";
import type { Kept } from "./kept.ts";
import { closes } from "./table.ts";

const { BallEvent } = roulette.v0_1;
const { RandomEvent, RandomRequestEvent } = flyby_engine.v0_1;
type Asked = Pick<NonNullable<ReturnType<typeof RandomRequestEvent.decode>>, "topics" | "fields">;
type Answered = Pick<NonNullable<ReturnType<typeof RandomEvent.decode>>, "topics" | "fields">;

/** Balls to look through: a few more than the table shows, as one can land out of turn. */
const BALLS = 30;
/** Values that the table may have been given between a round's request and its ball. */
const NEAR = 10;
/** The next round asks for the key again if there was no answer by then. */
const KEY_MS = 5000;

export interface Proven {
  round: number;
  number: number;
  /** In milliseconds after bets closed, on the session's clock, and in which block. */
  asked: { after: number; block: bigint };
  answered: { after: number; block: bigint };
  value: string;
  is: Held;
  /** As `digestOf` makes it. */
  digest: string;
  /** All that a check needs, for one who wants to run it elsewhere. */
  all: string;
}

export const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** The number a random value lands on, as in contract/src/lib.rs. */
export const landsOn = (value: Uint8Array) => Number(new DataView(value.buffer, value.byteOffset).getBigUint64(0) % 37n);

/** Which round each of the latest numbers is of. `balls` are those that landed, the newest first, and may not go back far
 * enough: then the rest have none. A ball that landed after the one of a later round is not among the numbers. */
export function roundsOf(numbers: readonly number[], last: number, balls: readonly { round: number; number: number }[]) {
  const kept: typeof balls[number][] = [];
  for (const ball of balls.filter(({ round }) => round <= last).reverse()) {
    if (!kept.length || ball.round > kept[0]!.round) kept.unshift(ball);
  }
  const wrong = numbers.findIndex((number, i) => kept[i]?.number !== number);
  return numbers.map((_, i) => (wrong < 0 || i < wrong ? kept[i]!.round : undefined));
}

/** What a proof shows of a round's number: that it is the `only` one there could be, that another was possible (`open`), or that
 * nobody can tell, as this page didn't have the key while it saw the round open (`unseen`). */
export type Held = "only" | "open" | "unseen" | "wrong";

/** Whether this round of this table could never have another number, whatever was bet, and it is this one. */
export async function check(round: number, number: number, table: ContractAddress, asked: Asked, answered: Answered, key: Uint8Array): Promise<Held> {
  if (toBase58(asked.topics.app) !== toBase58(table) || asked.fields.tag !== BigInt(round)) return "wrong";
  if (landsOn(answered.fields.value) !== number || !(await checkRandom(asked, answered, key))) return "wrong";
  // In a second request, or in a seed, whoever has the key could have picked among several numbers.
  return asked.fields.count !== 1n || asked.fields.seed.some((byte) => byte) ? "open" : "only";
}

/** What to say of that: the verdict, what it leaves open, what the number follows from, and what to add beside the hash on Stellar. */
export function sayHeld(is: Held, number: number): { verdict: string; limits: string; from: string; beside: string } {
  const from = "The operator's key, the table's address and the round. No bet has a part in it.";
  const beside = "Another number can't be ruled out. ";
  if (is === "only") return { from, beside: "",
    verdict: `Checked in this browser: with the operator's key, this round could only land on ${number}, whatever was bet.`,
    limits: "The operator could work the number out before bets closed, but not change it: your browser had the operator's key by then, going by your device's clock." };
  if (is === "unseen") return { from, beside,
    verdict: `Checked in this browser: the proof fits ${number}. But this page didn't see the round open with the operator's key in hand, so it can't rule out another number.`,
    limits: "It can for a round whose bets close while you have this page in front of you, if your device's clock is right." };
  if (is === "open") return { beside, limits: "",
    verdict: `Checked in this browser: the proof fits ${number}, but another number was possible. The table asks once for a round and without a seed, and this request was another.`,
    from: "The operator's key, the table's address, the round, and the count and the seed of this request." };
  return { from, beside: "", limits: "", verdict: `Checked in this browser, and the proof is wrong: it doesn't show that this round had to land on ${number}.` };
}

const sha256 = async (...parts: (string | Uint8Array)[]) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(parts.flatMap((part) => [...(typeof part === "string" ? new TextEncoder().encode(part) : part)]))));
const whole = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer).reverse();

/** The SHA-256 of a round's request and proof that the table sends to Stellar, as `digest` in contract/src/lib.rs. The proof
 * is in it by its point, whose hash is the value, so what the session says of the value does not count. */
export async function digestOf({ topics: { app }, fields: { tag, count, seed, key } }: Asked, { fields: { proof } }: Answered) {
  return hex(await sha256("flyby_roulette/1", app, whole(tag), whole(count), seed, key, await sha256("flyby_random/val", proof.point)));
}

/** What Stellar holds beside this request and proof: the same hash, the same one though the proof does not hold, or another.
 * Nothing if it holds that of another round, as it keeps only the newest. */
export function besideKept({ round, digest, is }: Pick<Proven, "round" | "digest" | "is">, kept: Pick<Kept, "round" | "digest">) {
  if (kept.round !== round) return;
  return kept.digest !== digest ? "other" : is === "wrong" ? "unproven" : "same";
}

/** Reads the operator's key at once: one that comes after a round's request proves less. */
export function openProofs(flyby: Flyby, app: string) {
  const { client, status } = flyby;
  const [table, random] = [engineAddress(app), engineAddress(status.random)];
  let [operator, reading]: [Uint8Array | undefined, Promise<Uint8Array> | undefined] = [undefined, undefined];
  /** The first answer counts for as long as the page is open. */
  const readKey = async () => operator ?? await (reading ??= FlybyRandom.v0_1.key.view({ client, address: random, args: undefined, signal: AbortSignal.timeout(KEY_MS) })
    .then(({ value }) => (operator = value)).finally(() => { reading = undefined; }));
  readKey().catch(() => {});
  /** The rounds that this page saw open while it had the key. */
  const seen = new Set<number>();
  let latest: number | undefined;
  /** To call while the page shows a round as open. No word of the operator can add one that has closed, as this device's clock
   * has to agree. */
  function saw(round: number) {
    if (operator && Date.now() < closes(round)) seen.add(round);
    if (!operator && round !== latest) readKey().catch(console.warn);
    latest = round;
  }
  const order = "descending" as const;
  let known: { last: number; rounds: ReturnType<typeof roundsOf> } | undefined;

  /** The round of the latest number at `i`, or nothing if the session has it no more. */
  async function roundAt(i: number, { numbers, round: last }: { numbers: readonly number[]; round: number }) {
    if (known?.last !== last) {
      const { events } = await client.getContractEvents({ event: BallEvent, addresses: [table], start: { order, anchor: { kind: "atEnd" } }, limit: BALLS });
      const landed = events.filter(({ fields }) => fields.ball.stage === 2n).map(({ topics, fields }) => ({ round: Number(topics.round), number: Number(fields.ball.number) }));
      known = { last, rounds: roundsOf(numbers, last, landed) };
    }
    return known.rounds[i];
  }

  async function prove(round: number, number: number): Promise<Proven | undefined> {
    const { events: [ball] } = await client.getContractEvents({
      event: BallEvent, addresses: [table], topics: { round: BigInt(round) }, start: { order, anchor: { kind: "atEnd" } }, limit: 1,
    });
    if (!ball) return;
    const about = { addresses: [random], topics: { app: table }, start: { order, anchor: { kind: "atHeight" as const, blockHeight: ball.blockHeight } }, limit: NEAR };
    const [asks, answers] = await Promise.all([
      client.getContractEvents({ event: RandomRequestEvent, ...about }), client.getContractEvents({ event: RandomEvent, ...about }),
    ]);
    const isIts = ({ fields }: { fields: { tag: bigint } }) => fields.tag === BigInt(round);
    const [asked, answered] = [asks.events.find(isIts), answers.events.find(isIts)];
    if (!asked || !answered) return;
    const key = await readKey();
    const after = async (blockHeight: bigint) => {
      const { blockTimepoint } = await client.getBlockByHeight({ blockHeight: blockHeight as never }) as { blockTimepoint: bigint };
      return Number(blockTimepoint / 1_000_000n) - closes(round);
    };
    const [askedAfter, answeredAfter] = await Promise.all([after(asked.blockHeight), after(answered.blockHeight)]);
    const { seed, count } = asked.fields;
    const { proof, value } = answered.fields;
    const digest = await digestOf(asked, answered);
    const is = await check(round, number, table, asked, answered, key);
    const all = {
      app, tag: String(round), count: String(count), seed: hex(seed), key: hex(key),
      proof: { point: hex(proof.point), challenge: hex(proof.challenge), response: hex(proof.response) }, value: hex(value), number, digest,
    };
    return {
      round, number, digest, value: all.value,
      asked: { after: askedAfter, block: asked.blockHeight }, answered: { after: answeredAfter, block: answered.blockHeight },
      is: is === "only" && !seen.has(round) ? "unseen" : is,
      all: JSON.stringify(all, null, 2),
    };
  }
  return { roundAt, prove, saw };
}
