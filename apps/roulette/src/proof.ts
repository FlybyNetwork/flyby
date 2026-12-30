// The rounds behind the latest numbers: the operator's part, the ledger of Stellar, and whether the number had to be that.

import { checkSealed, engineAddress, type Flyby, ledgerAfter, ledgerNumber, openRpc, randomKeyOf, type SignedLedger, validatorsOf } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { roulette } from "./roulette.ts";
import type { Kept } from "./kept.ts";
import { closes } from "./table.ts";

const { BallEvent } = roulette.v0_1;
const { RandomEvent, RandomLedgerEvent, RandomRequestEvent, RandomSealEvent } = flyby_engine.v0_1;
type Told<T extends { decode: (...of: never[]) => unknown }> = Pick<NonNullable<ReturnType<T["decode"]>> & { topics: object; fields: object }, "topics" | "fields">;
/** What the session's events say of a round. */
export interface Draw {
  asked: Told<typeof RandomRequestEvent>;
  seal: Told<typeof RandomSealEvent>;
  answered: Told<typeof RandomEvent>;
  closed: Told<typeof RandomLedgerEvent>;
}

/** Balls to look through: a few more than the table shows, as one can land out of turn. */
const BALLS = 30;
/** Values that the table may have been given between a round's request and its ball. */
const NEAR = 10;
/** As in engine/random/src/lib.rs: how long after the operator's part the ledger has to close. */
const AFTER_MS = 1000;
/** Stellar takes seconds to look up ledgers of some days ago. */
const LEDGER_WAIT_MS = 30_000;

export interface Proven {
  round: number;
  number: number;
  /** In milliseconds after bets closed, on the session's clock, and in which block. */
  asked: { after: number; block: bigint };
  answered: { after: number; block: bigint };
  landed: { after: number; block: bigint };
  /** And by Stellar's own clock. Its number is there if Stellar could be asked. */
  ledger: { after: number; sequence?: number };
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

/** What a proof shows of a round's number: that it is the `only` one there could be, that somebody could have picked among several,
 * as the ledger isn't the first one (`late`), closed before bets did (`early`) or the table asked twice (`open`), or that Stellar
 * couldn't be asked (`unread`). */
export type Held = "only" | "late" | "early" | "open" | "unread" | "wrong";

const same = (a: Uint8Array, b: Uint8Array) => hex(a) === hex(b);

/** Whether this round of this table could never have another number. `key` is the operator's, and the ledger it is on Stellar since.
 * `first` is the first ledger after the operator's part, read from Stellar. */
export async function check(round: number, number: number, table: ContractAddress, { asked, seal, answered, closed }: Draw, key?: { key: Uint8Array; since: number }, first?: SignedLedger): Promise<Held> {
  const { ledger, value } = closed.fields, { terms, hashes } = seal.fields;
  if (toBase58(asked.topics.app) !== toBase58(table) || asked.fields.tag !== BigInt(round) || hashes.length) return "wrong";
  if (landsOn(value) !== number || !same(value, await ledgerNumber(answered.fields.value, ledger))) return "wrong";
  if (!(await checkSealed(asked, seal.fields, answered, key?.key ?? asked.fields.key))) return "wrong";
  // In a second request, with something of the bets in it or with a new key, whoever has the key could have picked.
  if (asked.fields.count !== 1n || terms.some((byte) => byte)) return "open";
  if (Number(ledger.closed_ms) <= closes(round)) return "early";
  if (!key || !first) return "unread";
  if (key.since > first.sequence) return "open";
  if (same(ledger.transactions, first.transactions) && ledger.closed_ms === first.closed_ms) return "only";
  return ledger.closed_ms > first.closed_ms ? "late" : "wrong";
}

/** What to say of that: the verdict, what it leaves open, what the number follows from, and what to add beside the hash on Stellar. */
export function sayHeld(is: Held, number: number): { verdict: string; limits: string; from: string; beside: string } {
  const from = "The operator's key, the table's address, the round, and the first ledger that Stellar closed after the operator's part.";
  const beside = "Another number can't be ruled out. ";
  if (is === "only") return { from, beside: "",
    verdict: `Checked in this browser: this round could only land on ${number}, and nobody could know that before bets closed.`,
    limits: "That holds as long as the session's clock was right. If the operator had it run late, it could still have bet after it saw the ledger." };
  const fits = `Checked in this browser: the proof fits ${number}, but`;
  if (is === "unread") return { from, beside, limits: "Open it again in a moment. Stellar's server keeps ledgers for about a week.",
    verdict: `${fits} Stellar didn't tell this page the operator's key, or which ledger was the first after bets closed. So it can't rule out another number.` };
  if (is === "late") return { from, beside, limits: "",
    verdict: `${fits} an earlier ledger would have done. The operator could have waited for one that it liked better.` };
  if (is === "early") return { from, beside, limits: "",
    verdict: `${fits} the ledger closed before bets did. Whoever had the operator's key could know the number and bet on it.` };
  if (is === "open") return { beside, limits: "",
    verdict: `${fits} another number was possible. The table asks once for a round, with nothing of the bets in it and with a key that was on Stellar before.`,
    from: "The operator's key, the table's address, the round, the count and the terms of this request, and a ledger of Stellar." };
  return { from, beside: "", limits: "", verdict: `Checked in this browser, and the proof is wrong: it doesn't show that this round had to land on ${number}.` };
}

const sha256 = async (...parts: (string | Uint8Array)[]) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(parts.flatMap((part) => [...(typeof part === "string" ? new TextEncoder().encode(part) : part)]))));
const whole = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer).reverse();

/** The SHA-256 of a round's key and random value that the table sends to Stellar, as `digest` in contract/src/lib.rs. The value has
 * the operator's part and the ledger in it. */
export const digestOf = async (app: Uint8Array, round: number, key: Uint8Array, value: Uint8Array) =>
  hex(await sha256("flyby_roulette/2", app, whole(BigInt(round)), key, value));

/** What Stellar holds of a round beside what the session says: the same hash, the same one though the proof does not hold, or another.
 * Nothing if it holds that of another round, as it keeps only the newest. */
export function besideKept({ round, digest, is }: Pick<Proven, "round" | "digest" | "is">, kept: Pick<Kept, "round" | "digest">) {
  if (kept.round !== round) return;
  return kept.digest !== digest ? "other" : is === "wrong" ? "unproven" : "same";
}

export function openProofs(flyby: Flyby, app: string) {
  const { client, status } = flyby;
  const [table, random] = [engineAddress(app), engineAddress(status.random)];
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
    const find = async <T extends typeof RandomEvent | typeof RandomRequestEvent | typeof RandomSealEvent | typeof RandomLedgerEvent>(event: T) =>
      (await client.getContractEvents({ event: event as typeof RandomEvent, ...about })).events.find(({ fields }) => fields.tag === BigInt(round)) as (Told<T> & { blockHeight: bigint }) | undefined;
    const [asked, seal, answered, closed] = await Promise.all([find(RandomRequestEvent), find(RandomSealEvent), find(RandomEvent), find(RandomLedgerEvent)]);
    if (!asked || !seal || !answered || !closed) return;
    const at = async (blockHeight: bigint) => {
      const { blockTimepoint } = await client.getBlockByHeight({ blockHeight: blockHeight as never }) as { blockTimepoint: bigint };
      return Number(blockTimepoint / 1_000_000n);
    };
    const [askedAt, answeredAt, landedAt] = await Promise.all([at(asked.blockHeight), at(answered.blockHeight), at(closed.blockHeight)]);
    const unread = (e: unknown) => void console.warn("Could not read Stellar:", e);
    const [key, first] = await Promise.all([
      randomKeyOf(status).catch(unread),
      validatorsOf(status.network).then((known) => ledgerAfter(openRpc(status.network), answeredAt + AFTER_MS, known, AbortSignal.timeout(LEDGER_WAIT_MS))).catch(unread),
    ]);
    const { seed, count, key: used } = asked.fields;
    const { proof, value: part } = answered.fields;
    const { ledger, value } = closed.fields;
    const digest = await digestOf(table, round, used, value);
    const all = {
      app, tag: String(round), count: String(count), terms: hex(seal.fields.terms), seed: hex(seed), key: hex(used),
      proof: { point: hex(proof.point), challenge: hex(proof.challenge), response: hex(proof.response) }, part: hex(part),
      ledger: { transactions: hex(ledger.transactions), closed: String(ledger.closed), closed_ms: String(ledger.closed_ms), validator: hex(ledger.validator), signature: hex(ledger.signature) },
      value: hex(value), number, digest,
    };
    const end = closes(round);
    return {
      round, number, digest, value: all.value,
      asked: { after: askedAt - end, block: asked.blockHeight }, answered: { after: answeredAt - end, block: answered.blockHeight }, landed: { after: landedAt - end, block: closed.blockHeight },
      ledger: { after: Number(ledger.closed_ms) - end, sequence: first?.closed_ms === ledger.closed_ms ? first.sequence : undefined },
      is: await check(round, number, table, { asked, seal, answered, closed }, key ?? undefined, first ?? undefined),
      all: JSON.stringify(all, null, 2),
    };
  }
  return { roundAt, prove };
}
