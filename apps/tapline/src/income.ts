// What the house took in and paid out over time, from the totals that `keeper/income.ts` notes once an hour.
// The house is the pool. Nothing is made up for hours without a note: such days are told as one.

import { DOLLAR, PAIRS } from "./market.ts";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** Where the page finds the notes. */
export const FILE = "income.json";
/** How long after midnight, UTC, a note still stands for it. */
export const LATE = 600_000;
/** So many of the newest notes are kept, which is days of them. Of older days only those of midnight are. */
const KEPT = 200;

export type Board = keyof typeof PAIRS;
/** What the pool kept of every $100 in our tests, below zero if it lost: see `evidence/odds-bitcoin-testnet.txt` and `odds-xlm-testnet.txt`,
 * and for the tighter odds `odds-bitcoin-replay.txt` and `odds-xlm-replay.txt`. */
export const TESTED = { testnet: { btc: -2.3, xlm: -3.5 }, tighter: { btc: 19.6, xlm: 20.1 } };

/** A market's totals since it was made, in the token's smallest unit. */
export interface Count {
  taps: string;
  staked: string;
  paid: string;
  held: string;
  owed: string;
  /** When it was made, in milliseconds. */
  since: number;
  /** Its address. A board's market can be replaced, and come back. */
  app: string;
}
export interface Note {
  at: number;
  /** Only those that answered. */
  boards: Partial<Record<Board, Count>>;
  /** Markets that ran before, if they had more than when they were last noted: what was open is settled after another took their place. */
  before?: Partial<Record<Board, Count[]>>;
}
export interface Income {
  /** Those with a market that runs, or with notes. */
  boards: Board[];
  notes: Note[];
  /** What `TESTED` has for the odds of each market that runs, by its address. */
  tested?: Record<string, number>;
}

export interface Flow {
  from: number;
  until: number;
  taps: number;
  /** In dollars. */
  staked: number;
  paid: number;
  kept: number;
  /** What was staked on each of the boards. */
  stakes: number[];
  /** The market of each board that it was staked in, unless there were several. */
  apps: (string | undefined)[];
}

/** The notes in a file, without what can't be counted: such a board is missing there, and the others stay. */
export function readNotes({ notes }: { notes?: unknown }): Note[] {
  if (!Array.isArray(notes)) throw new Error("no notes in it");
  const isCount = (one: Count) => [one.taps, one.staked, one.paid, one.held, one.owed].every((sum) => /^-?\d+$/.test(sum)) && Number.isFinite(one.since) && typeof one.app === "string";
  const known = (boards: object) => Object.entries(boards ?? {}).filter(([name]) => name in PAIRS);
  return notes.filter((note) => Number.isFinite(note?.at)).map(({ at, boards, before }) => ({
    at,
    boards: Object.fromEntries(known(boards).filter(([, one]) => one && isCount(one))),
    ...(before && { before: Object.fromEntries(known(before).map(([name, all]) => [name, Array.isArray(all) ? all.filter((one) => one && isCount(one)) : []])) }),
  }));
}

/** Everything that a note says of a board's markets. */
export const countsOf = ({ boards, before }: Note, name: Board) => [...(before?.[name] ?? []), ...(boards[name] ? [boards[name]] : [])];

const inDollars = (units: bigint) => Number(units) / Number(DOLLAR);
const keptOf = ({ staked, paid }: Count) => BigInt(staked) - BigInt(paid);
const firstOf = (notes: Note[], name: Board) => notes.find(({ boards }) => boards[name])?.boards[name];
export const BOARDS = Object.keys(PAIRS) as Board[];

/** The notes that have each of these boards, or are older than its first market. Only between such notes a sum is right. */
const usable = (notes: Note[], names: Board[]) =>
  notes.filter(({ at, boards }) => names.every((name) => boards[name] || (firstOf(notes, name)?.since ?? 0) >= at));

/** When the first market of these boards was made. */
export const startOf = (notes: Note[], names: Board[]) => Math.min(...names.map((name) => firstOf(notes, name)?.since ?? Infinity));

/** What came in and went out on these boards between two usable notes, or since their markets were made. */
export function flow(notes: Note[], from: Note | undefined, until: Note, names: Board[]): Flow {
  const all = names.map((name) => {
    const sum = { taps: 0n, staked: 0n, paid: 0n };
    /** The last of each market. One that took the place of another began at nothing, and the other may come back. */
    const last = new Map<string, Count>(), played = new Set<string>();
    for (const note of notes) for (const one of note.at > until.at ? [] : countsOf(note, name)) {
      if (note.at > (from?.at ?? 0)) for (const part of ["taps", "staked", "paid"] as const) {
        const more = BigInt(one[part]) - BigInt(last.get(one.app)?.[part] ?? 0);
        sum[part] += more;
        if (more) played.add(one.app);
      }
      last.set(one.app, one);
    }
    return { ...sum, app: played.size > 1 ? undefined : [...played][0] ?? until.boards[name]?.app };
  });
  const [taps, staked, paid] = (["taps", "staked", "paid"] as const).map((part) => all.reduce((sum, one) => sum + one[part], 0n)) as [bigint, bigint, bigint];
  return { from: from?.at ?? startOf(notes, names), until: until.at, taps: Number(taps), staked: inDollars(staked), paid: inDollars(paid), kept: inDollars(staked - paid), stakes: all.map((one) => inDollars(one.staked)), apps: all.map(({ app }) => app) };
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

/** How far from a day before the newest note the last 24 hours may begin. */
const OFF = 2 * HOUR;

/** What came in and went out in the last 24 hours, or since the markets were made if they are younger. It begins at the nearest note. */
export function lastDay(notes: Note[], names: Board[]) {
  const all = usable(notes, names), newest = all.at(-1);
  if (!newest || newest !== notes.at(-1)) return;
  const begin = newest.at - DAY, off = ({ at }: Note) => Math.abs(at - begin);
  if (startOf(notes, names) >= begin) return flow(notes, undefined, newest, names);
  const from = all.reduce((best, note) => (off(note) < off(best) ? note : best));
  return off(from) <= OFF ? flow(notes, from, newest, names) : undefined;
}

/** The full hour from which the last 24 hours can be told again, if notes go on. Only for boards that are in the newest note. */
export function dayAgain(notes: Note[], names: Board[]) {
  const first = usable(notes, names).find(({ at }) => at > notes.at(-1)!.at - DAY)!;
  return Math.ceil((first.at + DAY - OFF) / HOUR) * HOUR;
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

/** The notes that are still needed. */
export function trim({ boards, notes }: Income) {
  const together = usable(notes, boards).at(-1);
  return notes.filter((note, i) => {
    /** A market's last one so far, as nothing after it has its sums. */
    const isLast = boards.some((name) => note.boards[name] && note.boards[name].app !== firstOf(notes.slice(i + 1), name)?.app);
    return i >= notes.length - KEPT || isMidnight(note) || isLast || note.before || note === together;
  });
}
