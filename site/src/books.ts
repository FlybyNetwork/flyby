// What stands behind each token of the session: whether the hub on Stellar holds all that the session owes.
//
// The rule: money goes into the hub, to an account, to those who wait and out of the hub, so it is read backwards, and what moves meanwhile
// is missed once and never counted twice.

import { type Client, engineAddress, isCrowded, openHub, type Status, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import type { holdings } from "../../live/holdings.ts";
import type { Good } from "./headline.ts";

/** One token's sums, in its smallest unit. One that couldn't be read is `undefined`, which is never 0. */
export interface Sums {
  /** Its contract on Stellar, as two can have one symbol. */
  token: string;
  symbol: string;
  /** What the hub's books have for this session, and what it has paid out by them. */
  held?: bigint;
  paid?: bigint;
  /** What all accounts in the session have together. */
  owed?: bigint;
  /** What waits to be paid out, and what of it surely wasn't paid yet. The session has let go of it, so it comes on top. */
  waiting?: bigint;
  surely?: bigint;
}

type Asks = {
  /** The session's answer that was asked for at `since` or later, by `performance.now()`. */
  status: (since: number) => Promise<Pick<Status, "tokens" | "cashOuts">>;
  pool: (token: string) => Promise<{ deposited: bigint; paid: bigint }>;
  owed: (token: string) => Promise<bigint>;
};

/** From Stellar and from the session itself. Only what waits is the gateway's own word. */
export const from = ({ network, hub, operator }: Pick<Status, "network" | "hub" | "operator">, client: Client, status: Asks["status"]): Asks => ({
  status,
  pool: async (token) => (await openHub(network, hub).pool({ operator, token })).result,
  owed: async (token) => (await ERC20.v0_1.totalSupply.view({ client, address: engineAddress(token), args: undefined })).value,
});

/** The gateway counts what waits once a second at most, so an answer can be that old when it comes. */
const KEPT_MS = 1000;
/** Reads one after the other what was paid, what waits, what the accounts have and what came in. */
export async function readSums(tokens: Status["tokens"], asks: Asks): Promise<Sums[]> {
  const read = <T>(question: Promise<T>): Promise<T | undefined> => question.catch((e) => {
    // It does answer, only not to so many calls.
    if (isCrowded(e)) throw e;
    console.warn("Can't be read:", e);
    return undefined;
  });
  const pools = await Promise.all(tokens.map(({ stellar }) => read(asks.pool(stellar))));
  const cashOuts = (await read(asks.status(performance.now() + KEPT_MS)))?.cashOuts;
  return Promise.all(tokens.map(async ({ symbol, stellar, engine }, i) => {
    const paid = pools[i]?.paid, waits = cashOuts?.unpaid?.[stellar];
    const owed = await read(asks.owed(engine)), last = await read(asks.pool(stellar));
    return {
      token: stellar, symbol, held: last && paid !== undefined ? last.deposited - paid : undefined, paid, owed, waiting: waits && BigInt(waits.amount),
      // A folder that was brought back from a copy may have some on its list that were paid since.
      surely: waits && (cashOuts!.uncounted ? 0n : BigInt(waits.surely)),
    };
  }));
}

/** To the last unit. */
export const exact = (units: bigint) => `${units < 0n ? "-" : ""}${(abs(units) / TOKEN).toLocaleString("en")}.${String(abs(units) % TOKEN).padStart(7, "0")}`;
const abs = (n: bigint) => (n < 0n ? -n : n);
export const cell = (units?: bigint) => (units === undefined ? "Unknown" : exact(units));

const most = (a: bigint, b: bigint) => (a > b ? a : b);
/** By how much the hub lacks what the accounts have and this much more, if all of it is known. */
const lacks = ({ held, owed }: Sums, more: bigint | undefined) => (held === undefined || owed === undefined || more === undefined ? undefined : most(0n, owed + more - held));

/** Shortfalls in a row, seconds apart. */
const SURE = 3;
/** After a longer pause, as while the page is hidden, a row begins anew. */
const PAUSE_MS = 60_000;
/** Within this time the gateway takes a payout off its list, also one that somebody else has sent. With this many on it, it asks the hub about
 * ten at a time, with an answer in 0.2 seconds and a rest of 0.1, and rests ten seconds after each round. Twice that, as one can land right after
 * it was asked about, and five minutes at least. */
export const notedWithin = (payouts: number) => Math.max(300_000, 2 * (10_000 + (payouts / 10) * 300));
/** Counts for each token how often in a row the hub had too little, and says what it surely lacks. If a sum is unknown, that is no count. */
export function counter() {
  const rows = new Map<string, { times: number; at: number }>();
  /** The sums of the count before. A Stellar server can be a ledger behind and not have a deposit that the accounts have, so these are held
   * against what has come in by now. */
  const last = new Map<string, Sums>();
  /** Since when the hub was seen to have paid so much. */
  const payouts = new Map<string, { at: number; paid: bigint }[]>();
  const inRow = (row: string, lack: bigint | undefined) => {
    if (!lack) {
      if (lack === 0n) rows.delete(row);
      return 0n;
    }
    const at = Date.now(), so = rows.get(row);
    const times = so && at - so.at < PAUSE_MS ? so.times + 1 : 1;
    rows.set(row, { times, at });
    return times < SURE ? 0n : lack;
  };
  /** What the hub had paid so long ago that none of it is on the gateway's list any more, if the page was open then. */
  const paidBefore = ({ token, paid }: Sums, ms: number) => {
    if (paid === undefined) return;
    const at = Date.now(), seen = payouts.get(token) ?? [];
    payouts.set(token, seen);
    if (!seen.length || paid > seen.at(-1)!.paid) seen.push({ at, paid });
    while (seen[1] && seen[1].at <= at - ms) seen.shift();
    return seen[0]!.at <= at - ms ? seen[0]!.paid : undefined;
  };
  return {
    /** `queue` is how many wait at the gateway. */
    count: (all: Sums[], queue = 0) => all.map((one) => {
      const before = paidBefore(one, notedWithin(queue)), was = last.get(one.token);
      if (one.held === undefined || one.paid === undefined || one.owed === undefined) return 0n;
      last.set(one.token, one);
      if (!was) return 0n;
      const cameIn = one.held + one.paid;
      // Whatever was paid since `before` may still be on that list, so it counts as if the hub still had it.
      const inAll = before === undefined ? undefined : lacks({ ...was, held: cameIn - before }, was.waiting);
      return most(inRow(one.token, lacks({ ...was, held: cameIn - was.paid! }, was.surely ?? 0n)), inRow(`${one.token} in all`, inAll));
    }),
    forget: () => {
      rows.clear();
      last.clear();
      payouts.clear();
    },
  };
}

const list = (all: string[]) => new Intl.ListFormat("en").format(all);

/** What the page says of all of it. `whole` is what the hub has for all its operators together: `undefined` before it's read, and `null` if it
 * can't be. `missing` is what it surely lacks of each, by the `counter`. */
export function booksNow(all: Sums[], whole: Awaited<ReturnType<typeof holdings>> | null | undefined, missing: bigint[]): [good: Good, text: string] {
  const gone = whole?.tokens.filter(({ has, books }) => has < books) ?? [];
  if (gone.length) return [false, gone.map(({ symbol, has, books }) => `The hub has only ${exact(has)} ${symbol}, and by its books it should have ${exact(books)}`).join(". ")];
  if (missing.some(Boolean)) return [false, all.flatMap(({ symbol }, i) => (missing[i] ? `The hub holds ${exact(missing[i])} ${symbol} less than the session owes` : [])).join(". ")];
  if (all.some((one) => lacks(one, one.surely ?? 0n))) return [undefined, "At the last count the hub held less than the session owes. Counting again"];
  const unread = all.filter(({ held, owed }) => held === undefined || owed === undefined).map(({ symbol }) => symbol);
  if (unread.length || !all.length) return [undefined, `Unknown${unread.length ? ` for ${list(unread)}` : ""}, as not every sum can be read now`];
  // An older gateway never will.
  if (all.some(({ waiting }) => waiting === undefined)) return [null, "The hub holds what the accounts in the session have. What waits to be paid out is unknown, as the session doesn't say"];
  const paid = all.filter((one) => lacks(one, one.waiting)).map(({ symbol }) => symbol);
  if (paid.length) return [null, `Some of the ${list(paid)} that waits may be paid already. The hub holds all the rest that the session owes`];
  if (whole === null) return [undefined, "The hub's books have all that the session owes. Whether it has the tokens too can't be read now"];
  if (!whole) return [undefined, "The hub's books have all that the session owes. Looking whether it has the tokens too"];
  if (!whole.isAll) return [null, "The hub's books have all that the session owes. It has too many operators to tell here whether it has all their tokens"];
  return [true, "The hub holds all that the session owes"];
}
