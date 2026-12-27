// The rounds behind the latest numbers: what was asked for each, what came back, and whether it had to be that.

import { checkRandom, engineAddress, type Flyby } from "@flyby/sdk";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { roulette } from "./roulette.ts";
import { closes } from "./table.ts";

const { BallEvent } = roulette.v0_1;
const { RandomEvent, RandomRequestEvent } = flyby_engine.v0_1;
type Asked = Pick<NonNullable<ReturnType<typeof RandomRequestEvent.decode>>, "topics" | "fields">;
type Answered = Pick<NonNullable<ReturnType<typeof RandomEvent.decode>>, "topics" | "fields">;

/** Balls to look through: a few more than the table shows, as one can land out of turn. */
const BALLS = 30;
/** Values that the table may have been given between a round's request and its ball. */
const NEAR = 10;

export interface Proven {
  round: number;
  number: number;
  /** In milliseconds after bets closed, on the session's clock, and in which block. */
  asked: { after: number; block: bigint };
  answered: { after: number; block: bigint };
  value: string;
  /** As `isProven` says. */
  isRight: boolean;
  /** All that a check needs, for one who wants to run it elsewhere. */
  all: string;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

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

/** Whether this round of this table could never have another number, whatever was bet, and it is this one. */
export async function isProven(round: number, number: number, table: ContractAddress, asked: Asked, answered: Answered, key: Uint8Array) {
  if (toBase58(asked.topics.app) !== toBase58(table) || asked.fields.tag !== BigInt(round)) return false;
  // In a second request, or in a seed, whoever has the key could have picked among several numbers.
  if (asked.fields.count !== 1n || asked.fields.seed.some((byte) => byte)) return false;
  return landsOn(answered.fields.value) === number && checkRandom(asked, answered, key);
}

/** Reads the operator's key at once: one that is read after a request proves less. */
export function openProofs(flyby: Flyby, app: string) {
  const { client, status } = flyby;
  const [table, random] = [engineAddress(app), engineAddress(status.random)];
  const readKey = () => FlybyRandom.v0_1.key.view({ client, address: random, args: undefined }).then(({ value }) => value);
  let key = readKey();
  key.catch(() => {});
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
    const operator = await key.catch(() => (key = readKey()));
    const after = async (blockHeight: bigint) => {
      const { blockTimepoint } = await client.getBlockByHeight({ blockHeight: blockHeight as never }) as { blockTimepoint: bigint };
      return Number(blockTimepoint / 1_000_000n) - closes(round);
    };
    const [askedAfter, answeredAfter] = await Promise.all([after(asked.blockHeight), after(answered.blockHeight)]);
    const { seed, count } = asked.fields;
    const { proof, value } = answered.fields;
    const all = {
      app, tag: String(round), count: String(count), seed: hex(seed), key: hex(operator),
      proof: { point: hex(proof.point), challenge: hex(proof.challenge), response: hex(proof.response) }, value: hex(value), number,
    };
    return {
      round, number, value: all.value,
      asked: { after: askedAfter, block: asked.blockHeight }, answered: { after: answeredAfter, block: answered.blockHeight },
      isRight: await isProven(round, number, table, asked, answered, operator),
      all: JSON.stringify(all, null, 2),
    };
  }
  return { roundAt, prove };
}
