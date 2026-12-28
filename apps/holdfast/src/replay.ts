// A match as seen from above: who stood where, and each shot, kept for some seconds so that it can be shown late.

import { type Match, SEATS, type Shot } from "./game.ts";

/** Whole centimetres from the middle of the dock, east, south and up, and the way they look in whole degrees, 0 to the north and more to the left. */
export type Place = [x: number, y: number, z: number, look: number];
export interface Scene {
  /** Milliseconds, by the session's clock. */
  time: number;
  /** By seat: nobody there, or out, is null. */
  places: (Place | null)[];
  /** Kills this round, by seat. */
  kills: number[];
}
export interface Trace { time: number; seat: number; from: [number, number, number]; to: [number, number, number]; hit?: number; isKill?: true }
/** What a page carries of a match that is over. */
export interface Recorded { on: string; names: (string | null)[]; ends: number; scenes: Scene[]; shots: Trace[] }

export const EVERY_MS = 200;
const DEGREES = 180 / Math.PI;

/** The least of two ways round from `a` to `b`, in degrees. */
const turn = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

/** Everyone's place between two scenes. Whoever came back meanwhile is where they came back, and does not glide there. */
export function between(a: Scene, b: Scene, time: number): (Place | null)[] {
  const part = Math.max(0, Math.min(1, (time - a.time) / Math.max(1, b.time - a.time)));
  return b.places.map((to, seat) => {
    const from = a.places[seat];
    if (!from || !to) return part < 1 ? (from ?? null) : to;
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) > 400) return part < 1 ? from : to;
    const mix = (i: 0 | 1 | 2) => from[i] + (to[i] - from[i]) * part;
    return [mix(0), mix(1), mix(2), from[3] + turn(from[3], to[3]) * part];
  });
}

/** Keeps what `match` says for `keep` milliseconds. */
export class Recorder {
  readonly scenes: Scene[] = [];
  readonly shots: Trace[] = [];
  readonly #match: Match;
  readonly #keep: number;

  constructor(match: Match, keep: number) {
    this.#match = match;
    this.#keep = keep;
  }

  /** To be called every `EVERY_MS`. */
  look() {
    const time = this.#match.now(), places: Scene["places"] = Array(SEATS).fill(null), kills: number[] = Array(SEATS).fill(0);
    for (const f of this.#match.fighters.values()) {
      kills[f.seat] = f.kills;
      if (!f.alive) continue;
      const { x, y, z } = this.#match.placed(f, time);
      places[f.seat] = [Math.round(x), Math.round(y), Math.round(z), Math.round(f.yaw * DEGREES)];
    }
    this.scenes.push({ time, places, kills });
    while (this.scenes.length > 2 && this.scenes[1]!.time < time - this.#keep) this.scenes.shift();
    while (this.shots[0] && this.shots[0].time < time - this.#keep) this.shots.shift();
  }

  shot({ seat, time, from, to, hit }: Shot) {
    this.shots.push({
      time, seat, from: [from.x, from.y, from.z], to: [to.x, to.y, to.z],
      ...(hit && { hit: hit.seat, ...(!hit.health && { isKill: true as const }) }),
    });
  }
}

/** The scenes on both sides of a time. */
export function around(scenes: readonly Scene[], time: number): [Scene, Scene] | undefined {
  if (!scenes.length) return undefined;
  let i = scenes.length - 1;
  while (i > 0 && scenes[i]!.time > time) i--;
  return [scenes[i]!, scenes[i + 1] ?? scenes[i]!];
}
