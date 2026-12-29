// What the house took in and paid out over time, from the totals that `keeper/income.ts` notes once an hour.
// The house is the pool. Nothing is made up for hours without a note: such days are told as one.

import { COLUMN, DOLLAR, PAIRS } from "./market.ts";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Where the page finds the notes. */
export const FILE = "income.json";
/** How long after midnight, UTC, a note still stands for it. */
const LATE = 600_000;
/** How long every note is kept. Of older days only the first is. */
const KEPT = 8 * DAY;

export type Board = keyof typeof PAIRS;
/** What the pool kept of every $100 in our tests, see `evidence/odds-bitcoin.txt` and `evidence/odds-xlm.txt`. */
export const TESTED: Record<Board, number> = { btc: 4, xlm: 13 };

/** A market's totals since it was made, in the token's smallest unit. */
export interface Count {
  taps: string;
  staked: string;
  paid: string;
  /** Stakes of taps that never counted, in `staked` and `paid` too. */
  back: string;
  held: string;
  owed: string;
  /** In milliseconds. */
  since: number;
  /** Of the taps since the note before. */
  risk: Risk;
}
export interface Note {
  at: number;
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
  /** False if some taps may be missing here, as the program or its stream was down. */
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

/** What came in and went out on these boards from one note to another, or since their markets were made. */
export function flow(from: Note | undefined, until: Note, names = Object.keys(until.boards) as Board[]): Flow {
  const sum = { taps: 0n, staked: 0n, paid: 0n };
  for (const name of names) {
    const [now, then] = [until.boards[name], from?.boards[name]];
    if (!now) continue;
    const grown = (of: "taps" | "staked" | "paid" | "back") => BigInt(now[of]) - BigInt(then?.[of] ?? 0);
    sum.taps += grown("taps");
    sum.staked += grown("staked") - grown("back");
    sum.paid += grown("paid") - grown("back");
  }
  const dollars = (units: bigint) => Number(units) / Number(DOLLAR);
  const start = Math.min(...names.map((name) => until.boards[name]?.since ?? Infinity));
  return { from: from?.at ?? start, until: until.at, taps: Number(sum.taps), staked: dollars(sum.staked), paid: dollars(sum.paid), kept: dollars(sum.staked - sum.paid) };
}

const dayOf = (at: number) => Math.floor(at / DAY);
/** The notes that stand for a midnight. */
const midnights = (notes: Note[]) => notes.filter(({ at }, i) => at % DAY <= LATE && (!i || dayOf(notes[i - 1]!.at) < dayOf(at)));

/** Each day, UTC, the last until the newest note. Days without a note at the midnight between them come as one. */
export function days(notes: Note[]): Flow[] {
  const newest = notes.at(-1);
  if (!newest) return [];
  const ends = midnights(notes);
  if (ends.at(-1) !== newest) ends.push(newest);
  return ends.map((end, i) => flow(ends[i - 1], end)).filter(({ from, until }) => until > from);
}

/** The newest note and the one a day before it, or the last before that. Without one, all since the markets were made. */
export function lastDay(notes: Note[]) {
  const until = notes.at(-1);
  return until && { from: notes.findLast(({ at }) => at <= until.at - DAY + LATE), until };
}

/** What the pools hold if every open tap wins, and what they were given, which can be told while no tap is open. */
export function pool(notes: Note[], name: Board) {
  const free = ({ held, owed }: Count) => BigInt(held) - BigInt(owed);
  const counts = notes.flatMap(({ boards }) => boards[name] ?? []);
  const idle = counts.findLast(({ owed }) => owed === "0");
  const newest = counts.at(-1);
  if (!newest) return;
  const dollars = (units: bigint) => Number(units) / Number(DOLLAR);
  return { holds: dollars(free(newest)), given: idle && dollars(BigInt(idle.held) - BigInt(idle.staked) + BigInt(idle.paid)) };
}

/** Whether a board's pool lost more than its odds make likely, since the note before or in a day. */
export function losses(notes: Note[], name: Board) {
  const newest = notes.at(-1), before = notes.at(-2), day = lastDay(notes)?.from;
  return ([["last", before], ["day", day === before ? undefined : day]] as const).flatMap(([since, from]) => {
    if (!newest || !from) return [];
    const risks = notes.filter(({ at }) => at > from.at).flatMap(({ boards }) => boards[name]?.risk ?? []);
    const limit = limitOf({ swing: risks.reduce((sum, { swing }) => sum + swing, 0), most: Math.max(0, ...risks.map(({ most }) => most)) });
    const { kept, staked, until } = flow(from, newest, [name]);
    return -kept > limit ? [{ since, hours: (until - from.at) / HOUR, lost: -kept, staked, limit, whole: risks.every(({ whole }) => whole) }] : [];
  });
}

/** The notes that are still needed. */
export function trim(notes: Note[]) {
  const ends = new Set(midnights(notes)), newest = notes.at(-1)?.at ?? 0;
  return notes.filter((note) => note.at > newest - KEPT || ends.has(note));
}

/** Milliseconds until the next hour, when a note is due. */
export const untilHour = (now: number) => HOUR - (now % HOUR);
export const columnEnds = (column: bigint) => (Number(column) + 1) * COLUMN * 1000;
