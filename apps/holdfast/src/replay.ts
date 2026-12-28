// A match as seen from above: who stood where, and each shot, kept for some seconds so that it can be shown late.

import { looked, type Match, placed, REST_MS, SEATS, type Shot } from "./game.ts";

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
/** With who was there and when the round ends, as both can change before it is shown. */
export interface Seen extends Scene { names: (string | null)[]; ends: number }
export interface Trace { time: number; seat: number; from: [number, number, number]; to: [number, number, number]; hit?: number; isKill?: true }
/** What a page carries of a match that is over. */
export interface Recorded { on: string; names: (string | null)[]; ends: number; scenes: Scene[]; shots: Trace[] }

export const EVERY_MS = 200;
/** A scene is of a moment that long ago: what is between two steps is only known with the second one. */
export const LATE_MS = 300;
/** After a longer gap, as in a tab that nobody saw, what came before is no use. */
const GAP_MS = 2000;
const DEGREES = 180 / Math.PI;

/** The least of two ways round from `a` to `b`, in degrees. */
const turn = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

type Way = [x: number, y: number, z: number, look: number];
/** How somebody went from one scene to the next, a millisecond. None if they were out, or came back elsewhere. */
function way(a: Scene | undefined, b: Scene | undefined, seat: number): Way | undefined {
  const from = a?.places[seat], to = b?.places[seat];
  if (!from || !to || a === b) return undefined;
  const time = Math.max(1, b!.time - a!.time);
  // Nobody runs at 20 metres a second.
  if (Math.hypot(to[0] - from[0], to[1] - from[1]) > 2 * Math.max(EVERY_MS, time)) return undefined;
  return [(to[0] - from[0]) / time, (to[1] - from[1]) / time, (to[2] - from[2]) / time, turn(from[3], to[3]) / time];
}

/** The speed in a place, of the ways to it and from it: between both, less the more they turn back from a right angle on, and
 * none where they stand. It is at most three times the slower one, as a curve with more goes past the place and comes back. */
function speed(before: number[], after: number[]) {
  const mean = before.map((one, i) => (one + after[i]!) / 2);
  const [came, went, both] = [before, after, mean].map((one) => Math.hypot(...one)) as [number, number, number];
  if (!came || !went || !both) return before.map(() => 0);
  const ahead = before.reduce((sum, one, i) => sum + one * after[i]!, 0) / (came * went);
  return mean.map((one) => one * Math.min(1, (3 * Math.min(came, went)) / both) * Math.min(1, 1 + ahead));
}
/** On the ground, up, and in the turn each for itself. */
const speeds = (before: Way, after: Way) => [...speed(before.slice(0, 2), after.slice(0, 2)), ...speed([before[2]], [after[2]]), ...speed([before[3]], [after[3]])];

/** Everyone's place between the middle two of four scenes, on a curve through all of them. Whoever came back meanwhile is
 * where they came back, and does not glide there. */
export function between([before, a, b, after]: Around, time: number): (Place | null)[] {
  const long = Math.max(1, b.time - a.time), part = Math.max(0, Math.min(1, (time - a.time) / long));
  return b.places.map((to, seat) => {
    const from = a.places[seat], on = way(a, b, seat);
    if (!from || !to || !on) return part < 1 ? (from ?? null) : to;
    const start = speeds(way(before, a, seat) ?? on, on), end = speeds(on, way(b, after, seat) ?? on);
    // A cubic curve by its ends and the speeds there: https://en.wikipedia.org/wiki/Cubic_Hermite_spline
    const [p2, p3] = [part ** 2, part ** 3];
    return on.map((one, i) => from[i]! + long * (one * (3 * p2 - 2 * p3) + start[i]! * (p3 - 2 * p2 + part) + end[i]! * (p3 - p2))) as Place;
  });
}

/** Keeps what `match` says for `keep` milliseconds. */
export class Recorder {
  readonly scenes: Seen[] = [];
  readonly shots: Trace[] = [];
  readonly #match: Match;
  readonly #keep: number;

  constructor(match: Match, keep: number) {
    this.#match = match;
    this.#keep = keep;
  }

  /** To be called every `EVERY_MS`. */
  look() {
    const time = this.#match.now() - LATE_MS, { round } = this.#match, last = this.scenes.at(-1);
    const places: Scene["places"] = Array(SEATS).fill(null), kills: number[] = Array(SEATS).fill(0), names: Seen["names"] = Array(SEATS).fill(null);
    // This round's news came then: all of what was before it is still of the last one.
    const began = round.starts - REST_MS;
    for (const f of this.#match.here()) names[f.seat] = f.name;
    for (const f of this.#match.fighters.values()) {
      kills[f.seat] = Math.max(0, f.kills - this.shots.filter((s) => s.isKill && s.seat === f.seat && s.time > time).length);
      const isOut = f.trail[0]!.time > time || (!f.alive && time >= (f.left ? began : f.hurt));
      if (isOut) continue;
      const { x, y, z } = placed(f, time);
      places[f.seat] = [Math.round(x), Math.round(y), Math.round(z), Math.round(looked(f, time).yaw * DEGREES)];
    }
    if (last && time - last.time > GAP_MS) this.scenes.length = 0;
    this.scenes.push({ time, places, kills, names, ends: last && time < began ? last.ends : round.ends });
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

export type Around<S = Scene> = [before: S | undefined, a: S, b: S, after: S | undefined];
/** The scenes on both sides of a time, and one more each way if there is one. */
export function around<S extends Scene>(scenes: readonly S[], time: number): Around<S> | undefined {
  if (!scenes.length) return undefined;
  let i = scenes.length - 1;
  while (i > 0 && scenes[i]!.time > time) i--;
  return [scenes[i - 1], scenes[i]!, scenes[i + 1] ?? scenes[i]!, scenes[i + 2]];
}

/** Keeps to `time`, which goes ahead and falls back by some milliseconds with the news it is told by, but passes as evenly
 * as the pictures do. `t` is the picture's own time. */
export function evenly() {
  let at = Number.NaN, last = 0;
  return (time: number, t: number) => {
    const passed = t - last;
    last = t;
    at += passed;
    return (at = Math.abs(time - at) < 1000 ? at + (time - at) * Math.min(1, passed / 2000) : time);
  };
}
