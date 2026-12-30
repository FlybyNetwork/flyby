// What stands behind each token of the session: whether the hub on Stellar holds all that the session owes.

import { type Client, engineAddress, isCrowded, openHub, type Status, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import type { holdings } from "../../live/holdings.ts";
import type { Good } from "./headline.ts";

/** One token's sums, in its smallest unit. One that couldn't be read is `undefined`, which is never 0. */
export interface Sums {
  /** Its contract on Stellar, as two can have one symbol. */
  token: string;
  symbol: string;
  /** What the hub's books have for this session. */
  held?: bigint;
  /** What all accounts in the session have together. */
  owed?: bigint;
  /** What waits to be paid out, and what of it surely wasn't paid yet. The session has let go of it, so it comes on top. */
  waiting?: bigint;
  surely?: bigint;
}

type Asks = {
  /** The session's answer that was asked for at `since` or later, by `performance.now()`. */
  status: (since: number) => Promise<Pick<Status, "tokens" | "cashOuts">>;
  held: (token: string) => Promise<bigint>;
  owed: (token: string) => Promise<bigint>;
};

/** From Stellar and from the session itself. Only what waits is the gateway's own word. */
export const from = ({ network, hub, operator }: Pick<Status, "network" | "hub" | "operator">, client: Client, status: Asks["status"]): Asks => ({
  status,
  held: async (token) => {
    const { deposited, paid } = (await openHub(network, hub).pool({ operator, token })).result;
    return deposited - paid;
  },
  owed: async (token) => (await ERC20.v0_1.totalSupply.view({ client, address: engineAddress(token), args: undefined })).value,
});

const most = (a: bigint, b: bigint) => (a > b ? a : b), least = (a: bigint, b: bigint) => (a < b ? a : b);
/** Two readings of the same as one, or `undefined` if either is missing. */
const both = (a: bigint | undefined, b: bigint | undefined, pick: typeof most) => (a === undefined || b === undefined ? undefined : pick(a, b));

/** The gateway counts what waits once a second at most, so an answer can be that old when it comes. */
const KEPT_MS = 1000;
/** What was read longer before the session's answer than this isn't compared with it. */
const OLD_MS = 15_000;
/** Reads what can change meanwhile on both sides, and takes what speaks for the hub: a payout or a deposit in between is no shortfall. Nothing
 * comes of it if the session's answer took too long. */
export async function readSums(tokens: Status["tokens"], asks: Asks): Promise<Sums[] | undefined> {
  const read = <T>(question: Promise<T>): Promise<T | undefined> => question.catch((e) => {
    // It does answer, only not to so many calls.
    if (isCrowded(e)) throw e;
    console.warn("Can't be read:", e);
    return undefined;
  });
  const unpaid = async (since: number) => (await read(asks.status(since)))?.cashOuts.unpaid;
  const before = await unpaid(0);
  const all = await Promise.all(tokens.map(async ({ symbol, stellar, engine }) => {
    const first = await read(asks.held(stellar));
    const owed = await read(asks.owed(engine));
    return { token: stellar, symbol, owed, held: both(first, await read(asks.held(stellar)), most) };
  }));
  const done = performance.now();
  const after = await unpaid(done + KEPT_MS);
  if (performance.now() - done > OLD_MS) return;
  const sum = (list: typeof after, token: string, which: "amount" | "surely") => list?.[token] && BigInt(list[token][which]);
  return all.map((one) => ({
    ...one, waiting: sum(after, one.token, "amount"), surely: both(sum(before, one.token, "surely"), sum(after, one.token, "surely"), least),
  }));
}

/** To the last unit. */
export const exact = (units: bigint) => `${units < 0n ? "-" : ""}${(abs(units) / TOKEN).toLocaleString("en")}.${String(abs(units) % TOKEN).padStart(7, "0")}`;
const abs = (n: bigint) => (n < 0n ? -n : n);
export const cell = (units?: bigint) => (units === undefined ? "Unknown" : exact(units));

/** By how much the hub lacks what the accounts have and this much more, if all of it is known. */
const lacks = ({ held, owed }: Sums, more: bigint | undefined) => (held === undefined || owed === undefined || more === undefined ? undefined : most(0n, owed + more - held));

/** Counts in a row, seconds apart. Another Stellar server can be a ledger or two behind, and that is no shortfall. */
const SURE = 4;
/** With what may be paid already it takes a few minutes. The gateway asks the hub about that every ten seconds, so by then it's paid or it isn't. */
const STAYS = 30;
/** After a longer pause, as while the page is hidden, a row begins anew. */
const PAUSE_MS = 60_000;
/** Counts for each token how often in a row the hub had too little, and says what it surely lacks. If a sum is unknown, that is no count. */
export function counter() {
  const rows = new Map<string, { times: number; at: number }>();
  const count = (row: string, lack: bigint | undefined, enough: number) => {
    if (!lack) {
      if (lack === 0n) rows.delete(row);
      return 0n;
    }
    const at = Date.now(), last = rows.get(row);
    const times = last && at - last.at < PAUSE_MS ? last.times + 1 : 1;
    rows.set(row, { times, at });
    return times < enough ? 0n : lack;
  };
  return {
    count: (all: Sums[]) => all.map((one) => most(count(one.token, lacks(one, one.surely ?? 0n), SURE), count(`${one.token} in all`, lacks(one, one.waiting), STAYS))),
    forget: () => rows.clear(),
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
