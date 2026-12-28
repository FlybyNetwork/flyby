// An arena that the page plays by itself, for whoever looks on while nobody plays.

import type { Frame } from "./game.ts";
import { TEMPERS, think } from "./minds.ts";
import { Arena, ARENA, BEAT_MS, type Dot, SEATS, STAKE, STILL, type Wish } from "./rules.ts";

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

const PLAYERS = 7;

export class Example {
  readonly arena = new Arena(BigInt(Math.floor(Math.random() * 2 ** 50)));
  #wishes: Wish[] = Array.from({ length: SEATS }, () => STILL);
  #looks = Array<number>(SEATS).fill(0);
  #changed = new Map<number, Dot>();
  #time = 0;

  constructor() {
    this.arena.changed = (n, dot) => this.#changed.set(n, dot);
    // Not one that has just begun.
    for (let i = 0; i < 700; i++) this.step();
  }

  step(): Frame {
    const { arena } = this, worths = arena.worths(), tempers = Object.values(TEMPERS);
    this.#time += BEAT_MS;
    for (let seat = 0; seat < PLAYERS; seat++) {
      if (!worths[seat]) {
        this.#wishes[seat] = STILL;
        // Money comes in with everyone, and none ever goes out.
        arena.pool = Math.min(arena.pool, 2 * STAKE);
        arena.enter(seat, ARENA);
      } else if (this.#time >= this.#looks[seat]!) {
        const temper = tempers[seat % tempers.length]!;
        this.#wishes[seat] = think(seat, { ...arena, side: ARENA, safe: arena.safe() }, this.#wishes[seat]!, temper);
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
