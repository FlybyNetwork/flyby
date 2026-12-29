// What the house took in and paid out over time, from the totals that `keeper/income.ts` notes once an hour.
// The house is the pool. Nothing is made up for hours without a note: such days are told as one.

import { DOLLAR, PAIRS } from "./market.ts";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Where the page finds the notes. */
export const FILE = "income.json";
/** How long after midnight, UTC, a note still stands for it. */
const LATE = 600_000;
/** So many of the newest notes are kept: more than a week of hours. Of older days only the first is. */
const KEPT = 200;

export type Board = keyof typeof PAIRS;
/** What the pool kept of every $100 in our tests, see `evidence/odds-bitcoin.txt` and `evidence/odds-xlm.txt`. */
export const TESTED: Partial<Record<Board, number>> = { btc: 4, xlm: 13 };

/** A market's totals since it was made, in the token's smallest unit. */
export interface Count {
  taps: string;
  staked: string;
  paid: string;
  held: string;
  owed: string;
  /** In milliseconds. */
  since: number;
  /** Of the taps since the board's note before. */
  risk: Risk;
}
export interface Note {
  at: number;
  /** Only those that answered. */
  boards: Partial<Record<Board, Count>>;
}
export interface Income {
  /** The market of each board. */
  apps: Partial<Record<Board, string>>;
  notes: Note[];
}

/** What chance alone can cost the pool, in dollars. */
export interface Risk {
  /** The variance of what it pays, and the most that one column could cost it. */
  swing: number;
  most: number;
  /** Whether every tap that was settled in that time was heard. */
  whole: boolean;
}

/** Adds up the risk of taps. If a tap that costs s and pays p is priced fairly it wins s in p times, which gives a variance of s (p - s).
 * One price decides a whole column, so there the worst is assumed: that all win together. */
export function riskOf(taps: Iterable<{ column: bigint; stake: bigint; payout: bigint }>, whole = true): Risk {
  const columns = new Map<bigint, { spread: number; most: number }>();
  for (const { column, stake, payout } of taps) {
    const [cost, win] = [Number(stake) / Number(DOLLAR), Number(payout - stake) / Number(DOLLAR)];
    const sum = columns.get(column) ?? { spread: 0, most: 0 };
    columns.set(column, { spread: sum.spread + Math.sqrt(cost * win), most: sum.most + win });
  }
  const all = [...columns.values()];
  return { swing: all.reduce((sum, { spread }) => sum + spread ** 2, 0), most: Math.max(0, ...all.map(({ most }) => most)), whole };
}

/** Fair odds cost the pool more than its limit once in this many times at most. */
export const ONCE_IN = 10_000;
/** The loss that is this rare, by Bernstein's inequality. It holds for any payouts, also for a few large ones. */
export function limitOf({ swing, most }: Pick<Risk, "swing" | "most">) {
  const rare = Math.log(ONCE_IN), jump = (most * rare) / 3;
  return jump + Math.sqrt(jump ** 2 + 2 * swing * rare);
}

export interface Flow {
  from: number;
  until: number;
  taps: number;
  /** In dollars. */
  staked: number;
  paid: number;
  kept: number;
}

/** The boards of a note. */
export const boardsOf = (notes: Note[]) => (Object.keys(PAIRS) as Board[]).filter((name) => notes.some(({ boards }) => boards[name]));

/** The notes that have each of these boards, or are older than its market. Only between such notes a sum is right. */
function usable(notes: Note[], names: Board[]) {
  const made = new Map(names.map((name) => [name, notes.findLast(({ boards }) => boards[name])?.boards[name]!.since ?? Infinity]));
  return notes.filter(({ at, boards }) => names.some((name) => boards[name]) && names.every((name) => boards[name] || made.get(name)! >= at));
}

/** What came in and went out on these boards between two usable notes, or since their markets were made. */
export function flow(from: Note | undefined, until: Note, names: Board[]): Flow {
  const sum = { taps: 0n, staked: 0n, paid: 0n };
  for (const name of names) for (const part of ["taps", "staked", "paid"] as const) sum[part] += BigInt(until.boards[name]?.[part] ?? 0) - BigInt(from?.boards[name]?.[part] ?? 0);
  const dollars = (units: bigint) => Number(units) / Number(DOLLAR);
  const start = Math.min(...names.map((name) => until.boards[name]?.since ?? Infinity));
  return { from: from?.at ?? start, until: until.at, taps: Number(sum.taps), staked: dollars(sum.staked), paid: dollars(sum.paid), kept: dollars(sum.staked - sum.paid) };
}

const dayOf = (at: number) => Math.floor(at / DAY);
/** The notes that stand for a midnight. */
const midnights = (notes: Note[]) => notes.filter(({ at }, i) => at % DAY <= LATE && (!i || dayOf(notes[i - 1]!.at) < dayOf(at)));

/** Each day, UTC, the last until the newest note. Days without a usable note at the midnight between them come as one. */
export function days(notes: Note[], names = boardsOf(notes)): Flow[] {
  const all = usable(notes, names), newest = all.at(-1);
  if (!newest) return [];
  const ends = midnights(all);
  if (ends.at(-1) !== newest) ends.push(newest);
  return ends.map((end, i) => flow(ends[i - 1], end, names)).filter(({ from, until }) => until > from);
}

/** The note a day before the newest, or the last before that. Without one a sum counts since the markets were made. */
const dayBefore = (notes: Note[]) => notes.findLast(({ at }) => at <= notes.at(-1)!.at - DAY + LATE);

/** What came in and went out in the last 24 hours, or since `from` if that is not `isDay`. Nothing if a board is not in the newest note. */
export function lastDay(notes: Note[], names: Board[]) {
  const all = usable(notes, names), newest = all.at(-1);
  if (!newest || newest !== notes.at(-1)) return;
  const its = flow(dayBefore(all), newest, names);
  // A market that is younger than a day has no more to tell.
  return { ...its, isDay: names.every((name) => (dayBefore(all)?.at ?? newest.boards[name]!.since) >= newest.at - DAY - LATE) };
}

/** What the pools hold if every open tap wins, and what they were given, which can be told while no tap is open. */
export function pool(notes: Note[], name: Board) {
  const free = ({ held, owed }: Count) => BigInt(held) - BigInt(owed);
  const idle = notes.findLast(({ boards }) => boards[name]?.owed === "0")?.boards[name];
  const newest = notes.at(-1)?.boards[name];
  if (!newest) return;
  const dollars = (units: bigint) => Number(units) / Number(DOLLAR);
  return { holds: dollars(free(newest)), given: idle && dollars(BigInt(idle.held) - BigInt(idle.staked) + BigInt(idle.paid)) };
}

/** Whether a board's pool lost more than its odds make likely, since its note before or in a day. */
export function losses(notes: Note[], name: Board) {
  const all = usable(notes, [name]), newest = all.at(-1), before = all.at(-2);
  if (!newest || newest !== notes.at(-1)) return [];
  const day = dayBefore(all);
  return ([["last", before], ["day", day === before ? undefined : day]] as const).flatMap(([since, from]) => {
    if (!from) return [];
    const risks = all.filter(({ at }) => at > from.at).flatMap(({ boards }) => boards[name]?.risk ?? []);
    const limit = limitOf({ swing: risks.reduce((sum, { swing }) => sum + swing, 0), most: Math.max(0, ...risks.map(({ most }) => most)) });
    const { kept, staked, until } = flow(from, newest, [name]);
    return -kept > limit ? [{ since, hours: (until - from.at) / HOUR, lost: -kept, staked, limit, whole: risks.every(({ whole }) => whole) }] : [];
  });
}

/** The notes that are still needed. */
export function trim(notes: Note[]) {
  const ends = new Set(midnights(notes));
  return notes.filter((note, i) => i >= notes.length - KEPT || ends.has(note));
}
export const isNewDay = (notes: Note[]) => dayOf(notes.at(-2)?.at ?? 0) < dayOf(notes.at(-1)?.at ?? 0);

/** Milliseconds until the next hour, when a note is due. */
export const untilHour = (now: number) => HOUR - (now % HOUR);
