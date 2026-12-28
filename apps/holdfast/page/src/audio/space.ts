import type { Box, World } from "../sim/types.ts";
import { SEA } from "../sim/island.ts";
import { stepMuffle, type Muffle, type V3 } from "./steps.ts";

/** The listener's surroundings, each with its own short reverb. */
export const SPACES = ["inside", "between", "open", "sea"] as const;
export type Space = (typeof SPACES)[number];
/** How much of a gunshot or an impact goes to the surroundings' reverb, by space; the player's own shot sends OWN_SEND of it. */
// Each impulse carries one click's energy, so these are the reverb against the dry sound: -6, -12, -20 and -26 dB.
export const SEND: Record<Space, number> = { inside: 0.5, between: 0.25, open: 0.05, sea: 0.1 };
export const OWN_SEND = 0.5;
/** Each reverb, made in code: seconds to fall 60 dB, seconds before it starts, how bright its tail is (Hz). */
export interface Room {
  decay: number;
  pre: number;
  hz: number;
}
export const ROOMS: Record<Space, Room> = {
  inside: { decay: 0.45, pre: 0.003, hz: 5200 },
  between: { decay: 0.9, pre: 0.012, hz: 4000 },
  open: { decay: 0.5, pre: 0.03, hz: 2500 },
  sea: { decay: 0.8, pre: 0.04, hz: 2800 },
};
/** The long outdoor tail far gunfire rolls into, wherever the listener stands. */
export const FAR_TAIL: Room = { decay: 2.4, pre: 0.06, hz: 1600 };
export const FAR_SEND = 0.45;
/** A shot's share in the far tail by metres: none within 20 m, all of FAR_SEND from 150 m. */
export const farSend = (metres: number) => FAR_SEND * Math.min(1, Math.max(0, (metres - 20) / 130));

/** Ray checks a frame, every source's and the surroundings' together. */
export const RAYS = 6;
/** Any wall muffles at least this much (0 clear, 1 fully); each metre of solid in the way adds 1 / THICK, so a
 *  building's two walls stay near a thin wall's. */
export const WALL = 0.55;
const THICK = 10;
/** A thin wall's low-pass corner, and the thickest's corner and level: a shot through cover keeps its
 *  crack. A thin wall's corner is above a hill's, but it has two stages to the hill's one. */
export const THIN_HZ = 6000,
  THICK_HZ = 3000,
  THICK_GAIN = 0.6;
/** Where the game's biquad stages are 3 dB down, as a multiple of their corner: two flat (Butterworth) stages at one
 *  corner, and one stage at Web Audio's default Q (1 dB). A detour's corner is read as one such stage. */
const PAIR = (Math.SQRT2 - 1) ** 0.25,
  ONE = Math.sqrt((2 - 10 ** -0.1 + Math.sqrt((2 - 10 ** -0.1) ** 2 + 4)) / 2);
/** Land muffles by how high it rises over the line, LAND at RISE metres and never more: sound bends over a hill, so a
 *  far shot past one keeps its crack with less top (about 4.3 kHz), and a rise the line barely grazes hardly dulls it. */
export const LAND = 0.3,
  RISE = 4;
/** A thin wall's level: a hill's at LAND, as a wall may not leave a sound louder than land does. */
const THIN_GAIN = 1 - 0.75 * LAND;
/** Cover standing more than TALL metres over (or beside) the line on the way the sound bends muffles it at least as land
 *  rising that much less: a screen that breaks the line of sight loses about 5 dB however far back both stand
 *  (Maekawa, ISO 9613-2's 10 log10(3 + 20 N) at grazing), while the high-only cut the detour gives fades with distance.
 *  The metre's margin keeps low cover a player hides behind light. */
const TALL = 1;
const shadow = (high: number) => LAND * Math.min(1, Math.max(0, high - TALL) / RISE);
/** A hollow box (a closed container, a crate) is two skins this thick to a sound, not its whole width. */
const SKIN = 0.1;
/** Boxes overlapping by more than this each way (metres) are one piece; ones that only touch are two (rules OVERLAP). */
const OVERLAP = 1e-6;
/** How fast a body's muffling follows a change (seconds), how far it moves before it is checked again (metres), how
 *  old a check may be while it keeps sounding, and when an unheard source is forgotten. */
const EASE = 0.12,
  MOVED = 2,
  STALE = 0.3,
  FORGET = 3;
/** A check within this many metres of a one-shot sound's point stands for it. */
const NEAR = 0.5;
/** A sliver of a box this thin (metres) at the sound's end of the line is the face it struck, not a wall between. */
const EDGE = 0.005;
/** A way bent over or round a box clears its edge by this much (metres), so the way's own check does not graze it. */
const CLEAR = 0.02;
/** A sound point within CLEAR of a box, or this far inside it (metres), is on its face (a bullet's strike): it is heard
 *  from CLEAR / 2 off the nearest face, so its way round is found and its muffle does not jump with a centimetre. */
const FACE = 0.05;
/** Boxes on a line within this many metres of each other along it are one obstacle a sound bends past at once. */
export const GAP = 1;
/** Sound bends over and round what blocks the line, losing more of its top the longer the detour (a thin screen,
 *  Maekawa): the low-pass corner is where the Fresnel number 2 · detour / wavelength reaches FRESNEL, about 17 dB past
 *  grazing; the level follows the corner on muffleOf's curve, and never below the line through the cover. */
const FRESNEL = 8;
const SPEED = 343;
export const cornerOf = (detour: number) => (FRESNEL * SPEED) / (2 * Math.max(0, detour));
/** The detour (metres) whose corner, as one stage, is as dark as the thickest wall, past which more changes nothing. */
export const DEEP = (FRESNEL * SPEED * ONE) / (2 * THICK_HZ * PAIR);
/** Legs (each one ray's walk) one group's detour may check, and one check all told: a group past its own LEGS is heard
 *  as through it, one past the check's as the largest walked group, and the groups already worked out keep theirs. */
export const LEGS = 16,
  CHECK_LEGS = 24;
const apart = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** The surroundings' crossfade, in seconds. */
const XFADE = 0.4;
const ROUND = 8,
  REACH = 30,
  ROOF = 10;

/** Web Audio's lowpass Q in dB: its default, and flat (Butterworth). */
const PEAK = 1;
export const FLAT = 20 * Math.log10(Math.SQRT1_2);
/** A lowpass stage's power at `hz`, its corner at `corner` and its Q `q` dB (the analogue response). */
const power = (hz: number, corner: number, q: number) => {
  const u = (hz / corner) ** 2;
  return 1 / ((1 - u) ** 2 + u / 10 ** (q / 10));
};
/** Where `gain` (falling with hz) first reaches half power, between lo and hi Hz. */
const halfway = (gain: (hz: number) => number, lo: number, hi: number) => {
  for (let i = 0; i < 50; i++) {
    const mid = Math.sqrt(lo * hi);
    if (gain(mid) > 0.5) lo = mid;
    else hi = mid;
  }
  return Math.sqrt(lo * hi);
};
const hill = (a: number) => ({ gain: 1 - 0.75 * a, hz: 20000 * 0.125 ** Math.sqrt(a / WALL) });
/** The filters `f` of the way from LAND to WALL with the first stage's corner at `hz`: its Q eases from PEAK to FLAT
 *  and a second flat stage's corner falls from the top of hearing to the first's. */
const pair = (f: number, hz: number) => ({ q: PEAK + (FLAT - PEAK) * f, top: hz * (20000 / hz) ** (1 - f) });
const pairGain = (f: number, hz: number) => {
  const p = pair(f, hz);
  return (at: number) => power(at, hz, p.q) * power(at, p.top, FLAT);
};
/** The 3 dB point at LAND (the hill's one stage) and at a thin wall (two flat stages). */
const EDGE_LAND = hill(LAND).hz * ONE,
  EDGE_THIN = THIN_HZ * PAIR;
/** The first corner `f` of the way from LAND to WALL that puts the pair's 3 dB point evenly in octaves from the hill's
 *  to a thin wall's, so a little more cover is never lighter though the first corner rises. */
const firstAt = (f: number) => {
  const edge = EDGE_LAND * (EDGE_THIN / EDGE_LAND) ** f;
  return halfway((hz) => 1 - pairGain(f, hz)(edge), edge / 4, 20000);
};

/** The level and the first low-pass corner of a sound muffled by `amount` (0 to 1). Up to LAND the hills'
 *  curve; from there to a thin wall the level held and a second stage coming in (stagesOf), darker all the way;
 *  to the thickest, the level straight and the corner evenly in octaves. */
export const muffleOf = (amount: number) => {
  if (amount <= LAND) return hill(amount);
  if (amount < WALL) return { gain: THIN_GAIN, hz: firstAt((amount - LAND) / (WALL - LAND)) };
  const f = Math.min(1, (amount - WALL) / (1 - WALL));
  return { gain: THIN_GAIN + (THICK_GAIN - THIN_GAIN) * f, hz: THIN_HZ * (THICK_HZ / THIN_HZ) ** f };
};
/** Past LAND, the first stage's Q (dB) and a second flat stage's corner; none up to LAND. */
export const stagesOf = (amount: number): { q: number; top: number } | null => {
  if (amount <= LAND) return null;
  const f = Math.min(1, (amount - LAND) / (WALL - LAND));
  return pair(f, muffleOf(amount).hz);
};
/** The amount whose muffle is as dark (its 3 dB point) as one stage at `hz` (a detour's corner): the hill's one stage
 *  up to LAND, evenly in octaves to a thin wall's two, then the thickest's; 0 at 20 kHz and above, 1 at the thickest. */
export const amountAt = (hz: number) => {
  if (hz >= 20000) return 0;
  const dark = hz * ONE;
  if (dark >= EDGE_LAND) return WALL * (Math.log(hz / 20000) / Math.log(0.125)) ** 2;
  if (dark >= EDGE_THIN) return LAND + (WALL - LAND) * (Math.log(dark / EDGE_LAND) / Math.log(EDGE_THIN / EDGE_LAND));
  return Math.min(1, WALL + (1 - WALL) * (Math.log(dark / EDGE_THIN) / Math.log(THICK_HZ / THIN_HZ)));
};
/** How much a path through `metres` of solid (`blocked` when anything is), with a way over or round it `detour` metres
 *  longer and muffled at least `floor` (Solids.detour), and under land `rise` metres high is muffled. */
export const amountOf = (metres: number, blocked: boolean, rise = 0, detour = Infinity, floor = 0) =>
  Math.min(
    1,
    (blocked ? Math.min(WALL + metres / THICK, Math.max(floor, amountAt(cornerOf(detour)))) : 0) +
      LAND * Math.min(1, Math.max(0, rise) / RISE),
  );
/** A line's detour past what stands on it (metres), the least it is muffled however short that is, and the legs walked. */
interface Bend {
  metres: number;
  floor: number;
  legs: number;
}

type P = [number, number];
const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
/** The convex hull of `p`'s points in the order given, keeping each turn one way: the half of it above the line from
 *  the first to the last when they run left to right. Indices into p. */
function half(p: readonly P[], order: readonly number[]): number[] {
  const h: number[] = [];
  for (const i of order) {
    while (h.length >= 2 && cross(p[h[h.length - 2]], p[h[h.length - 1]], p[i]) <= 0) h.pop();
    h.push(i);
  }
  return h;
}
/** The two ways round `p` from its point 0 to its point 1, taut along its convex hull; none when either is inside it. */
function ways(p: readonly P[]): P[][] {
  const order = p.map((_, i) => i).sort((i, k) => p[i][0] - p[k][0] || p[i][1] - p[k][1]);
  const lo = half(p, order),
    ring = [...lo.slice(0, -1), ...half(p, order.reverse()).slice(0, -1)];
  const e = ring.indexOf(0),
    s = ring.indexOf(1),
    n = ring.length;
  if (e < 0 || s < 0) return [];
  const way = (step: number) => {
    const out: P[] = [];
    for (let i = e; ; i = (i + step + n) % n) {
      out.push(p[ring[i]]);
      if (i === s) return out;
    }
  };
  return [way(1), way(-1)];
}

/** The world's boxes on an 8 m grid across the ground, so a line looks only at the boxes it passes over. */
class Solids {
  private cells = new Map<number, number[]>();
  private seen: Uint32Array;
  private stamp = 0;
  /** The piece each hollow box belongs to, by rules ballistics.rs solid_of's rule: boxes of one material, each with its
   *  centre in a body-only box of that material, that overlap in a chain (a turned or round piece's cells); else itself. */
  private readonly piece: Int32Array;
  constructor(
    private readonly boxes: readonly Box[],
    skip: readonly number[] = [],
    readonly cell = 8,
  ) {
    this.seen = new Uint32Array(boxes.length);
    this.piece = Int32Array.from(boxes, (_, j) => j);
    const passed = new Set(skip),
      covers = new Map<number, number[]>();
    const file = (into: Map<number, number[]>, b: Box, j: number) => {
      for (let i = Math.floor(b.min[0] / cell); i <= Math.floor(b.max[0] / cell); i++)
        for (let k = Math.floor(b.min[2] / cell); k <= Math.floor(b.max[2] / cell); k++) {
          const key = this.key(i, k),
            list = into.get(key);
          if (list) list.push(j);
          else into.set(key, [j]);
        }
    };
    boxes.forEach((b, j) => file(passed.has(j) ? covers : this.cells, b, j));
    const inner = new Map<number, number[]>();
    boxes.forEach((b, j) => {
      if (!b.hollow || passed.has(j)) return;
      const c = [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2);
      if (
        covers
          .get(this.key(Math.floor(c[0] / cell), Math.floor(c[2] / cell)))
          ?.some(
            (i) => boxes[i].mat === b.mat && [0, 1, 2].every((k) => boxes[i].min[k] <= c[k] && c[k] <= boxes[i].max[k]),
          )
      )
        file(inner, b, j);
    });
    const root = (j: number) => {
      while (this.piece[j] !== j) j = this.piece[j] = this.piece[this.piece[j]];
      return j;
    };
    for (const list of inner.values())
      for (let x = 0; x < list.length; x++)
        for (let y = x + 1; y < list.length; y++) {
          const p = boxes[list[x]],
            q = boxes[list[y]];
          if (
            p.mat === q.mat &&
            [0, 1, 2].every((k) => Math.min(p.max[k], q.max[k]) - Math.max(p.min[k], q.min[k]) > OVERLAP)
          )
            this.piece[root(list[x])] = root(list[y]);
        }
    this.piece.forEach((_, j) => {
      this.piece[j] = root(j);
    });
    this.piece.forEach((p, j) => {
      if (p !== j) {
        const m = this.members.get(p);
        if (m) m.push(j);
        else this.members.set(p, [p, j]);
      }
    });
  }
  /** Each piece of more than one box, by its root: its boxes. */
  private readonly members = new Map<number, number[]>();
  /** Box j and the other boxes of its piece. */
  private whole(j: number): readonly number[] {
    return this.members.get(this.piece[j]) ?? [j];
  }
  private key(i: number, k: number) {
    return (i + 32768) * 65536 + (k + 32768);
  }

  /** Each box over the cells the line a to b crosses, once. */
  private walk(a: V3, b: V3, each: (j: number) => void): void {
    const s = this.cell,
      dx = b[0] - a[0],
      dz = b[2] - a[2],
      si = Math.sign(dx),
      sk = Math.sign(dz);
    let i = Math.floor(a[0] / s),
      k = Math.floor(a[2] / s);
    const i1 = Math.floor(b[0] / s),
      k1 = Math.floor(b[2] / s);
    let tx = si ? ((si > 0 ? i + 1 : i) * s - a[0]) / dx : Infinity,
      tz = sk ? ((sk > 0 ? k + 1 : k) * s - a[2]) / dz : Infinity;
    const ddx = si ? s / Math.abs(dx) : Infinity,
      ddz = sk ? s / Math.abs(dz) : Infinity;
    this.stamp++;
    for (let n = Math.abs(i1 - i) + Math.abs(k1 - k); n >= 0; n--) {
      const list = this.cells.get(this.key(i, k));
      if (list)
        for (const j of list)
          if (this.seen[j] !== this.stamp) {
            this.seen[j] = this.stamp;
            each(j);
          }
      if (tx < tz) {
        i += si;
        tx += ddx;
      } else {
        k += sk;
        tz += ddz;
      }
    }
  }

  /** The part of the line a to b inside box j, as fractions of it; null when it misses. */
  private span(j: number, a: V3, b: V3): [number, number] | null {
    const box = this.boxes[j];
    let near = 0,
      far = 1;
    for (let k = 0; k < 3; k++) {
      const d = b[k] - a[k];
      if (d === 0) {
        if (a[k] < box.min[k] || a[k] > box.max[k]) return null;
        continue;
      }
      const t0 = (box.min[k] - a[k]) / d,
        t1 = (box.max[k] - a[k]) / d;
      near = Math.max(near, Math.min(t0, t1));
      far = Math.min(far, Math.max(t0, t1));
      if (near > far) return null;
    }
    return [near, far];
  }

  /** Each box truly on the line a to b, with the part of the line inside it. */
  hits(a: V3, b: V3): { j: number; s: [number, number] }[] {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
      out: { j: number; s: [number, number] }[] = [];
    this.walk(a, b, (j) => {
      const s = this.span(j, a, b);
      if (s && s[1] - s[0] > 0 && !(s[1] >= 1 && (s[1] - s[0]) * len < EDGE)) out.push({ j, s });
    });
    return out;
  }

  /** Metres of solid on the line a to b (a hollow piece two skins, however many boxes make it), and whether anything at
   *  all is on it. */
  through(a: V3, b: V3, hit = this.hits(a, b)): { metres: number; blocked: boolean } {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
      spans: [number, number][] = [],
      pieces = new Map<number, [number, number]>();
    for (const { j, s } of hit) {
      if (!this.boxes[j].hollow) {
        spans.push(s);
        continue;
      }
      const p = this.piece[j],
        had = pieces.get(p);
      if (had) {
        had[0] = Math.min(had[0], s[0]);
        had[1] = Math.max(had[1], s[1]);
      } else pieces.set(p, [s[0], s[1]]);
    }
    spans.sort((p, q) => p[0] - q[0]);
    let solid = 0,
      end = 0,
      skins = 0;
    for (const [n, f] of spans) {
      if (f > end) {
        solid += f - Math.max(n, end);
        end = f;
      }
    }
    for (const [n, f] of pieces.values()) skins += (n > 0 ? SKIN : 0) + (f < 1 ? SKIN : 0);
    return { metres: solid * len + skins, blocked: spans.length > 0 || skins > 0 };
  }

  /** How many metres longer than the line a to b a sound bends to pass what stands on it: for each group of boxes on
   *  it (ones within GAP of each other along it), the shortest way over the whole of their tops (taut in the line's
   *  upright plane) or round either side (taut round their corners at its height) whose legs meet no box but another
   *  group's, summed; 0 when nothing stands on it, at least DEEP once the sum reaches it, Infinity when a group has no
   *  clear way (a slab over or under one end, a room shut round it). A group whose way is not found within LEGS, or
   *  past `cap` for the whole line, adds its own shortest way unchecked when nothing else stands near it and no way was
   *  found blocked, else is heard as through it. A way standing over TALL off
   *  the line floors it too (shadow). */
  detour(a: V3, b: V3, hit = this.hits(a, b), cap = CHECK_LEGS): Bend {
    const dx = b[0] - a[0],
      dy = b[1] - a[1],
      dz = b[2] - a[2],
      flat = Math.hypot(dx, dz),
      len = Math.hypot(flat, dy);
    if (!hit.length) return { metres: 0, floor: 0, legs: 0 };
    if (flat < 1e-6) return { metres: Infinity, floor: 0, legs: 0 };
    const ux = dx / flat,
      uz = dz / flat,
      rise = (s: number) => a[1] + dy * Math.min(1, Math.max(0, s / flat));
    const at = (s: number, y: number, o = 0): V3 => [a[0] + ux * s - uz * o, y, a[2] + uz * s + ux * o];
    const sorted = [...hit].sort((p, q) => p.s[0] - q.s[0]),
      on = new Set(hit.flatMap((h) => this.whole(h.j)));
    let total = 0,
      legs = 0,
      floor = 0;
    for (let i = 0; i < sorted.length && total < DEEP;) {
      const group = [sorted[i]];
      let end = sorted[i].s[1];
      for (i++; i < sorted.length && (sorted[i].s[0] - end) * len <= GAP; i++) {
        group.push(sorted[i]);
        end = Math.max(end, sorted[i].s[1]);
      }
      const mine = new Set(group.flatMap((h) => this.whole(h.j)));
      let spent = 0,
        out = false;
      // Another group's boxes are its own detour, counted apart; this group's must be passed whole.
      const clear = (w: V3[]) =>
        w.slice(1).every((q, k) => {
          if (spent >= LEGS || legs + spent >= cap) {
            out = true;
            return false;
          }
          spent++;
          return this.hits(w[k], q).every((h) => on.has(h.j) && !mine.has(h.j));
        });
      const tops: P[] = [
          [0, a[1]],
          [flat, b[1]],
        ],
        corners: P[] = [
          [0, 0],
          [flat, 0],
        ];
      for (const j of mine) {
        const { min, max } = this.boxes[j];
        // Where the line's upright plane crosses the box, its whole top, as far as the line runs.
        let near = -Infinity,
          far = Infinity;
        for (const [k, u] of [
          [0, ux],
          [2, uz],
        ] as const) {
          if (Math.abs(u) < 1e-12) {
            if (a[k] < min[k] - CLEAR || a[k] > max[k] + CLEAR) near = Infinity;
            continue;
          }
          const t0 = (min[k] - CLEAR - a[k]) / u,
            t1 = (max[k] + CLEAR - a[k]) / u;
          near = Math.max(near, Math.min(t0, t1));
          far = Math.min(far, Math.max(t0, t1));
        }
        if (near <= far)
          tops.push(
            [Math.min(flat, Math.max(0, near)), max[1] + CLEAR],
            [Math.min(flat, Math.max(0, far)), max[1] + CLEAR],
          );
        // Round the sides of every box of each piece met, so a round piece's cells off the line are gone round too.
        for (const x of [min[0] - CLEAR, max[0] + CLEAR])
          for (const z of [min[2] - CLEAR, max[2] + CLEAR]) {
            const rx = x - a[0],
              rz = z - a[2];
            corners.push([rx * ux + rz * uz, rz * ux - rx * uz]);
          }
      }
      // The upper hull, right to left, from the far end (1) to the ears (0).
      const mid = tops
        .map((_, k) => k)
        .slice(2)
        .sort((p, q) => tops[q][0] - tops[p][0] || tops[q][1] - tops[p][1]);
      const over = half(tops, [1, ...mid, 0]).reverse();
      // Each way with how far it stands off the line: over the top, above it; round a side, beside it.
      const tried = [
        {
          w: over.map((k) => at(tops[k][0], tops[k][1])),
          high: Math.max(...over.map((k) => tops[k][1] - rise(tops[k][0]))),
        },
        ...ways(corners).map((w) => ({
          w: w.map(([s, o]) => at(s, rise(s), o)),
          high: Math.max(...w.map(([, o]) => Math.abs(o))),
        })),
      ]
        .map((c) => ({ ...c, extra: c.w.slice(1).reduce((n, q, k) => n + apart(c.w[k], q), 0) - len }))
        .sort((p, q) => p.extra - q.extra);
      // The first way found clear, or the one the legs ran out on.
      const k = tried.findIndex(({ w }) => clear(w) || out);
      legs += spent;
      // Out of legs: its own shortest way, unchecked, only when none was found blocked and nothing off the line stands
      // within GAP of it to shut a way (a roof, a room's other walls); else heard through it.
      const way = k < 0 || (out && (k > 0 || !this.open(mine, on))) ? undefined : tried[k];
      if (way) {
        total += Math.max(0, way.extra);
        floor = Math.max(floor, shadow(way.high));
      } else total = Infinity;
    }
    return { metres: total, floor, legs };
  }

  /** Whether no box but those in `on` stands within GAP of the boxes `mine`. */
  private open(mine: ReadonlySet<number>, on: ReadonlySet<number>): boolean {
    const s = this.cell;
    for (const j of mine) {
      const { min, max } = this.boxes[j];
      for (let i = Math.floor((min[0] - GAP) / s); i <= Math.floor((max[0] + GAP) / s); i++)
        for (let k = Math.floor((min[2] - GAP) / s); k <= Math.floor((max[2] + GAP) / s); k++)
          for (const o of this.cells.get(this.key(i, k)) ?? [])
            if (
              !on.has(o) &&
              [0, 1, 2].every((n) => this.boxes[o].min[n] <= max[n] + GAP && min[n] - GAP <= this.boxes[o].max[n])
            )
              return false;
    }
    return true;
  }

  /** `p` moved CLEAR / 2 off the nearest face of each box it is within CLEAR of or FACE inside (a strike on its face). */
  outside(p: V3): V3 {
    const q: [number, number, number] = [p[0], p[1], p[2]],
      s = this.cell,
      r = CLEAR + FACE;
    this.stamp++;
    for (const i of [Math.floor((p[0] - r) / s), Math.floor((p[0] + r) / s)])
      for (const k of [Math.floor((p[2] - r) / s), Math.floor((p[2] + r) / s)]) {
        for (const j of this.cells.get(this.key(i, k)) ?? []) {
          if (this.seen[j] === this.stamp) continue;
          this.seen[j] = this.stamp;
          const { min, max } = this.boxes[j];
          let out = Infinity,
            axis = 0,
            dir = 0;
          for (let n = 0; n < 3; n++) {
            const lo = q[n] - (min[n] - CLEAR),
              hi = max[n] + CLEAR - q[n];
            if (lo < 0 || hi < 0) {
              out = -1;
              break;
            }
            if (lo < out) {
              out = lo;
              axis = n;
              dir = -1;
            }
            if (hi < out) {
              out = hi;
              axis = n;
              dir = 1;
            }
          }
          if (out >= 0 && out <= r) q[axis] += dir * (out + CLEAR / 2);
        }
      }
    return q;
  }

  /** Metres from a along `dir` (unit) to the first box, up to `max`; a hollow box a is inside counts from its far skin. */
  first(a: V3, dir: V3, max: number): number {
    const b: V3 = [a[0] + dir[0] * max, a[1] + dir[1] * max, a[2] + dir[2] * max];
    let best = 1;
    this.walk(a, b, (j) => {
      const s = this.span(j, a, b);
      if (!s) return;
      const t = s[0] > 0 ? s[0] : this.boxes[j].hollow ? s[1] : 1;
      if (t < best) best = t;
    });
    return best * max;
  }
}

/** How many metres the ground rises over the line a to b at its highest, looked at every 2 m (at most 128 looks); 0 when
 *  the line clears it. Its height over the line, not the length the line runs under it, is what the land weighs. */
export function underground(ground: ((x: number, z: number) => number) | undefined, a: V3, b: V3): number {
  if (!ground) return 0;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
    n = Math.min(128, Math.ceil(len / 2));
  let rise = 0;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    rise = Math.max(rise, ground(a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t) - (a[1] + (b[1] - a[1]) * t));
  }
  return rise;
}

/** The surroundings by what eight level rays (out to 30 m) and one up found: a roof and walls close on most sides is
 *  inside; walls close on three or more sides, two of them opposite, is between; ground under the sea on three or more
 *  sides is by the sea. */
export function readSpace(walls: readonly number[], roof: number, sea: number): Space {
  const near = (m: number) => walls.filter((w) => w <= m).length,
    half = walls.length / 2;
  if (roof <= ROOF && near(10) >= 5) return "inside";
  if (near(14) >= 3 && walls.some((w, i) => w <= 14 && walls[(i + half) % walls.length] <= 14)) return "between";
  if (sea >= 3) return "sea";
  return "open";
}

/** A source: where it last sounded, where `target` was checked and when, `now` eased toward it, and when last heard;
 *  `land` the land's share of the target, `ground` eased with it. */
interface Source {
  at: V3;
  point: V3;
  target: number;
  now: number;
  checked: number;
  heard: number;
  land: number;
  ground: number;
}

/** What the listener hears through: how much the world is in the way of each sound's source (cached per source and
 *  checked within RAYS a frame), and the surroundings the reverb is chosen by. */
export class Hearing {
  readonly solids: Solids;
  private readonly ground?: (x: number, z: number) => number;
  private readonly sources = new Map<string, Source>();
  private ear: V3 = [0, 0, 0];
  private t = 0;
  /** Ray checks since the last frame, and in the frame before. */
  rays = 0;
  spent = 0;
  /** The surroundings now, and each space's share of the reverb (eased, summing to 1). */
  space: Space = "open";
  readonly weights: Record<Space, number> = { inside: 0, between: 0, open: 1, sea: 0 };
  private walls = new Array<number>(ROUND).fill(REACH);
  private seas = new Array<number>(ROUND).fill(0);
  private roof = Infinity;
  private turn = 0;
  /** Surroundings rays still to cast after a jump before the reverb cuts straight to what they read; -1 when none. */
  private rereading = -1;

  constructor(
    world: Pick<World, "boxes" | "ground" | "bodyOnly">,
    readonly budget = RAYS,
  ) {
    this.solids = new Solids(world.boxes, world.bodyOnly);
    this.ground = world.ground;
  }

  /** How much the world between the ears and `from` muffles it (0 clear, 1 the thickest), and the land alone: one ray
   *  and, past `fast`, its detour. */
  private check(from: V3, fast = false): { amount: number; land: number } {
    const ear = this.solids.outside(this.ear),
      at = this.solids.outside(from);
    const hit = this.solids.hits(ear, at),
      { metres, blocked } = this.solids.through(ear, at, hit),
      rise = underground(this.ground, ear, at);
    const bend = blocked && !fast ? this.solids.detour(ear, at, hit) : { metres: Infinity, floor: 0 };
    return { amount: amountOf(metres, blocked, rise, bend.metres, bend.floor), land: amountOf(0, false, rise) };
  }

  private measure(s: Source, at: V3): void {
    this.rays++;
    const c = this.check(at);
    s.point = at;
    s.target = c.amount;
    s.land = c.land;
    s.checked = this.t;
  }

  /** With no ray left this frame, the source muffled as straight through what stands between at `at` (never lighter
   *  than its detour), left unchecked so the next frame checks it: an unknown is never clear. Past `budget` guesses a
   *  frame, the nearest check or guess this frame within MOVED stands for it, if any. */
  private guess(s: Source, at: V3): number {
    let near: Source | undefined,
      d = MOVED;
    if (this.guessed >= this.budget)
      for (const o of [...this.sources.values()].filter((o) => this.t - o.checked <= STALE).concat(this.made)) {
        const e = apart(o.point, at);
        if (o !== s && e <= d) {
          d = e;
          near = o;
        }
      }
    const c = near ? { amount: near.target, land: near.land } : (this.guessed++, this.check(at, true));
    s.point = at;
    s.target = c.amount;
    s.land = c.land;
    s.checked = -Infinity;
    this.made.push(s);
    return s.target;
  }
  /** Guesses made since the last frame (cost: a ray walk each), and the sources guessed. */
  guessed = 0;
  private made: Source[] = [];

  /** The source `key`, now sounding at `from`; a new one is checked at once while the frame has a ray left, else
   *  guessed. */
  private track(key: string, from: V3): Source {
    let s = this.sources.get(key);
    if (!s) {
      s = { at: from, point: from, target: 0, now: 0, checked: -Infinity, heard: this.t, land: 0, ground: 0 };
      this.sources.set(key, s);
      if (this.rays < this.budget) this.measure(s, from);
      else this.guess(s, from);
      s.now = s.target;
      s.ground = s.land;
    }
    s.at = from;
    s.heard = this.t;
    return s;
  }

  /** How muffled a one-shot sound (a shot, a strike) from `from` is, for the source `key`: a fresh check at its point,
   *  else checked now while the frame has a ray left, else the nearest fresh check within NEAR of it, any source's.
   *  With none, its own last check or guess if made there, else a guess until the next frame checks it. */
  occlusion(key: string, from: V3): number {
    const s = this.track(key, from),
      here = apart(s.point, from) <= NEAR;
    if (here && this.t - s.checked <= STALE) return s.target;
    if (this.rays < this.budget) {
      this.measure(s, from);
      return s.target;
    }
    let best: Source | undefined,
      d = NEAR;
    for (const o of this.sources.values()) {
      const e = apart(o.point, from);
      if (e <= d && this.t - o.checked <= STALE) {
        d = e;
        best = o;
      }
    }
    if (best) return best.target;
    return here ? s.target : this.guess(s, from);
  }

  /** How muffled a body's ongoing sound (its steps) from `from` is, eased as it moves behind or out of cover: checked
   *  again at once when it has moved MOVED from the last check and the frame has a ray left, else by frame. */
  muffling(key: string, from: V3): number {
    const s = this.track(key, from);
    if (apart(s.point, from) > MOVED) {
      if (this.rays < this.budget) this.measure(s, from);
      else s.checked = -Infinity;
    }
    return s.now;
  }

  /** How a body's steps are muffled, as othersStep asks it, for the body `key`: cached apart from its shots, which are
   *  heard from the muzzle, above what stands between at its feet. Land 2 m over the line muffles them as land, and
   *  cover with lower land between toward it as the land rises. */
  walled(key: string): (ear: V3, at: V3) => Muffle | null {
    const k = `${key}/feet`;
    return (_, at) => (this.muffling(k, at) < LAND / 2 ? null : stepMuffle(this.sources.get(k)!.ground / (LAND / 2)));
  }

  /** The listener moved at a cut (the death cam's start or end): every check is from the old ears, and the surroundings
   *  are read afresh at the next frame, the reverb cutting to them with no crossfade. */
  jump(): void {
    this.sources.clear();
    this.made = [];
    this.rereading = 0;
  }

  /** Each frame, with the ears and the time in seconds: one ray of the surroundings (all of them after a jump), then the
   *  stalest sources still sounding, checked where they last sounded, within the budget; the muffling and the
   *  surroundings ease to what was found. */
  frame(ear: V3, t: number): void {
    const dt = Math.min(0.25, Math.max(0, t - this.t));
    this.ear = ear;
    this.t = t;
    if (this.rereading === 0) {
      this.sources.clear();
      this.walls.fill(REACH);
      this.seas.fill(0);
      this.roof = Infinity;
      this.turn = 0;
      this.rereading = ROUND + 1;
    }
    if (this.rereading > 0)
      while (this.rereading > 0 && this.rays < this.budget) {
        this.look();
        this.rereading--;
      }
    else if (this.rays < this.budget) this.look();
    const due = [...this.sources.entries()]
      .filter(([k, s]) => {
        if (t - s.heard > FORGET) {
          this.sources.delete(k);
          return false;
        }
        return t - s.checked > STALE;
      })
      .sort((p, q) => p[1].checked - q[1].checked);
    for (const [, s] of due) {
      if (this.rays >= this.budget) break;
      this.measure(s, s.at);
    }
    const ease = 1 - Math.exp(-dt / EASE),
      fade = this.rereading === 0 ? 1 : 1 - Math.exp(-dt / XFADE);
    if (this.rereading === 0) this.rereading = -1;
    for (const s of this.sources.values()) {
      s.now += (s.target - s.now) * ease;
      s.ground += (s.land - s.ground) * ease;
    }
    // A share that has faded to nothing is nothing, so the browser can rest that space's reverb.
    for (const k of SPACES) {
      const w = this.weights[k] + ((k === this.space ? 1 : 0) - this.weights[k]) * fade;
      this.weights[k] = w < 0.002 ? 0 : w > 0.998 ? 1 : w;
    }
    this.spent = this.rays;
    this.rays = 0;
    this.guessed = 0;
    this.made = [];
  }

  /** One of the nine rays round and up from the ears, in turn. */
  private look(): void {
    this.rays++;
    const e = this.ear,
      i = this.turn++ % (ROUND + 1);
    if (i === ROUND) this.roof = this.solids.first(e, [0, 1, 0], ROOF + 1);
    else {
      const a = (i / ROUND) * Math.PI * 2,
        d: V3 = [Math.cos(a), 0, Math.sin(a)];
      this.walls[i] = this.solids.first(e, d, REACH);
      this.seas[i] = this.ground && this.ground(e[0] + d[0] * 40, e[2] + d[2] * 40) < SEA ? 1 : 0;
    }
    this.space = readSpace(
      this.walls,
      this.roof,
      this.seas.reduce((n, s) => n + s, 0),
    );
  }
}

/** A reverb's impulse, two channels of decaying noise darkened to the room's brightness: an echo made in code. Each
 *  channel carries the energy of one click, so a send's level is the reverb's against the dry sound. */
export function impulse(r: Room, rate: number, rand = Math.random): [Float32Array, Float32Array] {
  const pre = Math.round(r.pre * rate),
    n = pre + Math.round(r.decay * rate),
    k = 1 - Math.exp((-2 * Math.PI * r.hz) / rate);
  const out: [Float32Array, Float32Array] = [new Float32Array(n), new Float32Array(n)];
  for (const ch of out) {
    let lp = 0;
    for (let i = pre; i < n; i++) {
      lp += (rand() * 2 - 1 - lp) * k;
      // 60 dB down over the decay.
      ch[i] = lp * Math.exp((-6.9 * (i - pre)) / (r.decay * rate));
    }
    const unit = 1 / Math.sqrt(ch.reduce((e, v) => e + v * v, 0) || 1);
    for (let i = pre; i < n; i++) ch[i] *= unit;
  }
  return out;
}
