// An arena that the page plays by itself, for whoever looks on while nobody plays.

import type { Frame } from "./game.ts";
import { TEMPERS, think } from "./minds.ts";
import { Arena, ARENA, BEAT_MS, type Dot, PIECES, SEATS, STAKE, STILL, STREWN, type Wish } from "./rules.ts";

/** What the session's news of a step would say. */
export function frameOf(arena: Arena, time: number, calls: readonly number[], dots: [number, Dot][]): Frame {
  const seats = [...arena.worths().entries()].filter(([, worth]) => worth);
  return {
    time, dots,
    players: new Map(seats.map(([seat]) => [seat, { call: calls[seat]! & 255, safe: arena.lives[seat]!.safe, leaving: arena.lives[seat]!.leaving }])),
    pieces: new Map(arena.pieces.map(({ id, at, worth, apart }) => [id, { id, at, worth, joins: !apart }])),
    lunges: new Map(arena.pieces.filter((p) => p.lunges).map((p) => [p.id, { way: p.lunge, left: p.lunges }])),
    viruses: arena.viruses.map(({ at, hits }) => ({ at, hits })),
    shots: arena.shots.map(({ from, way, left }) => ({ from, way, left })),
  };
}

/** One whose first seconds show a chase, a split and a catch with this cast. */
const SEED = 5_915_493n;
/** When the first is caught. */
export const CAUGHT_MS = 1500;
const TOKEN = STAKE / 5;
/** Who is there at first: how far from the biggest, in units, and with how many XLM. */
const CAST = [[0, 0, 11.5], [310, -70, 3.1], [640, 330, 5.8], [-330, 430, 4.6], [560, -430, 2.2], [-90, -560, 5.2], [860, -60, 3.9], [240, 610, 2.6], [-620, -160, 3.4], [840, -640, 6.2]] as const;

export class Example {
  readonly arena = new Arena(SEED);
  #wishes: Wish[] = Array.from({ length: SEATS }, () => STILL);
  #looks = Array<number>(SEATS).fill(0);
  #changed = new Map<number, Dot>();
  #time = 0;

  constructor() {
    const { arena } = this;
    arena.changed = (n, dot) => this.#changed.set(n, dot);
    // The ground first, while nobody eats of it.
    arena.pool = 2 * STAKE;
    for (let i = 0; i < STREWN; i++) arena.step(this.#wishes, BEAT_MS, ARENA);
    arena.pieces = CAST.map(([x, y, worth], seat) => ({ id: seat * PIECES, at: { x: x * 16, y: y * 16 }, worth: worth * TOKEN, lunge: { x: 0, y: 0 }, lunges: 0, apart: 0 }));
  }

  step(): Frame {
    const { arena } = this, worths = arena.worths(), tempers = [TEMPERS.bold!, TEMPERS.shy!, TEMPERS.calm!];
    this.#time += BEAT_MS;
    for (let seat = 0; seat < CAST.length; seat++) {
      if (!worths[seat]) {
        this.#wishes[seat] = STILL;
        // Money comes in with everyone, and none ever goes out.
        arena.pool = Math.min(arena.pool, 2 * STAKE);
        arena.enter(seat, ARENA);
      } else if (this.#time >= this.#looks[seat]!) {
        const temper = tempers[seat % tempers.length]!;
        this.#wishes[seat] = think(seat, { ...arena, side: ARENA, safe: arena.safe() }, this.#wishes[seat]!, temper, () => arena.roll(1000) / 1000);
        this.#looks[seat] = this.#time + temper.looks;
      }
    }
    arena.step(this.#wishes, BEAT_MS, ARENA);
    // Once one has nearly all of it, it goes, or there would be nobody left to watch.
    const most = Math.max(...worths);
    if (most > 12 * STAKE) arena.pieces = arena.pieces.filter((p) => Math.floor(p.id / 8) !== worths.indexOf(most));
    const dots = [...this.#changed];
    this.#changed.clear();
    return frameOf(arena, this.#time, Array(SEATS).fill(0), dots);
  }
}
