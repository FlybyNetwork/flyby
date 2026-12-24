// A computer player: walks the arena like anyone else, and is no better a shot than it should be.

import { type Block, distance, EDGE, EYE, floor, passes, type Point, STEP_UP, wall } from "./arena.ts";
import { Body } from "./body.ts";
import { type Fighter, Match, type Round, type Shooter, TURN } from "./game.ts";

const CELL = 100;
const SIDE = (2 * EDGE) / CELL;

/** Ways from every part of the floor to the next. */
export class Ways {
  readonly spots: Point[];
  readonly #next: number[][];

  constructor(blocks: Block[]) {
    const all = Array.from({ length: SIDE * SIDE }, (_, i): Point => {
      const p = { x: ((i % SIDE) + 0.5) * CELL - EDGE, y: (Math.floor(i / SIDE) + 0.5) * CELL - EDGE, z: 1000 };
      return { ...p, z: floor(blocks, p) };
    });
    this.spots = all;
    this.#next = all.map((from, i) =>
      [-1, 1, -SIDE, SIDE].map((step) => i + step).filter((n) => {
        const to = all[n];
        // Walked, not jumped.
        return to && distance({ ...from, z: 0 }, { ...to, z: 0 }) === CELL && Math.abs(to.z - from.z) <= STEP_UP && passes(blocks, from, to) && passes(blocks, to, from);
      }));
  }

  near(p: Point) {
    let best = 0;
    this.spots.forEach((s, i) => {
      if (this.#next[i]!.length && distance(s, p) < distance(this.spots[best]!, p)) best = i;
    });
    return best;
  }

  /** The spots on a shortest way, first to last, or none. */
  way(from: number, to: number) {
    const came = new Map([[from, from]]);
    for (const at of came.keys()) {
      if (at === to) break;
      for (const n of this.#next[at]!) if (!came.has(n)) came.set(n, at);
    }
    const way: number[] = [];
    for (let at = to; at !== from; at = came.get(at)!) {
      if (!came.has(at)) return [];
      way.unshift(at);
    }
    return way;
  }
}

const turned = (from: number, to: number) => ((to - from + 1.5 * TURN) % TURN) - TURN / 2;
const eyes = (p: Point) => ({ ...p, z: p.z + EYE });

export function sees(blocks: Block[], from: Point, to: Point) {
  const [a, b] = [eyes(from), { ...to, z: to.z + 120 }];
  const ray = { x: Math.round(b.x - a.x), y: Math.round(b.y - a.y), z: Math.round(b.z - a.z) };
  return wall(blocks, a, ray) === 1 << 20;
}

export class Bot {
  readonly player: Shooter;
  readonly #match: Match;
  readonly #map: Ways;
  body?: Body;
  /** Whether it was alive when last looked at. */
  up?: boolean;
  #way: number[] = [];
  #stuck = 0;
  #sawAt = 0;
  #foe?: number;
  #off = { yaw: 0, pitch: 0 };
  #offAt = 0;
  #side = 1;
  #restUntil = 0;

  constructor(match: Match, map: Ways, player: Shooter) {
    this.#match = match;
    this.#map = map;
    this.player = player;
  }

  /** Thinks and moves on by some seconds. */
  play(seconds: number, round: Round) {
    const { body } = this;
    const now = this.#match.now();
    if (!body?.me?.alive || now < round.starts || now >= round.ends) return;
    const me = body.walker.at;
    const shown = now - 250;
    const foes = [...this.#match.fighters.values()].filter((f) => f.seat !== body.seat && f.alive && now >= f.shield);
    const seen = foes.map((f) => ({ f, at: Match.placed(f, shown) })).filter(({ at }) => sees(this.#match.blocks, me, at));
    seen.sort((a, b) => distance(a.at, me) - distance(b.at, me));
    const target = seen[0];
    if (target) this.#fight(body, target, shown, seconds);
    else this.#roam(body, foes, seconds);
  }

  #turn(body: Body, yaw: number, pitch: number, most: number) {
    const by = turned(body.yaw, yaw);
    body.yaw = (body.yaw + Math.max(-most, Math.min(most, by)) + TURN) % TURN;
    body.pitch += Math.max(-most, Math.min(most, pitch - body.pitch));
    return Math.abs(by) < 0.05;
  }

  #fight(body: Body, { f, at }: { f: Fighter; at: Point }, shown: number, seconds: number) {
    const now = performance.now();
    if (this.#foe !== f.seat) {
      this.#foe = f.seat;
      this.#sawAt = now;
    }
    if (now > this.#offAt) {
      // Never dead on for long.
      this.#offAt = now + 350;
      this.#off = { yaw: (Math.random() - 0.5) * 0.11, pitch: (Math.random() - 0.5) * 0.07 };
      if (Math.random() < 0.3) this.#side = -this.#side;
    }
    const me = eyes(body.walker.at);
    const to = { x: at.x - me.x, y: at.y - me.y, z: at.z + 105 - me.z };
    const flat = Math.hypot(to.x, to.y);
    const on = this.#turn(body, Math.atan2(to.x, to.y) + this.#off.yaw, Math.atan2(to.z, flat) + this.#off.pitch, seconds * 5);
    if (on && now > this.#sawAt + 450 && now > this.#restUntil && body.fire(shown) && Math.random() < 0.2) {
      this.#restUntil = now + 300 + Math.random() * 500;
    }
    body.move(seconds, { forward: flat > 900 ? 1 : flat < 300 ? -1 : 0, right: this.#side, jump: false, slow: true });
    this.#way = [];
  }

  #roam(body: Body, foes: Fighter[], seconds: number) {
    this.#foe = undefined;
    const me = body.walker.at;
    if (body.rounds < 12) body.reload();
    if (!this.#way.length) {
      // Towards someone, or anywhere.
      const foe = Math.random() < 0.6 ? foes[Math.floor(Math.random() * foes.length)] : undefined;
      const to = foe ? this.#map.near(foe.trail.at(-1)!.at) : Math.floor(Math.random() * this.#map.spots.length);
      this.#way = this.#map.way(this.#map.near(me), to).slice(0, 14);
      this.#stuck = 0;
    }
    const next = this.#map.spots[this.#way[0]!];
    if (!next) return body.move(seconds, { forward: 0, right: 0, jump: false, slow: false });
    const [x, y] = [next.x - me.x, next.y - me.y];
    if (Math.hypot(x, y) < 25) {
      this.#way.shift();
      this.#stuck = 0;
    }
    this.#stuck += seconds;
    if (this.#stuck > 1.5) this.#way = [];
    const yaw = Math.atan2(x, y);
    this.#turn(body, yaw, 0, seconds * 6);
    // Runs where it looks, and slows down to turn.
    const off = turned(body.yaw, yaw);
    body.move(seconds, { forward: Math.cos(off), right: Math.sin(off), jump: false, slow: Math.abs(off) > 0.6 });
  }
}
