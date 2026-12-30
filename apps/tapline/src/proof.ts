// Checks one bet: the prices that the feed on the session has of its five seconds, against the hash of them that is on
// Stellar. It shows that they were not changed since. Whether the operator read the exchange right, it cannot show.

import { type Flyby, openRpc, readOptions } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/tapline/index.js";
import { type rpc, scValToNative } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";
import { COLUMN, outcome } from "./market.ts";

/** Seconds of the feed's that are asked for at once. */
const AT_ONCE = 20;
/** The search begins this long before the bet, as the clocks of Stellar and the session differ a little. */
const EARLIER_SECONDS = 60;
/** One report may have the prices of this long before it, which an earlier one had not. */
const REACH = 120;
/** Commits go out about once a minute, and Stellar shows them within seconds. */
const SOON_SECONDS = 180;
/** The feed keeps a week. A minute less, as time goes on while it is asked. */
const KEPT = 604_800 - 60;

/** A second's lowest and highest price, in the feed's units. Zeros if it has none. */
export interface Bar { second: number; low: bigint; high: bigint }

/** What a transaction on Stellar says of the prices from second `from` up to and without `until`. */
export interface Commit { tx: string; ledger: number; from: number; until: number; hash: string }

export interface Checked {
  /** The bet's five seconds. */
  bars: Bar[];
  /** What those prices make of the bet. Undefined if the session has none of them or no longer all, and Stellar no hash that says so. */
  end?: "won" | "lost" | "back";
  /** The transactions that have them, mostly one, and whether the feed's prices still give each one's hash. If they don't as it has
   * let go of some, that says nothing: the transaction `isOld`. */
  commits: (Commit & { isSame: boolean; isOld: boolean })[];
  /** Whether these cover all of the five seconds. */
  isWhole: boolean;
  /** Not all are there, but may still come. */
  isSoon: boolean;
  /** The bet is older than the prices that the feed keeps. */
  isPast: boolean;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** The hash as the market's contract makes it: of each second its lowest and highest price, eight bytes each. */
export async function hashOf(bars: Pick<Bar, "low" | "high">[]) {
  const bytes = new DataView(new ArrayBuffer(bars.length * 16));
  bars.forEach(({ low, high }, i) => {
    bytes.setBigUint64(i * 16, low);
    bytes.setBigUint64(i * 16 + 8, high);
  });
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.buffer)));
}

/** What the feed has of the seconds from `from` up to and without `until`. */
export async function barsOf(client: Flyby["client"], feed: ContractAddress, from: number, until: number) {
  const bars: Bar[] = [];
  for (let next = from; next < until; next += AT_ONCE) {
    const seconds = Array.from({ length: Math.min(AT_ONCE, until - next) }, (_, i) => next + i);
    bars.push(...await Promise.all(seconds.map(async (second) => {
      const { value } = await FlybyFeed.v0_1.range.view({ client, address: feed, args: { from: BigInt(second), seconds: 1n } });
      return { second, low: value?.low ?? 0n, high: value?.high ?? 0n };
    })));
  }
  return bars;
}

type Server = Pick<rpc.Server, "getEvents" | "getHealth">;

/** The ledgers that a server of Stellar's has, and the time there in seconds. */
export async function healthOf(server: Pick<rpc.Server, "getHealth">) {
  const { latestLedger, oldestLedger, latestLedgerCloseTime } = (await server.getHealth()) as rpc.Api.GetHealthResponse & { latestLedgerCloseTime: string };
  return { latestLedger, oldestLedger, now: Number(latestLedgerCloseTime) };
}

/** A ledger that closed before that second, but not long before, or else the oldest one there is. How often ledgers close
 * differs between networks, so the time of each guess is read: from an event, as a ledger itself is close to a megabyte. */
async function ledgerBefore(server: Server, second: number, { latestLedger, oldestLedger, now }: Awaited<ReturnType<typeof healthOf>>) {
  // The oldest is let go of any moment.
  const first = Math.max(1, oldestLedger + 2);
  let [guess, closed, each] = [latestLedger, now, 5];
  for (let spare = 12; ; spare *= 2) {
    guess -= Math.ceil(Math.max(0, closed - second) / each) + spare;
    if (guess <= first) return first;
    const { events: [seen] } = await server.getEvents({ filters: [], startLedger: guess, limit: 1 });
    if (!seen) continue;
    closed = Date.parse(seen.ledgerClosedAt) / 1000;
    if (closed < second) return guess;
    each = Math.max(0.1, (now - closed) / Math.max(1, latestLedger - seen.ledger));
  }
}

const hasIt = (commits: Commit[], second: number) => commits.some((commit) => commit.from <= second && second < commit.until);

/** The transactions in which the market's contract on Stellar took over prices of these seconds, oldest first, and the time
 * there: whoever asks may have a clock that is hours off. */
export async function commitsOf({ network }: Flyby["status"], home: string, from: number, until: number, server: Server = openRpc(network)) {
  const topics = [new Home({ ...readOptions(network), contractId: home }).spec.eventTopicFilter("Accepted", {})];
  const filters = [{ type: "contract" as const, contractIds: [home], topics }];
  const health = await healthOf(server);
  const { now } = health;
  const found: Commit[] = [];
  const isWhole = () => Array.from({ length: until - from }, (_, i) => from + i).every((second) => hasIt(found, second));
  let cursor: string | undefined;
  const startLedger = await ledgerBefore(server, from - EARLIER_SECONDS, health);
  for (;;) {
    const page = await server.getEvents(cursor ? { filters, cursor, limit: 100 } : { filters, startLedger, limit: 100 });
    for (const { txHash: tx, ledger, value } of page.events) {
      const said = scValToNative(value) as { from: bigint; until: bigint; prices: Uint8Array };
      const commit = { tx, ledger, from: Number(said.from), until: Number(said.until), hash: hex(said.prices) };
      if (commit.from < until && commit.until > from) found.push(commit);
      if (commit.until >= until + REACH || isWhole()) return { commits: found, now };
    }
    // A page may be empty and still not be the last.
    if (page.cursor === cursor || (!page.events.length && page.latestLedger <= sequenceOf(page.cursor))) return { commits: found, now };
    cursor = page.cursor;
  }
}

/** The ledger that a cursor of Stellar's is in. */
export const sequenceOf = (cursor: string) => Number(BigInt(cursor.split("-")[0]!) >> 32n);

/** A bet's `height` is its row's, in the feed's units. */
export async function check(
  { client, status }: Pick<Flyby, "client" | "status">, { feed, home }: { feed: ContractAddress; home: string },
  bet: { column: number; row: number; height: number }, server?: Server,
): Promise<Checked> {
  const from = bet.column * COLUMN;
  const until = from + COLUMN;
  const [bars, { commits, now }] = await Promise.all([barsOf(client, feed, from, until), commitsOf(status, home, from, until, server)]);
  const range = (second: number) => {
    const { low, high } = bars[second - from]!;
    return { low: Number(low), high: Number(high), complete: high > 0n };
  };
  const isWhole = bars.every(({ second }) => hasIt(commits, second));
  const compared = await Promise.all(commits.map(async (commit) => {
    const isSame = (await hashOf(await barsOf(client, feed, commit.from, commit.until))) === commit.hash;
    return { ...commit, isSame, isOld: !isSame && commit.from < now - KEPT };
  }));
  const mayLack = from < now - KEPT && bars.some(({ high }) => !high);
  const isKnown = (bars.some(({ high }) => high > 0n) && !mayLack) || (isWhole && compared.every(({ isSame }) => isSame));
  return {
    bars,
    end: isKnown ? outcome(range, bet.column, bet.row * bet.height, bet.height) : undefined,
    commits: compared,
    isWhole,
    isSoon: !isWhole && now < until + SOON_SECONDS,
    isPast: from < now - KEPT,
  };
}

const RESULT = { won: "touched", lost: "missed", back: "returned" };
/** What the prices make of a square, beside what the board said of the bet there. */
export function comparedOf(square: string, end: NonNullable<Checked["end"]>, told?: string) {
  const by = `By these prices, ${square} was ${RESULT[end]}`;
  if (!told || !(told in RESULT)) return `${by}.`;
  if (told === end) return `${by}, as the board said.`;
  // With too few prices the stake comes back too, but then these say so as well.
  if (end === "won" && told === "back") return `${by}, and the board said that the stake came back. That's what a touch pays at 1x, which is what a tap counts at if nobody decides it before the feed has forgotten its price.`;
  return `${by}, but the board said ${RESULT[told as keyof typeof RESULT]}.`;
}

/** What a check shows of the session's prices, in words. */
export function saysOf({ end, commits, isWhole, isSoon, isPast }: Pick<Checked, "end" | "commits" | "isWhole" | "isSoon" | "isPast">) {
  if (commits.some(({ isSame, isOld }) => !isSame && !isOld)) return "The session's prices are not the ones that went to Stellar: the hashes differ.";
  if (!end && isPast) return "The session keeps prices for a week, and these five seconds are older, so there is nothing to compare.";
  if (commits.some(({ isOld }) => isOld)) return "They are too old to check: their hash on Stellar covers seconds from before them too, and the session keeps prices for a week.";
  if (isWhole) return "Their hash is on Stellar, and it is the same.";
  if (isSoon) return `${end ? "Not all of them are" : "The session has no prices of these five seconds, and their hash isn't"} on Stellar yet. Look again in a minute or two.`;
  return `${end ? "" : "The session has no prices of these five seconds. "}Stellar has no hash of all five seconds that could be found.`;
}
