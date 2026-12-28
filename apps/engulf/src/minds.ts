// How the computer players think, by nothing but what every page is shown.

import { ARENA, beats, type Dot, FAR, LEAST, LUNGE, type Piece, radius, SEATS, seatOf, type Spot, STAKE, VIRUS, type Virus, type Wish } from "./rules.ts";

/** What someone at a page sees. `side` is how far the arena reaches. */
export interface Sight {
  pieces: readonly Pick<Piece, "id" | "at" | "worth">[];
  viruses: readonly Pick<Virus, "at">[];
  dots: readonly Dot[];
  side: number;
  /** Those that they leave alone. */
  spared?: ReadonlySet<number>;
  /** Those who can neither eat nor be eaten yet. */
  safe?: ReadonlySet<number>;
}
/** Our computer players leave whoever has just come alone for so long. */
export const SPARED_MS = 90_000;

export interface Temper {
  /** How near, beyond its edge, someone bigger may come before they run. */
  fear: number;
  /** How far they go after somebody smaller. */
  greed: number;
  /** Whether they split to catch, and shoot a virus at somebody big. */
  strikes: boolean;
  /** Milliseconds between two looks. */
  looks: number;
  /** How far off they point, in radians. */
  sways: number;
  /** With so many stakes they take their money and go. */
  content?: number;
}

/** They differ in what they dare, and all of them are slower than somebody who is awake. */
export const TEMPERS: Record<string, Temper> = {
  shy: { fear: 420, greed: 120, strikes: false, looks: 420, sways: 0.35, content: 1.7 },
  calm: { fear: 220, greed: 220, strikes: false, looks: 380, sways: 0.3, content: 2.6 },
  bold: { fear: 90, greed: 460, strikes: true, looks: 420, sways: 0.3, content: 4 },
};
/** Only for measuring: people who know what they do, and people who go for whatever is near. */
export const GOOD: Temper = { fear: 300, greed: 380, strikes: true, looks: 150, sways: 0.05 };
/** Somebody who plays for the first time: they run from what is near, late, and point roughly. */
export const NEW: Temper = { fear: 130, greed: 260, strikes: false, looks: 450, sways: 0.35 };
export const CARELESS: Temper = { fear: 0, greed: 500, strikes: false, looks: 400, sways: 0.4 };

const far = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);

/** What someone in `seat` does next, after `last`. */
export function think(seat: number, sight: Sight, last: Wish, temper: Temper, random = Math.random): Wish {
  const mine = sight.pieces.filter((p) => seatOf(p) === seat).sort((a, b) => b.worth - a.worth);
  const [first] = mine;
  if (!first) return last;
  const others = sight.pieces.filter((p) => seatOf(p) !== seat);
  const all = mine.reduce((sum, p) => sum + p.worth, 0);
  const middle = { x: mine.reduce((sum, p) => sum + p.at.x * p.worth, 0) / all, y: mine.reduce((sum, p) => sum + p.at.y * p.worth, 0) / all };
  let [x, y] = [0, 0], isAfraid = false;
  const pull = (from: Spot, to: Spot, strength: number) => {
    const d = Math.max(1, far(from, to));
    x += ((to.x - from.x) / d) * strength;
    y += ((to.y - from.y) / d) * strength;
  };
  for (const p of mine) {
    for (const o of others) {
      if (!beats(o.worth, p.worth) || sight.safe?.has(seatOf(o))) continue;
      // Someone who can still eat them with half of what they have comes twice as far.
      const reach = temper.fear * 16 * (beats(o.worth / 2, p.worth) ? 1.6 : 1), gap = far(o.at, p.at) - radius(o.worth);
      if (gap > reach || !temper.fear) continue;
      isAfraid = true;
      pull(o.at, p.at, (6 * p.worth * (reach - gap)) / reach / first.worth);
    }
  }
  for (const p of mine) {
    for (const o of others) {
      const gap = far(o.at, p.at) - radius(p.worth);
      if (sight.spared?.has(seatOf(o)) && beats(p.worth, o.worth) && gap < 160 * 16) pull(o.at, p.at, 5);
    }
  }
  const r = radius(first.worth), isHurt = r * 10 >= VIRUS * 11;
  if (isHurt) {
    for (const v of sight.viruses) {
      const gap = far(v.at, first.at) - r;
      if (gap < 60 * 16) pull(v.at, first.at, 3);
    }
  } else if (isAfraid) {
    const [near] = sight.viruses.map((v) => v.at).sort((a, b) => far(a, first.at) - far(b, first.at));
    if (near && far(near, first.at) < 500 * 16) pull(first.at, near, 2);
  }
  let splits = last.splits, shots = last.shots;
  if (!isAfraid) {
    const prey = sight.safe?.has(seat) ? undefined : others
      .filter((o) => !sight.spared?.has(seatOf(o)) && !sight.safe?.has(seatOf(o)) && beats(first.worth, o.worth) && far(o.at, first.at) - r < temper.greed * 16)
      .sort((a, b) => b.worth / (far(b.at, first.at) + 1) - a.worth / (far(a.at, first.at) + 1))[0];
    if (prey) {
      pull(first.at, prey.at, 4);
      const d = far(prey.at, first.at), isSafe = !others.some((o) => o !== prey && beats(o.worth, first.worth / 2) && far(o.at, prey.at) < 700 * 16);
      const lunges = temper.strikes && isSafe && mine.length < 3 && beats(first.worth / 2, prey.worth) && first.worth >= 2 * LEAST;
      if (lunges && d > r && d < LUNGE + r) splits++;
    } else {
      // A few that lie together are worth more than one that is near.
      let best: [Spot, number] | undefined;
      for (const dot of sight.dots) {
        if (!dot.worth || Math.hypot(dot.at.x, dot.at.y) > sight.side * 1.05) continue;
        const d = far(dot.at, first.at);
        if (isHurt && sight.viruses.some((v) => far(v.at, dot.at) < r)) continue;
        const value = dot.worth / (d + 90 * 16) ** 1.5;
        if (!best || value > best[1]) best = [dot.at, value];
      }
      if (best) pull(first.at, best[0], 2);
    }
    const lead = others.reduce((sums, o) => ((sums[seatOf(o)]! += o.worth), sums), Array<number>(SEATS).fill(0));
    const big = others.filter((o) => lead[seatOf(o)]! > 3 * all && radius(o.worth) > VIRUS * 1.1);
    const aimed = temper.strikes && !sight.safe?.has(seat) && all > STAKE && sight.viruses.find((v) => big.some((o) => {
      const [a, b] = [far(v.at, first.at), far(o.at, first.at)];
      const isInLine = Math.abs(far(o.at, v.at) + a - b) < 40 * 16;
      return isInLine && a - r < 260 * 16 && a > r && b - a < 480 * 16;
    }));
    if (aimed) {
      [x, y] = [aimed.at.x - first.at.x, aimed.at.y - first.at.y];
      shots++;
    }
  }
  // Off the walls, which come in at the end.
  const out = Math.hypot(middle.x, middle.y);
  if (out + r > sight.side * 0.92) pull(middle, { x: 0, y: 0 }, isAfraid ? 3 : 1.5);
  if (!x && !y) [x, y] = [-middle.x || 1, -middle.y];
  const angle = Math.atan2(y, x) + (random() - 0.5) * 2 * temper.sways, reach = Math.min(FAR, ARENA / 2);
  return { aim: { x: Math.round(Math.cos(angle) * reach), y: Math.round(Math.sin(angle) * reach) }, splits, shots, leaves: all > (temper.content ?? Infinity) * STAKE };
}
