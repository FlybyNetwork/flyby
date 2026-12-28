// What a page shows of the arena in a frame. The player's own pieces are where the session will have them once it hears
// of what they do now; everyone else is between two steps that the page knows.

import type { Frame, Seen } from "./game.ts";
import {
  ARENA, BEAT_MS, between, type Dot, DOTS, gone, length, LUNGE_MS, lunged, middles, type Piece, plus, push, radius, seatOf, type Shot, SHOTS, shoot, shotAt, split, type Spot, STILL, type Wish,
} from "./rules.ts";

/** How long it takes until most of a wrong guess is made good. */
const MENDS_MS = 140;
/** Steps that wait to be drawn: far more than ever do on a page that is seen. */
const KEPT = 40;
/** How long a cell takes to get to its new size. */
const GROWS_MS = 110;
/** How long what was eaten is still seen, on its way into who ate it. */
export const SWALLOWED_MS = 130;

export interface Shown {
  id: number;
  seat: number;
  at: Spot;
  /** As it is drawn, which follows its worth. */
  radius: number;
  worth: number;
  safe: boolean;
  leaving?: number;
}
export interface Swallowed { at: Spot; radius: number; by?: number; seat?: number; part: number }
export interface Scene {
  pieces: Shown[];
  viruses: { at: Spot; hits: number }[];
  shots: Spot[];
  dots: { at: Spot; worth: number }[];
  swallowed: Swallowed[];
}

const mix = (a: Spot, b: Spot, part: number): Spot => ({ x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part });

interface Sent { call: number; at: number; wish: Wish }

export class Sight {
  /** The seat of whoever plays on this page. */
  seat: number | undefined;
  /** The player's cell has come over a dot. */
  onBite?: (dot: Dot) => void;
  /** How long a call takes until the session has it, by the quickest of late. */
  up = 40;
  #ups: number[] = [];
  #sent: Sent[] = [{ call: 0, at: Number.NEGATIVE_INFINITY, wish: STILL }];
  #acked = 0;
  /** The seat that the player just left, and up to when its cell was theirs. */
  #over?: { seat: number; until: number };
  #own = new Map<number, Spot>();
  #sizes = new Map<number, number>();
  #frames: Frame[] = [];
  #dots: Dot[] = Array.from({ length: DOTS }, () => ({ at: { x: 0, y: 0 }, worth: 0 }));
  /** Dots that the player's own pieces are on, until the session says so too. */
  #bitten = new Map<number, number>();
  #gone: (Omit<Swallowed, "part"> & { since: number })[] = [];
  /** Own shots from the press on. */
  #fired: { shot: Shot; at: number }[] = [];
  /** When a piece last ate another, and how much bigger that made it. */
  #meals = new Map<number, { at: number; part: number }>();
  #behind = 100;
  #drawn = 0;
  #last: Shown[] = [];

  /** The player's wish of now, which counts from now on. `call` is the number it is sent with. */
  wish(call: number, wish: Wish, now: number) {
    const last = this.#sent.at(-1)!;
    if (wish.shots > last.wish.shots && this.seat !== undefined) {
      const pieces = this.#last.filter((p) => p.seat === this.seat).map((p) => ({ ...p, lunge: { x: 0, y: 0 }, lunges: 0, apart: 0 }));
      const middle = middles(pieces)[this.seat]!;
      const target = { x: middle.x + wish.aim.x, y: middle.y + wish.aim.y };
      for (const shot of shoot(pieces, this.seat, target, SHOTS)) this.#fired.push({ shot, at: now });
    }
    if (last.call === call) Object.assign(last, { wish, at: now });
    else this.#sent.push({ call, at: now, wish });
  }

  /** The player's life in `seat` goes on from its last call. */
  begin(seat: number | undefined, call = 0, wish = STILL) {
    this.seat = seat;
    this.#over = undefined;
    this.#sent = [{ call, at: Number.NEGATIVE_INFINITY, wish }];
    this.#acked = call;
    this.#own.clear();
    this.#bitten.clear();
    this.#fired = [];
  }

  /** The player is out. Their cell was drawn ahead of the others, who are still on their way there. */
  end() {
    const seat = this.seat, until = this.#frames.at(-1)?.time;
    this.begin(undefined);
    if (seat !== undefined && until !== undefined) this.#over = { seat, until };
  }

  /** Everything is read anew. */
  reset(dots: readonly Dot[]) {
    this.#frames = [];
    this.#dots = Array.from({ length: DOTS }, (_, n) => dots[n] ?? { at: { x: 0, y: 0 }, worth: 0 });
    this.#bitten.clear();
  }

  #lay({ dots }: Frame) {
    for (const [n, dot] of dots) this.#dots[n] = dot;
  }

  /** A step has come. `ahead` is how far the session's clock is ahead of the page's. */
  step(frame: Frame, ahead: number) {
    // The first is shown at once. The dots of each later one change when the page comes to it.
    if (!this.#frames.length) this.#lay(frame);
    this.#frames.push(frame);
    // A hidden page draws nothing, and what it missed is not shown later.
    if (this.#frames.length > KEPT) {
      this.#frames.shift();
      this.#lay(this.#frames[0]!);
    }
    const byte = this.seat === undefined ? undefined : frame.players.get(this.seat)?.call;
    if (byte === undefined) return;
    const acked = this.#sent.findLast(({ call }) => (call & 255) === byte);
    if (!acked || acked.call <= this.#acked) return;
    this.#acked = acked.call;
    this.#ups.push(frame.time - ahead - acked.at);
    if (this.#ups.length > 24) this.#ups.shift();
    // A step comes up to a beat after the call did.
    const quick = [...this.#ups].sort((a, b) => a - b)[Math.floor(this.#ups.length / 6)]!;
    this.up = Math.min(1000, Math.max(0, quick));
    this.#sent = this.#sent.filter(({ call }) => call >= acked.call);
  }

  /** Where the player's own pieces will be when the session hears of now. */
  #guess(frame: Frame, now: number, ahead: number, side: number): Piece[] {
    const seat = this.seat!;
    let pieces: Piece[] = [...frame.pieces.values()].filter((p) => seatOf(p) === seat).map((p) => {
      const lunge = frame.lunges.get(p.id);
      return { id: p.id, at: p.at, worth: p.worth, lunge: lunge?.way ?? { x: 0, y: 0 }, lunges: lunge?.left ?? 0, apart: p.joins ? 0 : 60_000 };
    });
    if (!pieces.length) return pieces;
    // What the session knew at that step.
    const [done] = this.#sent;
    let { splits } = done!.wish;
    const from = frame.time - ahead - this.up, steps = Math.min(40, Math.ceil((now - from) / BEAT_MS));
    for (let i = 1; i <= steps; i++) {
      const until = Math.min(now, from + i * BEAT_MS), ms = Math.round(until - (from + (i - 1) * BEAT_MS));
      const heard = this.#sent.findLast(({ at }) => at <= until) ?? done!, [middle] = [middles(pieces)[seat]!];
      const target = { x: Math.round(middle.x + heard.wish.aim.x), y: Math.round(middle.y + heard.wish.aim.y) };
      if (heard.wish.splits > splits) split(pieces, seat, target), splits++;
      pieces = pieces.map((p) => gone(p, target, ms, side));
      push(pieces, side);
    }
    return pieces;
  }

  /** What there is to see at `now` on the page's clock. `late` is by how much steps have come late, and `side` how far the arena reaches. */
  scene(now: number, ahead: number, late: number, side = ARENA): Scene {
    const passed = Math.min(100, Math.max(0, now - this.#drawn));
    this.#drawn = now;
    const wanted = Math.min(260, Math.max(BEAT_MS + 16, BEAT_MS + 10 + 1.2 * late));
    this.#behind += (wanted - this.#behind) * (1 - Math.exp(-passed / 1500));
    const then = now + ahead - this.#behind, frames = this.#frames;
    while (frames.length > 1 && frames[1]!.time <= then) this.#pass(frames.shift()!, frames[0]!, now);
    const [one, next = one] = frames;
    if (!one || !next) return { pieces: [], viruses: [], shots: [], dots: this.#dots.filter((dot) => dot.worth), swallowed: [] };
    const part = next === one ? 1 : Math.min(1, Math.max(0, (then - one.time) / (next.time - one.time)));
    const latest = frames.at(-1)!;

    const pieces: Shown[] = [];
    for (const p of next.pieces.values()) {
      if (seatOf(p) === this.seat || (seatOf(p) === this.#over?.seat && next.time <= this.#over.until)) continue;
      const from = one.pieces.get(p.id) ?? parent(one, p);
      // Another life in the same seat begins elsewhere.
      const jumps = !from || length(between(from.at, p.at)) > 16 * 400;
      pieces.push(this.#show(p, jumps ? p.at : mix(from.at, p.at, part), next, passed));
    }
    if (this.seat !== undefined && latest.players.has(this.seat)) {
      const guessed = this.#guess(latest, now, ahead, side), wish = this.#sent.at(-1)!.wish;
      const known = new Set(guessed.map((p) => p.id));
      for (const id of this.#own.keys()) if (!known.has(id)) this.#own.delete(id);
      const middle = middles(guessed)[this.seat]!, target = { x: middle.x + wish.aim.x, y: middle.y + wish.aim.y };
      for (const p of guessed) {
        const was = this.#own.get(p.id);
        let at = p.at;
        if (was && length(between(was, p.at)) < 16 * 400) {
          // On at once by the wish of now, and by and by to where the session will have it.
          const on = gone({ ...p, at: was, lunges: 0 }, target, passed, side).at;
          const flown = p.lunges ? lunged(p.lunge, LUNGE_MS, Math.min(LUNGE_MS, p.lunges + passed), p.lunges) : { x: 0, y: 0 };
          at = mix(plus(on, flown), p.at, 1 - Math.exp(-passed / (p.lunges ? MENDS_MS : MENDS_MS)));
        }
        this.#own.set(p.id, at);
        pieces.push(this.#show({ ...p, joins: !p.apart }, at, latest, passed));
      }
    }
    const isShown = new Set(pieces.map((p) => p.id));
    for (const id of this.#sizes.keys()) if (!isShown.has(id)) this.#sizes.delete(id), this.#meals.delete(id);
    this.#last = pieces;
    pieces.sort((a, b) => a.worth - b.worth);
    return {
      pieces,
      viruses: next.viruses.map((v) => {
        const from = one.viruses.reduce<Spot | undefined>((best, o) => (!best || length(between(o.at, v.at)) < length(between(best, v.at)) ? o.at : best), undefined);
        return { hits: v.hits, at: from && length(between(from, v.at)) < 16 * 160 ? mix(from, v.at, part) : v.at };
      }),
      shots: this.#shots(next, then, now),
      dots: this.#bite(now),
      swallowed: this.#swallowed(now),
    };
  }

  #show(p: Seen, at: Spot, frame: Frame, passed: number): Shown {
    const seat = seatOf(p), r = radius(p.worth), was = this.#sizes.get(p.id) ?? r;
    const size = was + (r - was) * (1 - Math.exp(-passed / GROWS_MS)), player = frame.players.get(seat);
    this.#sizes.set(p.id, size);
    const meal = this.#meals.get(p.id), since = meal ? this.#drawn - meal.at : 1000;
    // It gives a little, twice, and is still.
    const gives = meal && since < 500 ? 1 + meal.part * Math.exp(-since / 110) * Math.sin(since / 38) : 1;
    return { id: p.id, seat, at, radius: size * gives, worth: p.worth, safe: !!player?.safe, leaving: player?.leaving };
  }

  /** From one step to the next, for all but the player's own pieces. */
  #pass(was: Frame, now: Frame, at: number) {
    for (const p of was.pieces.values()) {
      if (now.pieces.has(p.id)) continue;
      const big = [...now.pieces.values()].filter((o) => o.worth > p.worth && length(between(o.at, p.at)) < radius(o.worth) + radius(p.worth));
      const by = big.sort((a, b) => length(between(a.at, p.at)) - length(between(b.at, p.at)))[0];
      this.#gone.push({ at: p.at, radius: radius(p.worth), seat: seatOf(p), by: by?.id, since: at });
      if (by) this.#meals.set(by.id, { at, part: Math.min(0.12, (0.3 * p.worth) / by.worth) });
    }
    for (const [n, dot] of now.dots) {
      const old = this.#dots[n]!;
      this.#dots[n] = dot;
      const isOwn = this.#bitten.delete(n);
      if (!dot.worth && old.worth && !isOwn) this.#gone.push({ at: old.at, radius: 0, by: this.#eater(old.at), since: at });
    }
  }

  #eater(at: Spot) {
    return this.#last.find((p) => length(between(p.at, at)) < p.radius + 16 * 24)?.id;
  }

  /** The dots, without those that the player's own pieces are on. */
  #bite(now: number) {
    const mine = this.#last.filter((p) => p.seat === this.seat);
    const dots: Dot[] = [];
    for (const [n, dot] of this.#dots.entries()) {
      if (!dot.worth) continue;
      const since = this.#bitten.get(n), by = mine.find((p) => length(between(p.at, dot.at)) < p.radius);
      if (since !== undefined) {
        // If the session did not see it so, it comes back.
        if (now - since < this.up + this.#behind + 250) continue;
        if (!by) this.#bitten.delete(n);
        dots.push(dot);
      } else if (by) {
        this.#bitten.set(n, now);
        this.onBite?.(dot);
        this.#gone.push({ at: dot.at, radius: 0, by: by.id, since: now });
      } else dots.push(dot);
    }
    return dots;
  }

  #swallowed(now: number): Swallowed[] {
    this.#gone = this.#gone.filter(({ since }) => now - since < SWALLOWED_MS);
    return this.#gone.map(({ since, ...one }) => {
      const part = (now - since) / SWALLOWED_MS, by = this.#last.find((p) => p.id === one.by);
      return { ...one, at: by ? mix(one.at, by.at, part * part) : one.at, part };
    });
  }

  #shots(frame: Frame, then: number, now: number): Spot[] {
    this.#fired = this.#fired.filter(({ shot, at }) => now - at < shot.left + 2 * this.up + this.#behind + 100);
    const own = this.#fired.map(({ shot, at }) => shotAt({ ...shot, left: Math.max(0, shot.left - (now - at)) }));
    const others = frame.shots.flatMap((s) => {
      const isOwn = this.#fired.some(({ shot }) => length(between(shot.from, s.from)) < 16 * 90 && length(between(shot.way, s.way)) < 16 * 90);
      const left = s.left + frame.time - then;
      return isOwn || left > 400 ? [] : [shotAt({ ...s, left })];
    });
    return [...own, ...others];
  }
}

/** Whom a new piece came off. */
function parent(frame: Frame, p: Seen) {
  let best: Seen | undefined;
  for (const o of frame.pieces.values()) {
    if (seatOf(o) === seatOf(p) && (!best || length(between(o.at, p.at)) < length(between(best.at, p.at)))) best = o;
  }
  return best;
}
