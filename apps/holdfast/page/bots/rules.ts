// The session's rules for moving and shooting, so that a bot sends only what will be taken.

import type { Point, Solid } from "./mind.ts";

export const EYE = 162,
  EYE_CROUCHED = 121,
  LOW = 125,
  STEP_UP = 46,
  HALF = 30;
export const PATH = 16,
  LEASH = 400;
/** How high above where they stood a player climbs, and from how far off. */
const CLIMB = 315,
  GRASP = 100;
/** Everything solid but boxes ends here: beyond is water, `SEABED` deep for a body and standing from `AFLOAT` down. */
const QUAY = 6030,
  SEABED = -400,
  AFLOAT = -100;
/** A page rounds to the centimetre, and stands right against what stops it. */
const SLACK = 2;
const CELL = 200;

const each = (p: Point, f: (v: number) => number): Point => ({ x: f(p.x), y: f(p.y), z: f(p.z) });
export const whole = (p: Point) => each(p, Math.round);
/** How far a move goes, as the leash counts it: falling is up to four times as fast as running. */
export const cost = (a: Point, b: Point) => Math.max(Math.hypot(a.x - b.x, a.y - b.y), b.z - a.z, (a.z - b.z) / 4);

/** How far along `ray` it enters the box, 0 to 1, if it does before its end. */
export function enters(from: Point, ray: Point, low: Point, high: Point): number | undefined {
  let first = 0,
    last = 1;
  for (const axis of ["x", "y", "z"] as const) {
    if (ray[axis] === 0) {
      if (from[axis] <= low[axis] || from[axis] >= high[axis]) return;
      continue;
    }
    const a = (low[axis] - from[axis]) / ray[axis],
      b = (high[axis] - from[axis]) / ray[axis];
    first = Math.max(first, Math.min(a, b));
    last = Math.min(last, Math.max(a, b));
    if (first >= last) return;
  }
  return first;
}

export class Dock {
  readonly #cells = new Map<number, Solid[]>();
  readonly #lines: Solid[];

  constructor(solids: Solid[]) {
    // Inward to the whole centimetre. Shots pass the details that bodies do not meet.
    const all = solids
      .filter((s) => s.body)
      .map((s) => ({
        ...s,
        low: each(s.low, (v) => Math.ceil(v - 1e-4)),
        high: each(s.high, (v) => Math.floor(v + 1e-4)),
      }));
    this.#lines = all.filter((s) => s.line);
    for (const s of all) {
      for (const cell of cells(s.low, s.high, HALF)) this.#cells.set(cell, [...(this.#cells.get(cell) ?? []), s]);
    }
  }

  /** The boxes near the way from one place to another. */
  near(a: Point, b: Point, round = 0): Set<Solid> {
    const low = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: 0 },
      high = { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: 0 };
    const found = new Set<Solid>();
    for (const cell of cells(low, high, round)) for (const s of this.#cells.get(cell) ?? []) found.add(s);
    return found;
  }

  /** The top of what is under a player's feet. */
  floor(p: Point) {
    let top = p.x <= QUAY ? 0 : SEABED;
    for (const { low, high } of this.near(p, p)) {
      const under = low.x < p.x + HALF && high.x > p.x - HALF && low.y < p.y + HALF && high.y > p.y - HALF;
      if (under && high.z <= p.z + STEP_UP) top = Math.max(top, high.z);
    }
    return top;
  }

  /** Where whoever falls here comes to rest: water carries them. */
  rest(p: Point) {
    return Math.max(this.floor(p), p.x <= QUAY ? 0 : AFLOAT);
  }

  /** The highest top within reach of a player who climbs there from where they `stood`. */
  ledge(p: Point, stood: number) {
    const far = HALF + GRASP;
    const tops = [...this.near(p, p, GRASP)].filter(
      ({ low, high }) =>
        high.z <= stood + CLIMB && low.x < p.x + far && high.x > p.x - far && low.y < p.y + far && high.y > p.y - far,
    );
    return Math.max(-Infinity, ...tops.map((s) => s.high.z));
  }

  /** Whether a player can come straight from one whole place to another. */
  passes(from: Point, to: Point) {
    if (to.x < -6250 + HALF || to.x > 8900 - HALF || Math.abs(to.y) > 4450 - HALF || to.z < (to.x <= QUAY ? 0 : SEABED))
      return false;
    const ray = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z },
      half = HALF - SLACK;
    for (const s of this.near(from, to)) {
      const low = { x: s.low.x - half, y: s.low.y - half, z: s.low.z - LOW };
      const high = { x: s.high.x + half, y: s.high.y + half, z: s.high.z - STEP_UP };
      const stands = to.x > low.x && to.x < high.x && to.y > low.y && to.y < high.y && to.z > low.z && to.z < high.z;
      if (stands || enters(from, ray, low, high) !== undefined) return false;
    }
    return true;
  }

  /** How far a shot gets before something solid, 0 to 1. */
  wall(from: Point, ray: Point) {
    return this.#lines.reduce((end, s) => Math.min(end, enters(from, ray, s.low, s.high) ?? 1), 1);
  }
}

function* cells(low: Point, high: Point, round: number) {
  const at = (v: number) => Math.floor(v / CELL);
  for (let x = at(low.x - round); x <= at(high.x + round); x++)
    for (let y = at(low.y - round); y <= at(high.y + round); y++) yield x * 1000 + y;
}

/** Keeps the corners of a walk that a straight line would cut, for the calls that tell of it. */
export class Path {
  /** Where the last call left it. */
  sent: Point;
  #last: Point;
  #corners: Point[] = [];
  #stood = true;
  /** Ticks on end that no straight line led on: the rules here and there differ about a wall. */
  lost = 0;
  readonly #dock: Dock;

  constructor(dock: Dock, at: Point) {
    this.#dock = dock;
    this.sent = this.#last = whole(at);
  }

  get last() {
    return this.#last;
  }

  /** Called after every tick. */
  walked(at: Point, stands: boolean) {
    const now = whole(at);
    // A jump is measured from where and when it left the ground.
    if (this.#stood && !stands) this.#corners.push(this.#last);
    const landed = stands && !this.#stood;
    this.#stood = stands;
    const way = this.#way(now);
    // Rounding can put a place just inside a wall, where the next tick is not.
    if (!way.length) {
      this.lost++;
      return;
    }
    for (const to of way) {
      if (!this.#dock.passes(this.#corners.at(-1) ?? this.sent, to)) this.#corners.push(this.#last);
      this.#last = to;
    }
    this.lost = 0;
    if (landed) this.#corners.push(this.#last);
  }

  /** As the player's page has it (link.ts `Path`): a climb leans into the wall before the feet are over it, and to the
   *  contract it goes straight up, and then across. */
  #way(at: Point): Point[] {
    const last = this.#last,
      ok = (a: Point, b: Point) => this.#dock.passes(a, b),
      up = { ...last, z: at.z },
      over = { ...at, z: last.z };
    if (ok(this.#corners.at(-1) ?? this.sent, at) || ok(last, at)) return [at];
    if (ok(last, up)) {
      if (ok(up, at)) return [up, at];
      if (at.z > last.z) return [up];
    }
    return ok(last, over) && ok(over, at) ? [over, at] : [];
  }

  /** The places to send now, in order. */
  take(): Point[] {
    const places = [...this.#corners.splice(0), this.#last];
    this.sent = this.#last;
    return places;
  }
}
