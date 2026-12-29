// What the house took in and paid out over time, from the totals that `keeper/income.ts` notes once an hour.
// The house is the pool. Nothing is made up for hours without a note: such days are told as one.

import { DOLLAR, PAIRS } from "./market.ts";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Where the page finds the notes. */
export const FILE = "income.json";
/** How long after midnight, UTC, a note still stands for it. */
const LATE = 600_000;
/** So many of the newest notes are kept, which is days of them. Of older days only those of midnight are. */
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
  /** In milliseconds. Another market on the same board has another. */
  since: number;
  /** Whether a loss was warned of then. */
  isTold?: true;
}
export interface Note {
  at: number;
  /** Only those that answered. */
  boards: Partial<Record<Board, Count>>;
}
export interface Income { notes: Note[] }

export interface Flow {
  from: number;
  until: number;
  taps: number;
  /** In dollars. */
  staked: number;
  paid: number;
  kept: number;
}

const inDollars = (units: bigint) => Number(units) / Number(DOLLAR);
const keptOf = ({ staked, paid }: Count) => BigInt(staked) - BigInt(paid);
const firstOf = (notes: Note[], name: Board) => notes.find(({ boards }) => boards[name])?.boards[name];
export const BOARDS = Object.keys(PAIRS) as Board[];

/** The notes that have each of these boards, or are older than its first market. Only between such notes a sum is right. */
const usable = (notes: Note[], names: Board[]) =>
  notes.filter(({ at, boards }) => names.some((name) => boards[name]) && names.every((name) => boards[name] || (firstOf(notes, name)?.since ?? 0) >= at));

/** When the first market of these boards was made. */
const startOf = (notes: Note[], names: Board[]) => Math.min(...names.map((name) => firstOf(notes, name)?.since ?? Infinity));

/** What came in and went out on these boards between two usable notes, or since their markets were made. */
export function flow(notes: Note[], from: Note | undefined, until: Note, names: Board[]): Flow {
  const sum = { taps: 0n, staked: 0n, paid: 0n };
  for (const name of names) {
    let last = from?.boards[name];
    for (const { at, boards } of notes) {
      const one = boards[name];
      if (!one || at <= (from?.at ?? 0) || at > until.at) continue;
      // A market that took the place of another began at nothing.
      for (const part of ["taps", "staked", "paid"] as const) sum[part] += BigInt(one[part]) - BigInt(last?.since === one.since ? last[part] : 0);
      last = one;
    }
  }
  return { from: from?.at ?? startOf(notes, names), until: until.at, taps: Number(sum.taps), staked: inDollars(sum.staked), paid: inDollars(sum.paid), kept: inDollars(sum.staked - sum.paid) };
}

const dayOf = (at: number) => Math.floor(at / DAY);
const isMidnight = ({ at }: Note) => at % DAY <= LATE;

/** Each day, UTC, the last until the newest usable note. Days without one at the midnight between them come as one. */
export function days(notes: Note[], names: Board[]): Flow[] {
  const all = usable(notes, names), newest = all.at(-1);
  if (!newest) return [];
  const start = startOf(notes, names);
  // The first note after each midnight, but not the one before the first market was made.
  const ends = all.filter((note, i) => isMidnight(note) && dayOf(note.at) > dayOf(Math.max(start, all[i - 1]?.at ?? 0)));
  if (ends.at(-1) !== newest) ends.push(newest);
  return ends.map((end, i) => flow(notes, ends[i - 1], end, names));
}

/** The note a day before the newest, or the last before that. */
const dayBefore = (notes: Note[]) => notes.findLast(({ at }) => at <= notes.at(-1)!.at - DAY + LATE);

/** What came in and went out in the last 24 hours, or since the markets were made if they are younger. Nothing without a note at either end. */
export function lastDay(notes: Note[], names: Board[]) {
  const all = usable(notes, names), newest = all.at(-1);
  if (!newest || newest !== notes.at(-1)) return;
  const its = flow(notes, dayBefore(all), newest, names);
  return its.from >= newest.at - DAY - LATE ? its : undefined;
}

/** All that came in and went out until the newest usable note. */
export function sinceStart(notes: Note[], names: Board[]) {
  const newest = usable(notes, names).at(-1);
  return newest && flow(notes, undefined, newest, names);
}

/** What a pool holds if every open tap wins, and what it was given, with the stakes of open taps. */
export function pool(notes: Note[], name: Board) {
  const newest = notes.at(-1)?.boards[name];
  return newest && { holds: inDollars(BigInt(newest.held) - BigInt(newest.owed)), given: inDollars(BigInt(newest.held) - keptOf(newest)) };
}

/** What a market's pool lost by its taps, if since any note of the last day the losses from note to note come to over a tenth.
 * What was already warned of doesn't count again. */
export function lossOf(notes: Note[], name: Board) {
  const now = notes.at(-1), end = now?.boards[name];
  if (!now || !end) return;
  const its = notes.filter(({ boards }) => boards[name]?.since === end.since);
  let share = 0, sum = 0n;
  for (let i = its.length - 1; i >= 0; i--) {
    const one = its[i]!.boards[name]!, before = its[i - 1]?.boards[name], since = its[i - 1]?.at ?? end.since;
    if (one !== end && (one.isTold || now.at - since > DAY + LATE)) return;
    const lost = (before ? keptOf(before) : 0n) - keptOf(one);
    // Money may have been put in or taken out before the loss or after it. The smaller sum counts, unless it could not have lost that much.
    const [first, last] = [BigInt(before?.held ?? 0), BigInt(one.held) + lost];
    const had = first < last && first >= lost && first > 0n ? first : last;
    if (had > 0n) share += Number(lost) / Number(had);
    sum += lost;
    if (share > 0.1 && sum > 0n) return { since, lost: inDollars(sum), holds: inDollars(BigInt(end.held)) };
  }
}

/** The notes that are still needed. */
export const trim = (notes: Note[]) => notes.filter((note, i) => {
  const isLast = BOARDS.some((name) => note.boards[name] && note.boards[name].since !== (firstOf(notes.slice(i + 1), name) ?? note.boards[name]).since);
  return i >= notes.length - KEPT || isMidnight(note) || isLast;
});
