// The rules of the arena, number for number as contract/src/arena.rs has them: the page works out its own player with
// them, plays the example on a sleeping arena, and trains its computer players. rules.test.ts holds the two together.
//
// Lengths are in 16ths of a unit from the arena's middle, times in milliseconds, money in the token's smallest unit.

export const SEATS = 16;
export const PIECES = 8;
export const STAKE = 50_000_000;
export const SCATTER = STAKE / 5;
export const ARENA = 1500 * 16;
export const RADIUS = 48 * 16;
export const SPEED = 340 * 16;
export const NEAR = 60 * 16;
export const FAR = 2000 * 16;
export const SAFE_MS = 20_000;
const PLACES = 24;
export const LEAVE_MS = 3000;
export const SILENT_MS = 12_000;
/** Without a step for this long the arena has stopped, and its players may go at once. */
export const STOPPED_MS = 10_000;
export const LUNGE_MS = 450;
export const LUNGE = 200 * 16;
export const APART_MS = 8000;
export const LEAST = STAKE / 4;
export const SHOT = STAKE / 25;
export const FLIGHT_MS = 400;
export const FLIGHT = 300 * 16;
export const SHOTS = 40;
export const VIRUS = 80 * 16;
export const VIRUSES = 10;
export const MOST_VIRUSES = 14;
export const HITS = 5;
export const THROW = 500 * 16;
export const DOTS = 192;
export const STREWN = 150;
export const DOT = STAKE / 125;
export const LEAK_FROM = 2 * STAKE;
export const LEAK_MS = 500;
export const LEAK = 20;
export const FADE = 200;

export const BEAT_MS = 50;
export const ROUND_MS = 180_000;
export const REST_MS = 6000;
export const SHUT_MS = 20_000;
export const DRAWS_MS = 30_000;
export const DRAWN = 35;

export interface Spot { x: number; y: number }
export interface Piece { id: number; at: Spot; worth: number; lunge: Spot; lunges: number; apart: number }
export interface Virus { at: Spot; worth: number; hits: number; lunge: Spot; lunges: number }
export interface Shot { from: Spot; way: Spot; worth: number; left: number }
export interface Dot { at: Spot; worth: number }
export interface Wish { aim: Spot; splits: number; shots: number; leaves: boolean }
export interface Life { splits: number; shots: number; safe: number; leaving?: number }
export interface Out { seat: number; why: "eaten" | "left" | "over"; by: number; worth: number }

const NOWHERE: Spot = { x: 0, y: 0 };
export const STILL: Wish = { aim: NOWHERE, splits: 0, shots: 0, leaves: false };
const int = Math.trunc;
const root = (n: number) => Math.floor(Math.sqrt(n));

export const radius = (worth: number) => root(int((int(worth / 1000) * RADIUS * RADIUS) / (STAKE / 1000)));
export const speed = (radius: number) => root(int((SPEED * SPEED * RADIUS) / Math.max(1, radius)));
const square = (a: Spot, b: Spot) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
export const plus = (a: Spot, b: Spot): Spot => ({ x: a.x + b.x, y: a.y + b.y });
export const between = (from: Spot, to: Spot): Spot => ({ x: to.x - from.x, y: to.y - from.y });
export const length = (way: Spot) => root(way.x * way.x + way.y * way.y);
/** `way` made as long as `long`. */
export function along(way: Spot, long: number): Spot {
  const whole = Math.max(1, length(way));
  return { x: int((way.x * long) / whole), y: int((way.y * long) / whole) };
}
/** How much of a lunge of `whole` milliseconds is done between two times before its end. */
export function lunged(way: Spot, whole: number, before: number, after: number): Spot {
  const part = (v: number) => int((v * (before * before - after * after)) / (whole * whole));
  return { x: part(way.x), y: part(way.y) };
}

const DIRECTIONS = [[0, 1024], [887, 512], [887, -512]] as const;
/** The nearest place that is no farther than `side` from the middle towards any side of the hexagon. */
export function inside(at: Spot, side: number): Spot {
  let { x, y } = at;
  for (const [a, b] of DIRECTIONS) {
    const out = int((x * a + y * b) / 1024);
    const over = out - Math.max(-side, Math.min(side, out));
    if (over) (x -= int((over * a) / 1024)), (y -= int((over * b) / 1024));
  }
  return { x, y };
}
/** How far the arena reaches so long before the end of a round. */
export const side = (left: number) =>
  ARENA - int((int((ARENA * (100 - DRAWN)) / 100) * int(Math.max(0, DRAWS_MS - left) / 10)) / (DRAWS_MS / 10));

const ROUND = [[1024, 0], [724, 724], [0, 1024], [-724, 724], [-1024, 0], [-724, -724], [0, -1024], [724, -724]] as const;
function covers(a: number, b: number, square: number) {
  const reach = a - int((b * 3) / 10);
  return reach > 0 && square < reach * reach;
}
/** Whether one piece is so much bigger that it can eat the other: by a quarter. */
export const beats = (a: number, b: number) => a * 4 >= b * 5;
export const seatOf = ({ id }: { id: number }) => int(id / PIECES);

/** Where the middle of each player's pieces is, the bigger ones counting for more. */
export function middles(pieces: readonly Pick<Piece, "id" | "at" | "worth">[]): Spot[] {
  const sums = Array.from({ length: SEATS }, () => [0, 0, 0] as [number, number, number]);
  for (const p of pieces) {
    const weight = int(p.worth / 1000) + 1, sum = sums[seatOf(p)]!;
    sum[0] += p.at.x * weight;
    sum[1] += p.at.y * weight;
    sum[2] += weight;
  }
  return sums.map(([x, y, all]) => ({ x: int(x / Math.max(1, all)), y: int(y / Math.max(1, all)) }));
}

/** Where a piece comes in `ms`, on its way to `target`. */
export function gone(p: Piece, target: Spot, ms: number, side: number): Piece {
  const r = radius(p.worth), way = between(p.at, target), far = length(way);
  const most = int((speed(r) * ms) / 1000);
  let at = plus(p.at, along(way, far < NEAR ? int((most * far) / NEAR) : most));
  const lunges = Math.max(0, p.lunges - ms);
  if (p.lunges > 0) at = plus(at, lunged(p.lunge, LUNGE_MS, p.lunges, lunges));
  return { ...p, lunges, apart: Math.max(0, p.apart - ms), at: inside(at, Math.max(side - r, int(side / 4))) };
}

/** Pieces of one player join once they can, and until then push each other away. Changes the list. */
export function push(pieces: Piece[], side: number) {
  const radii = pieces.map((p) => radius(p.worth));
  const drop = <T>(list: T[], n: number) => {
    const last = list.pop()!;
    if (n < list.length) list[n] = last;
  };
  for (let a = 0; a < pieces.length; a++) {
    for (let b = a + 1; b < pieces.length; ) {
      const one = pieces[a]!, other = pieces[b]!;
      if (seatOf(one) !== seatOf(other)) { b++; continue; }
      const far = square(one.at, other.at), touch = radii[a]! + radii[b]!;
      if (far >= touch * touch) { b++; continue; }
      if (!one.apart && !other.apart) {
        if (far < Math.max(radii[a]!, radii[b]!) ** 2) {
          pieces[a] = { ...(one.worth >= other.worth ? one : other), worth: one.worth + other.worth };
          radii[a] = radius(pieces[a]!.worth);
          drop(pieces, b);
          drop(radii, b);
          continue;
        }
      } else if (!one.lunges && !other.lunges) {
        const way = between(one.at, other.at);
        if (!way.x && !way.y) way.x = 1;
        const shift = along(way, int((touch - root(far)) / 2));
        const stay = (at: Spot, r: number) => inside(at, Math.max(side - r, int(side / 4)));
        pieces[a] = { ...one, at: stay(between(shift, one.at), radii[a]!) };
        pieces[b] = { ...other, at: stay(plus(other.at, shift), radii[b]!) };
      }
      b++;
    }
  }
}

const count = (pieces: readonly Piece[], seat: number) => pieces.filter((p) => seatOf(p) === seat).length;

/** `worth` of a piece flies off as one of its own. Changes the list, as the next two do. */
function part(pieces: Piece[], n: number, worth: number, way: Spot) {
  const piece = pieces[n]!, first = seatOf(piece) * PIECES;
  let id = first;
  while (id < first + PIECES && pieces.some((p) => p.id === id)) id++;
  if (id === first + PIECES) id = first;
  const apart = APART_MS + Math.min(50_000, int((piece.worth * 1000) / STAKE));
  pieces[n] = { ...piece, worth: piece.worth - worth, apart };
  pieces.push({ id, at: piece.at, worth, lunge: way, lunges: LUNGE_MS, apart });
}

export function split(pieces: Piece[], of: number, target: Spot) {
  let has = count(pieces, of);
  for (let n = 0, all = pieces.length; n < all; n++) {
    const piece = pieces[n]!;
    if (seatOf(piece) !== of || piece.worth < 2 * LEAST || has >= PIECES) continue;
    part(pieces, n, int(piece.worth / 2), along(between(piece.at, target), LUNGE + radius(piece.worth)));
    has++;
  }
}

/** Gives the shots, `room` of them at most. */
export function shoot(pieces: Piece[], of: number, target: Spot, room: number): Shot[] {
  const shots: Shot[] = [];
  for (const [n, piece] of pieces.entries()) {
    if (seatOf(piece) !== of || piece.worth < LEAST + SHOT || shots.length >= room) continue;
    const way = between(piece.at, target);
    pieces[n] = { ...piece, worth: piece.worth - SHOT };
    shots.push({ from: plus(piece.at, along(way, radius(piece.worth))), way: along(way, FLIGHT), worth: SHOT, left: FLIGHT_MS });
  }
  return shots;
}

const MASK = (1n << 64n) - 1n;

export class Arena {
  random: bigint;
  pool = 0;
  leaks = 0;
  lives: Life[] = Array.from({ length: SEATS }, () => ({ splits: 0, shots: 0, safe: 0 }));
  pieces: Piece[] = [];
  viruses: Virus[] = [];
  shots: Shot[] = [];
  dots: Dot[] = Array.from({ length: DOTS }, () => ({ at: NOWHERE, worth: 0 }));
  /** Told of every dot that changed. */
  changed?: (n: number, dot: Dot) => void;

  constructor(random: bigint) {
    this.random = random | 1n;
    while (this.viruses.length < VIRUSES) this.#addVirus();
  }

  roll(most: number) {
    let r = this.random;
    r ^= (r << 13n) & MASK;
    r ^= r >> 7n;
    r ^= (r << 17n) & MASK;
    this.random = r;
    return Number((r >> 32n) % BigInt(most));
  }

  #anywhere(side: number): Spot {
    const wide = int((side * 1182) / 1024);
    for (;;) {
      const at = { x: this.roll(2 * wide) - wide, y: this.roll(2 * side) - side };
      const there = inside(at, side);
      if (there.x === at.x && there.y === at.y) return at;
    }
  }

  #apart(side: number): Spot {
    let best: [Spot, number] = [NOWHERE, Number.NEGATIVE_INFINITY];
    for (let i = 0; i < 6; i++) {
      const at = this.#anywhere(side);
      const near = this.pieces.length ? this.pieces.reduce((near, p) => Math.min(near, square(p.at, at)), Infinity) : 0;
      if (near > best[1]) best = [at, near];
    }
    return best[0];
  }

  #quiet(side: number): Spot {
    let best: [Spot, number] = [NOWHERE, Number.NEGATIVE_INFINITY];
    for (let i = 0; i < PLACES; i++) {
      const at = this.#anywhere(side);
      let near = 2 ** 31 - 1;
      for (const p of this.pieces) if (p.worth >= STAKE) near = Math.min(near, root(square(p.at, at)) - 2 * radius(p.worth));
      if (near > best[1]) best = [at, near];
    }
    return best[0];
  }

  #addVirus() {
    this.viruses.push({ at: this.#apart(int((ARENA * 7) / 8)), worth: 0, hits: 0, lunge: NOWHERE, lunges: 0 });
  }

  /** All the money there is. */
  money() {
    return [...this.pieces, ...this.viruses, ...this.shots, ...this.dots].reduce((sum, one) => sum + one.worth, this.pool);
  }

  /** The seats of those who can neither eat nor be eaten yet. */
  safe() {
    return new Set(this.lives.flatMap(({ safe }, n) => (safe ? [n] : [])));
  }

  worths() {
    const worths = Array<number>(SEATS).fill(0);
    for (const p of this.pieces) worths[seatOf(p)]! += p.worth;
    return worths;
  }

  enter(seat: number, side: number, stake = STAKE) {
    const at = this.#quiet(int((side * 7) / 8));
    this.pool += stake / 5;
    this.lives[seat] = { splits: 0, shots: 0, safe: SAFE_MS };
    this.pieces.push({ id: seat * PIECES, at, worth: stake - stake / 5, lunge: NOWHERE, lunges: 0, apart: 0 });
  }

  #set(n: number, dot: Dot) {
    this.dots[n] = dot;
    this.changed?.(n, dot);
  }

  #drop(at: Spot, worth: number) {
    const n = this.dots.findIndex((dot) => !dot.worth);
    if (n < 0 || !worth || worth > 0xffffffff) this.pool += worth;
    else this.#set(n, { at, worth });
  }

  /** Lets `ms` go by. `wishes` are by seat, and `side` is how far the arena reaches now. */
  step(wishes: readonly Wish[], ms: number, side: number): Out[] {
    const middle = middles(this.pieces), targets = middle.map((at, n) => plus(at, wishes[n]!.aim));
    for (let n = 0; n < SEATS; n++) {
      const wish = wishes[n]!, life = this.lives[n]!;
      // One of each in a step, and the next in the next.
      const splits = Math.min(wish.splits, life.splits + 1), shots = Math.min(wish.shots, life.shots + 1);
      if (life.splits < splits) split(this.pieces, n, targets[n]!);
      if (life.shots < shots) this.shots.push(...shoot(this.pieces, n, targets[n]!, SHOTS - this.shots.length));
      const acts = life.splits < splits || life.shots < shots || wish.leaves;
      const leaving = wish.leaves ? (life.leaving === undefined ? 0 : life.leaving + ms) : undefined;
      this.lives[n] = { splits, shots, safe: acts ? 0 : Math.max(0, life.safe - ms), leaving };
    }
    this.pieces = this.pieces.map((p) => gone(p, targets[seatOf(p)]!, ms, side));
    push(this.pieces, side);
    const outs = this.#eat();
    this.#fly(ms, side);
    this.#burst();
    this.#graze();
    this.#leak(ms);
    for (let n = 0; n < SEATS; n++) if ((this.lives[n]!.leaving ?? -1) >= LEAVE_MS) outs.push(...this.#take(n, "left"));
    this.#strew(side);
    return outs;
  }

  #eat(): Out[] {
    const outs: Out[] = [], lost = new Map<number, number>(), radii = this.pieces.map((p) => radius(p.worth));
    const order = this.pieces.map((_, n) => n).sort((a, b) => this.pieces[b]!.worth - this.pieces[a]!.worth);
    for (const [i, a] of order.entries()) {
      const one = this.pieces[a]!;
      if (!one.worth || this.lives[seatOf(one)]!.safe) continue;
      // By what it was when it began to eat, as in the contract.
      const was = one.worth;
      for (const b of order.slice(i + 1)) {
        const other = this.pieces[b]!, of = seatOf(other);
        if (!other.worth || of === seatOf(one) || this.lives[of]!.safe || !beats(was, other.worth)) continue;
        if (!covers(radii[a]!, radii[b]!, square(one.at, other.at))) continue;
        this.pieces[a] = { ...this.pieces[a]!, worth: this.pieces[a]!.worth + other.worth };
        this.pieces[b] = { ...other, worth: 0 };
        lost.set(of, (lost.get(of) ?? 0) + other.worth);
        if (!this.pieces.some((p) => p.worth && seatOf(p) === of)) outs.push({ seat: of, why: "eaten", by: seatOf(one), worth: lost.get(of)! });
      }
    }
    this.pieces = this.pieces.filter((p) => p.worth);
    return outs;
  }

  #fly(ms: number, side: number) {
    this.viruses = this.viruses.map((v) => {
      if (!v.lunges) return v;
      const lunges = Math.max(0, v.lunges - ms);
      return { ...v, lunges, at: inside(plus(v.at, lunged(v.lunge, LUNGE_MS, v.lunges, lunges)), side - VIRUS) };
    });
    const shots = this.shots;
    this.shots = [];
    for (const was of shots) {
      const shot = { ...was, left: Math.max(0, was.left - ms) };
      const at = shotAt(shot);
      const n = this.viruses.findIndex((v) => square(v.at, at) < VIRUS * VIRUS);
      if (n >= 0) {
        const old = this.viruses[n]!, virus = { ...old, worth: old.worth + shot.worth, hits: old.hits + 1 };
        this.viruses[n] = virus;
        if (virus.hits >= HITS && this.viruses.length < MOST_VIRUSES) {
          this.viruses[n] = { at: virus.at, worth: 0, hits: 0, lunge: NOWHERE, lunges: 0 };
          this.viruses.push({ at: virus.at, worth: virus.worth, hits: 0, lunge: along(shot.way, THROW), lunges: LUNGE_MS });
        }
      } else if (shot.left) this.shots.push(shot);
      else this.#drop(inside(at, side), shot.worth);
    }
  }

  #burst() {
    for (let n = 0, all = this.pieces.length; n < all; n++) {
      const piece = this.pieces[n]!, r = radius(piece.worth);
      if (r * 10 < VIRUS * 11) continue;
      const v = this.viruses.findIndex((v) => covers(r, VIRUS, square(v.at, piece.at)));
      if (v < 0) continue;
      const virus = this.viruses[v]!, last = this.viruses.pop()!;
      if (v < this.viruses.length) this.viruses[v] = last;
      const more = PIECES - count(this.pieces, seatOf(piece));
      for (let i = 0; i < more; i++) {
        const [x, y] = ROUND[(int((i * 8) / more) + n) % 8]!, far = LUNGE + r;
        part(this.pieces, n, int(piece.worth / (more + 1)), { x: int((x * far) / 1024), y: int((y * far) / 1024) });
      }
      this.#drop(virus.at, virus.worth);
    }
    while (this.viruses.length < VIRUSES) this.#addVirus();
  }

  #graze() {
    for (const [i, p] of this.pieces.entries()) {
      const reach = radius(p.worth);
      let worth = p.worth;
      for (const [n, dot] of this.dots.entries()) {
        if (!dot.worth || Math.abs(dot.at.x - p.at.x) > reach || square(dot.at, p.at) >= reach * reach) continue;
        worth += dot.worth;
        this.#set(n, { at: NOWHERE, worth: 0 });
      }
      if (worth !== p.worth) this.pieces[i] = { ...p, worth };
    }
  }

  #leak(ms: number) {
    this.leaks += ms;
    if (this.leaks < LEAK_MS) return;
    this.leaks = 0;
    for (const [n, whole] of this.pieces.entries()) {
      // A little of every one goes back to the ground, wherever that may be.
      const faded = int(Math.max(0, whole.worth - LEAST) / FADE), piece = { ...whole, worth: whole.worth - faded };
      this.pool += faded;
      this.pieces[n] = piece;
      const lost = int(Math.max(0, piece.worth - LEAK_FROM) / LEAK);
      if (lost < DOT / 10) continue;
      this.pieces[n] = { ...piece, worth: piece.worth - lost };
      const far = int((radius(piece.worth) * 9) / 8), [x, y] = ROUND[this.roll(8)]!;
      this.#drop(inside(plus(piece.at, { x: int((x * far) / 1024), y: int((y * far) / 1024) }), ARENA), lost);
    }
  }

  #take(of: number, why: "left" | "over"): Out[] {
    const worth = this.worths()[of]!;
    this.pieces = this.pieces.filter((p) => seatOf(p) !== of);
    this.lives[of] = { splits: 0, shots: 0, safe: 0 };
    return worth ? [{ seat: of, why, by: 0, worth }] : [];
  }

  #strew(side: number) {
    if (this.pool < DOT || this.dots.filter((dot) => dot.worth).length >= STREWN) return;
    const n = this.dots.findIndex((dot) => !dot.worth);
    if (n < 0) return;
    const worth = Math.max(DOT, Math.min(5 * DOT, int(this.pool / 50)));
    this.pool -= worth;
    this.#set(n, { at: this.#anywhere(side), worth });
  }

  /** Ends a round: everyone is out with what they are worth, and all that lies about goes back to the pool. */
  finish(): Out[] {
    const outs = this.lives.flatMap((_, n) => this.#take(n, "over"));
    for (const [n, dot] of this.dots.entries()) {
      this.pool += dot.worth;
      this.#set(n, { at: NOWHERE, worth: 0 });
    }
    for (const one of [...this.shots, ...this.viruses]) this.pool += one.worth;
    this.shots = [];
    this.viruses = [];
    while (this.viruses.length < VIRUSES) this.#addVirus();
    return outs;
  }
}

/** Where a shot is, `left` milliseconds before it lands. */
export const shotAt = ({ from, way, left }: Pick<Shot, "from" | "way" | "left">) => plus(from, lunged(way, FLIGHT_MS, FLIGHT_MS, left));
