// The match server's scoreboard as last heard: one score per player of the match, leavers included, best first. The
// server decides every count and the order; this keeps what it said and lists it.
import { HIDDEN, type Score, type ServerMsg } from "./protocol.ts";

/** A name with nothing to see in it: spaces, controls, format marks, marks with no letter under them and the letters
 *  that draw as blank (HIDDEN). */
const BLANK = new RegExp(`^[\\s\\p{M}${HIDDEN.source.slice(1, -1)}]*$`, "u");
/** What a score is shown as: the player's own name, or with none to see a label made here (`made`). A made label is
 *  drawn apart from a name, so a player who types one does not pass for the nameless player it belongs to. */
export const shownName = (s: Score) =>
  BLANK.test(s.name) ? { text: `player ${s.who}`, made: true } : { text: s.name, made: false };

/** What a kill adds to a row's score. */
const KILL_POINTS = 100;
/** A row's score: the wire carries only kills. */
export const scoreOf = (s: { kills: number }) => s.kills * KILL_POINTS;

/** One score as the board shows it. `who` the player's lasting id, `seat` the seat they hold (null for a leaver). `gone`
 *  is a leaver; `you` the local player's. `late` one seated in the break who never played the match over
 *  (`Scoreboard.rows`). `won` once over: whether they won it, null while that is not known. */
export interface Row {
  who: number;
  seat: number | null;
  name: string;
  made: boolean;
  kills: number;
  deaths: number;
  score: number;
  you: boolean;
  gone: boolean;
  ping: number | null;
  late?: true;
  won?: boolean | null;
}
/** A line standing for rows left out and the kills they hold: `left` how many of them have left (none: absent). */
export interface Folded {
  more: number;
  kills: number;
  left?: number;
}
const killsOf = (rows: readonly Row[]) => rows.reduce((n, r) => n + r.kills, 0);
const foldOf = (out: readonly Row[]): Folded => {
  const left = out.filter((r) => r.gone).length;
  return { more: out.length, kills: killsOf(out), ...(left ? { left } : {}) };
};
/** The rows a board of `most` lines shows of a longer list, those here before those who left. Rows of players who have
 *  left fold first: while those here fit with a line spare, they are all shown, then as many leavers as leave a line
 *  saying how many left. Past that, the top of those here and always, as room allows in this priority, the local
 *  player's, the leader and the one with id `keep` (the killer), with one line saying how many are left out (`more`), above
 *  those kept further down. */
export function fold<R extends Row>(rows: readonly R[], most: number, keep: number | null = null): (R | Folded)[] {
  if (rows.length <= most) return [...rows];
  const here = rows.filter((r) => !r.gone),
    gone = rows.filter((r) => r.gone);
  if (here.length < most) {
    const kept = gone.slice(0, most - here.length - 1),
      out = gone.slice(kept.length);
    return [...here, ...kept, foldOf(out)];
  }
  const you = here.findIndex((r) => r.you);
  if (most < 2) return most < 1 ? [] : you >= 0 ? [here[you]] : [foldOf(rows)];
  // Rows kept whatever the fold, as many as leave the more line room, by priority: the player, the leader, the killer.
  const room = most - 1,
    must = [
      ...new Set(
        [here[you], here[0], here.find((r) => !r.you && keep !== null && r.who === keep)].filter(
          (r) => r !== undefined,
        ),
      ),
    ].slice(0, room);
  let top = 0;
  while (top < here.length && new Set([...here.slice(0, top + 1), ...must]).size <= room) top++;
  const shown = here.filter((r, i) => i < top || must.includes(r));
  // The more line goes under the unbroken run from the top; the kept rows further down follow it.
  let run = 0;
  while (run < shown.length && shown[run] === here[run]) run++;
  const out = rows.filter((r) => !shown.includes(r));
  return [...shown.slice(0, run), foldOf(out), ...shown.slice(run)];
}
/** A row with its rank: 1 for the best, shared by rows level on kills and deaths, 0 for a leaver. */
export interface Ranked extends Row {
  rank: number;
}
/** Ranks rows sent best first: a row level with the one above on kills and deaths takes its rank; a leaver and a
 *  newcomer of the break (`late`), listed after the rest, none. */
export function ranked(rows: readonly Row[]): Ranked[] {
  let above: Row | null = null,
    rank = 0,
    n = 0;
  return rows.map((r) => {
    if (r.gone || r.late) return { ...r, rank: 0 };
    n++;
    if (!above || r.kills !== above.kills || r.deaths !== above.deaths) rank = n;
    above = r;
    return { ...r, rank };
  });
}
/** Whether a row counts toward a place and its total on the board and the summary alike: one still here who was in the
 *  match, scored or not. */
export const counted = (r: Row) => !r.gone && !r.late;
/** The board's list: everybody's kills and at most `fit` lines: the ranked rows of those here, then those who left with a
 *  kill or a death, unranked, folded leavers first and then to the top and the local player when long. */
export interface Panel {
  kills: number;
  lines: (Ranked | Folded)[];
}
export const panelOf = (rows: readonly Row[], fit: number, killer: number | null = null): Panel => ({
  kills: killsOf(rows),
  lines: fold(
    ranked([...rows.filter((r) => !r.gone), ...rows.filter((r) => r.gone && (r.kills || r.deaths))]),
    Math.max(1, fit),
    killer,
  ),
});
/** A count of kills in words: 1 kill, 2 kills. */
export const killsText = (n: number) => `${n} ${n === 1 ? "kill" : "kills"}`;
/** A more line on the board and the summary alike: the rows it stands for, those of them who left, their kills. */
export const moreLine = (more: number, left: number, kills: number) =>
  `${more} more${left ? ` (${left} left)` : ""}${kills ? ` · ${killsText(kills)}` : ""}`;
/** Whole seconds as minutes and seconds: 7:05. */
export const clock = (seconds: number) =>
  `${Math.floor(Math.max(0, seconds) / 60)}:${String(Math.floor(Math.max(0, seconds) % 60)).padStart(2, "0")}`;

/** The strip at the top of the screen in play: the player's own kills on the left of the clock and the leader's on the
 *  right. `lead` is the cell ahead (null when level), `goal` how the match is won while it is played. Once the match is
 *  over the clock gives way to saying so. Null before the first scoreboard. */
export interface Strip {
  left: string;
  mid: string;
  right: string;
  lead: 0 | 1 | null;
  goal: string;
}
export function stripOf(
  b: Pick<Scoreboard, "scores" | "over" | "ticksLeft" | "killLimit">,
  seat: number,
  tickRate: number,
): Strip | null {
  if (!b.scores.length) return null;
  const x = b.scores.find((s) => s.seat === seat)?.kills ?? 0,
    y = b.scores[0].kills;
  return {
    left: `You ${x}`,
    right: `Top ${y}`,
    mid: b.over ? "Match over" : clock(Math.ceil(b.ticksLeft / tickRate)),
    lead: x === y ? null : x > y ? 0 : 1,
    goal: b.over || !b.killLimit || b.killLimit >= 0xffff ? "" : `first to ${b.killLimit}`,
  };
}

/** Who the page saw in play in its latest match, numbered in the server run `run`: a rejoin builds a new client, whose board starts from it. */
let seen: { run: string; match: number; who: Set<number> } | null = null;
/** The same as plain data, for a page that loads again in the break. */
export interface Seen {
  run: string;
  match: number;
  who: number[];
}
export const seenInPlay = (): Seen | null => seen && { ...seen, who: [...seen.who] };
export const sawInPlay = (s: Seen | null) => {
  seen = s && { ...s, who: new Set(s.who) };
};

export class Scoreboard {
  /** Best first, as sent; empty before the first. */
  scores: readonly Score[] = [];
  over = false;
  ticksLeft = 0;
  /** The kills that end the match, as the server's options set it; 0 before the first scoreboard. */
  killLimit = 0;
  /** MatchStates taken, so a reader sees a new one. */
  heard = 0;
  /** Who was listed while the match `match` was played: the rest in its break are newcomers. */
  private played = new Set<number>();
  private match: number | undefined;

  /** `run` is the server run that sent it: another run's match of the same number is another match. */
  take(m: Extract<ServerMsg, { kind: "matchState" }>, run = "") {
    const n = m.matchNumber;
    if (n !== this.match) {
      this.played = new Set(seen && seen.run === run && seen.match === n ? seen.who : []);
      this.match = n;
    }
    if (!m.over) {
      for (const s of m.scores) this.played.add(s.who);
      if (n !== undefined) seen = { run, match: n, who: this.played };
    }
    this.scores = m.scores;
    this.over = m.over;
    this.ticksLeft = m.ticksLeft;
    this.killLimit = m.killLimit;
    this.heard++;
  }

  /** The score of whoever holds `seat`. */
  at(seat: number): Score | null {
    return this.scores.find((s) => s.seat === seat) ?? null;
  }

  /** Every score as a row, in the order sent; the one in `seat` is the local player's. Once over, `late` is one this page
   *  never saw in play; with none seen, the player's own if it scored nothing. */
  rows(seat: number): Row[] {
    const late = (s: Score) =>
      this.over && (this.played.size ? !this.played.has(s.who) : s.seat === seat && !s.kills && !s.deaths);
    return this.scores.map((s) => ({
      ...(late(s) ? { late: true as const } : {}),
      who: s.who,
      seat: s.seat,
      ...(({ text, made }) => ({ name: text, made }))(shownName(s)),
      kills: s.kills,
      deaths: s.deaths,
      score: scoreOf(s),
      you: s.seat === seat,
      gone: s.seat === null,
      ping: s.ping,
      ...(s.won === undefined ? {} : { won: s.won }),
    }));
  }
}
