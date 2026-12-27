// A record on its way between the two layers, moved on by what the session and Stellar do. It never jumps:
// whatever comes early or late, it goes on from where it is.

type Between = readonly [low: number, high: number];
export type Place = readonly [x: number, y: number];

const clamp = (x: number) => Math.max(0, Math.min(1, x));
export const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const glide = (t: number, from: number, to: number) => {
  const k = clamp((t - from) / (to - from));
  return k * k * k * (k * (6 * k - 15) + 10);
};

/** A record's way: `up` goes from 0 to 1 from Stellar to the newest blocks, and `down` from there back to Stellar. */
export interface Flight {
  up: number;
  down: number;
  /** The ledger it left Stellar in, once that has closed, and the one it came back in: between two while it moves to the right one. */
  left?: number;
  home?: number;
  /** How far it has moved from the ledger that is open to `left`, or `home`, 0 to 1. */
  set: number;
  value: string;
  /** Stands before the value. */
  note?: string;
  /** Earlier ways it went, from one ledger to another. */
  past: { from: number; to: number; light: number }[];
  /** 1 right after a change, then falling to 0. */
  beat: number;
  seen: number;
}

/** What there is to go by, at a time in milliseconds. */
export interface Now {
  time: number;
  block: number;
  ledger: number;
  since: number;
  every: number;
}

const RISES = 2.1;
const COMES_DOWN = 1.9;
/** How far down it is while it waits for its ledger. */
const ABOVE = 0.86;
/** It stands this long on Stellar before it leaves again. */
const RESTS = 2.4;
/** How long it stays on the session, more or less: whole ledgers. */
const AWAY = 14;
/** One block in so many changes the example. */
const EACH = 11;
/** Older blocks and ways than these have left the picture. */
const [BLOCKS, WAYS] = [1500, 5];

export class Traveller {
  #past: { from: number; to: number; at: number }[] = [];
  #left?: number;
  #upAt?: number;
  /** Where on its way down it last set off for, from where. */
  #turn?: { at: number; from: number; to: number };
  /** Where it had come to when its ledger closed. */
  #downFrom = 0;
  #home?: number;
  #landedAt?: number;
  #beatAt = -Infinity;
  #goneAt?: number;
  /** From where the two ledgers move to those that were told. */
  #moves: { left?: { from: number; at: number }; home?: { from: number; at: number } } = {};
  #stays = 0;
  #block = 0;
  readonly bornAt: number;
  value: number | string;
  readonly hits: Set<number>;

  /** `hits` gets the blocks with a change of it. */
  constructor(bornAt: number, value: number | string, hits = new Set<number>()) {
    [this.bornAt, this.value, this.hits] = [bornAt, value, hits];
  }

  /** The ledger it leaves Stellar in has closed. */
  leave(ledger: number, time: number) {
    this.#left ??= ledger;
    this.#upAt = time;
  }

  /** Which ledger it really was, for a guess was made. */
  told(ledger: number, isBack: boolean, time: number) {
    const before = this.at(time)[isBack ? "home" : "left"];
    if (isBack) this.#home = ledger;
    else this.#left = ledger;
    if (before !== undefined) this.#moves[isBack ? "home" : "left"] = { from: before, at: time };
  }

  change(value: number | string, block: number, time: number) {
    [this.value, this.#beatAt] = [value, time];
    this.hits.add(block);
    for (const old of this.hits) if (old < block - BLOCKS) this.hits.delete(old);
  }

  /** Once it is up it comes down, and waits just above Stellar until the ledger is there. */
  settle(time: number) {
    if (this.#turn?.to !== ABOVE) this.#turn = { at: Math.max(time, (this.#upAt ?? 0) + RISES * 1000), from: this.#down(time), to: ABOVE };
  }

  /** It will not come back yet, and goes back up from where it is. */
  stay(time: number) {
    this.#turn = { at: time, from: this.#down(time), to: 0 };
  }

  land(ledger: number, time: number) {
    this.#downFrom = this.#down(time);
    this.#home ??= ledger;
    this.#landedAt = time;
  }

  fade(time: number) {
    this.#goneAt ??= time;
  }

  isGone(time: number) {
    return this.#goneAt !== undefined && time - this.#goneAt > 700;
  }

  /** Goes up and down for as long as anyone looks, a little further on each time. */
  wander({ time, block, ledger, since, every }: Now) {
    if (this.#left === undefined) return this.leave(ledger, time + 900);
    if (!this.#stays) this.#stays = Math.max(2, Math.ceil(AWAY / every));
    const isUp = this.#up(time) === 1 && !this.#turn;
    const now = Math.floor(block);
    for (let n = Math.max(this.#block, now - 50) + 1; isUp && n <= now; n++) if (n % EACH === 0) this.change(Number(this.value) + 1, n, time);
    this.#block = now;
    const back = this.#left + this.#stays;
    if (this.#landedAt === undefined) {
      if (ledger >= back) this.land(ledger, time);
      else if (ledger === back - 1 && since > every - COMES_DOWN) this.settle(time);
    } else if (time - this.#landedAt > RESTS * 1000) {
      this.#past = [{ from: this.#left, to: this.#home!, at: time }, ...this.#past].slice(0, WAYS);
      [this.#left, this.#upAt] = [this.#home, time];
      this.#turn = this.#home = this.#landedAt = undefined;
      [this.#downFrom, this.#stays, this.#moves] = [0, 0, {}];
    }
  }

  #up(time: number) {
    return this.#upAt === undefined ? 0 : glide((time - this.#upAt) / 1000, 0, RISES);
  }

  #down(time: number) {
    if (this.#landedAt !== undefined) return this.#downFrom + (1 - this.#downFrom) * glide((time - this.#landedAt) / 1000, 0, 0.6 + 1.6 * (1 - this.#downFrom));
    if (!this.#turn) return 0;
    const { at, from, to } = this.#turn;
    return mix(from, to, glide((time - at) / 1000, 0, COMES_DOWN));
  }

  at(time: number): Flight {
    const since = (at: number) => (time - at) / 1000;
    const moved = (to?: number, move?: { from: number; at: number }) => (to === undefined || !move ? to : mix(move.from, to, glide(since(move.at), 0, 0.8)));
    const hasLeft = this.#upAt !== undefined;
    const hasLanded = this.#landedAt !== undefined;
    return {
      value: String(this.value),
      left: hasLeft ? moved(this.#left, this.#moves.left) : undefined,
      home: hasLanded ? moved(this.#home, this.#moves.home) : undefined,
      set: hasLanded ? glide(since(this.#landedAt!), 0, 0.6) : hasLeft ? (this.#past.length ? 1 : glide(since(this.#upAt!), 0, 0.6)) : 0,
      up: this.#up(time), down: this.#down(time),
      beat: Math.exp(-since(this.#beatAt) * 6),
      seen: glide(since(this.bornAt), 0, 0.7) * (this.#goneAt === undefined ? 1 : 1 - glide(since(this.#goneAt), 0, 0.7)),
      past: this.#past.map(({ from, to, at }) => ({ from, to, light: 1 - 0.55 * glide(since(at), 0, 2.5) })),
    };
  }
}

/** How round it turns from rising to following the session, and back. */
export const BEND = 58;

/** Up over `x`, round, and on to `to` along the session, as places close together. */
export function rise(x: number, to: number, [low, high]: Between): Place[] {
  const bend = Math.min(BEND, Math.abs(to - x));
  const side = Math.sign(to - x);
  const turn = Array.from({ length: 17 }, (_, i): Place => {
    const angle = (i / 16) * (Math.PI / 2);
    return [x + side * bend * (1 - Math.cos(angle)), high - bend + bend * Math.sin(angle)];
  });
  return [[x, low], ...turn, [to, high]];
}

/** Cuts a way in two after this part of its length. */
export function cut(way: Place[], part: number): [been: Place[], ahead: Place[]] {
  const long = way.map(([x, y], i) => (i ? Math.hypot(x - way[i - 1]![0], y - way[i - 1]![1]) : 0));
  let left = long.reduce((a, b) => a + b) * part;
  for (let i = 1; i < way.length; i++) {
    if (left <= long[i]!) {
      const k = long[i] ? left / long[i]! : 1;
      const at: Place = [mix(way[i - 1]![0], way[i]![0], k), mix(way[i - 1]![1], way[i]![1], k)];
      return [[...way.slice(0, i), at], [at, ...way.slice(i)]];
    }
    left -= long[i]!;
  }
  return [way, [way.at(-1)!]];
}
