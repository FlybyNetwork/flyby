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
export const boardsOf = (notes: Note[]) => (Object.keys(PAIRS) as Board[]).filter((name) => firstOf(notes, name));

/** The notes that have each of these boards, or are older than its first market. Only between such notes a sum is right. */
const usable = (notes: Note[], names: Board[]) =>
  notes.filter(({ at, boards }) => names.some((name) => boards[name]) && names.every((name) => boards[name] || (firstOf(notes, name)?.since ?? Infinity) >= at));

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

/** What came in and went out in the last 24 hours, or since `from` if that is not `isDay`. Nothing if a board is not in the newest note. */
export function lastDay(notes: Note[], names: Board[]) {
  const all = usable(notes, names), newest = all.at(-1);
  if (!newest || newest !== notes.at(-1)) return;
  const from = dayBefore(all);
  // A market that is younger than a day has no more to tell.
  return { ...flow(notes, from, newest, names), isDay: names.every((name) => (from?.at ?? firstOf(notes, name)!.since) >= newest.at - DAY - LATE) };
}

/** What the pools hold if every open tap wins, and what they were given, which can be told while no tap is open. */
export function pool(notes: Note[], name: Board) {
  const newest = notes.at(-1)?.boards[name];
  if (!newest) return;
  const idle = notes.findLast(({ boards }) => boards[name]?.owed === "0" && boards[name].since === newest.since)?.boards[name];
  return { holds: inDollars(BigInt(newest.held) - BigInt(newest.owed)), given: idle && inDollars(BigInt(idle.held) - keptOf(idle)) };
}

/** What a market's pool lost by its taps in the last 24 hours, or since it was made, if that is over a tenth of what it held then. */
export function lossOf(notes: Note[], name: Board) {
  const now = notes.at(-1)?.boards[name];
  if (!now) return;
  const from = dayBefore(notes.filter((note) => note.boards[name]?.since === now.since)), then = from?.boards[name];
  const lost = (then ? keptOf(then) : 0n) - keptOf(now);
  // Without the taps it would hold what it was given.
  const had = then ? BigInt(then.held) : BigInt(now.held) + lost;
  return lost > 0n && lost * 10n > had ? { since: from?.at ?? now.since, lost: inDollars(lost), had: inDollars(had) } : undefined;
}

/** The notes that are still needed. */
export const trim = (notes: Note[]) => notes.filter((note, i) => {
  const isLast = boardsOf([note]).some((name) => note.boards[name]!.since !== (firstOf(notes.slice(i + 1), name) ?? note.boards[name]!).since);
  return i >= notes.length - KEPT || isMidnight(note) || isLast;
});
