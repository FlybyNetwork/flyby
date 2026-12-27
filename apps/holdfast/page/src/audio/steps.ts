import type { MoveState } from "../sim/types.ts";
import { SPEED } from "../sim/numbers.ts";
import { treading } from "../sim/island.ts";
import type { Sfx } from "./sfx.ts";

import type { GroundKind } from "../world/surface.ts";
import stepTakes from "./stepTakes.json" with { type: "json" };

/** What a foot comes down on: a kind of land, or something built. */
export type Surface = GroundKind | "stone" | "wood" | "leaves";
/** The set heard when a body comes down into water, in place of the thud of soft ground. */
export const WATER_LANDING = "water-land";
/** The recording each take of each set of steps was made from: no recording is in a set
 *  twice, and a set has as many takes as it has recordings. */
const STEP_FROM: Record<string, string[]> = stepTakes;
export const STEP_COUNT: Record<string, number> = Object.fromEntries(
  Object.entries(STEP_FROM).map(([set, from]) => [set, from.length]),
);
export const TWIG_TAKES = 6;
/** The recorded set of steps each surface plays. */
export const STEP_SETS: Record<Surface, string> = {
  grass: "dirt-drive",
  leaves: "leafpath-kirk",
  gravel: "gravel-kirk",
  mud: "dirt-drive",
  sand: "sand-fantozzi",
  rock: "floor-drive",
  pebbles: "gravel-kirk",
  water: "water-b",
  stone: "floor-drive",
  wood: "wood-kirk",
};
export const stepFile = (set: string, take: number): string => `steps/${set}-${take + 1}`;
export const twigFile = (take: number): string => `steps/twig-${take + 1}`;
/** The sets whose licence lets a game play them but not serve each recording alone, by the pack that holds them
 *  (public/audio/packs/<pack>.pack): they are only ever loaded from it. */
export const PACKS: Record<string, string[]> = { steps: ["leafpath-kirk", "gravel-kirk", "wood-kirk"], twig: ["twig"] };
const PACK_OF = new Map(Object.entries(PACKS).flatMap(([pack, sets]) => sets.map((s) => [s, pack])));
/** The pack a recording (a path under public/audio, as stepFile gives it) is loaded from, or undefined for its own file. */
export const packOf = (path: string): string | undefined => PACK_OF.get(/^steps\/(.+)-\d+$/.exec(path)?.[1] ?? "");
/** Every recording a pack holds, in its order. */
export const packTakes = (pack: string): string[] =>
  PACKS[pack].flatMap((set) => {
    const [n, file] = set === "twig" ? [TWIG_TAKES, twigFile] : [STEP_COUNT[set], (k: number) => stepFile(set, k)];
    return Array.from({ length: n }, (_, k) => file(k));
  });
/** Whether feet at height `y` stand on the bare land, given its height there, and not on something built on it. */
export const onBareLand = (y: number, land: number | undefined, within = 0.015): boolean =>
  land !== undefined && Math.abs(y - land) < within;
/** How far another player's drawn place may be off the land and still stand on it: it is a straight blend between
 *  snapshots, which cuts across the land's bends (2.8 cm off it at worst, sprinting over the island past a lost
 *  snapshot), and stays under the lowest thing built on the land a player stands on (a 10 cm kerb). */
export const BLENDED_LAND = 0.06;

/** How far a body's steps carry, metres. The bots' hearing (rules/src/hear.rs) uses the same numbers and the same
 *  speeds: what a bot hears of a player is what a player hears of a bot. */
export const STEP_REACH = { sprint: 48, jog: 40, soft: 12, prone: 4 };
const STILL = 0.5,
  SOFT_UNDER = (SPEED.walk + SPEED.jog) / 2,
  SPRINT_OVER = (SPEED.jog + SPEED.sprint) / 2;

/** The reach of the steps a body is making at `gait` (m/s; hear.rs steps), 0 when it makes none. */
export function stepReach(s: Pick<Footing, "gait">): number {
  if (s.gait < STILL) return 0;
  if (s.gait < SOFT_UNDER) return STEP_REACH.soft;
  return s.gait > SPRINT_OVER ? STEP_REACH.sprint : STEP_REACH.jog;
}

/** How loud a step sounds to the player, 0 to 1, by how the body moves: a sprint is plainly louder than a jog, a walk
 *  much quieter, a crouched walk quieter still. */
export const STEP_LOUD = { sprint: 1, jog: 0.6, walk: 0.3, crouch: 0.18 };
export function stepLoud(s: Pick<Footing, "gait" | "stance">): number {
  const reach = stepReach(s);
  if (reach === 0) return 0;
  if (reach === STEP_REACH.sprint) return STEP_LOUD.sprint;
  if (reach === STEP_REACH.jog) return STEP_LOUD.jog;
  return s.stance === "crouch" ? STEP_LOUD.crouch : STEP_LOUD.walk;
}

/** How far a step of loudness `loud` (stepLoud, or twice it for a landing) carries. */
export const reachOf = (loud: number): number =>
  loud >= 0.9 ? STEP_REACH.sprint : loud >= 0.5 ? STEP_REACH.jog : loud >= 0.15 ? STEP_REACH.soft : STEP_REACH.prone;

/** What is left of another body's step past a hill or behind cover: no quieter to a bot (rules hear.rs), but duller
 *  and lower to a player, so a step behind a wall is told from one in the open; cover's is
 *  the lighter of the two. */
export interface Muffle {
  readonly level: number;
  readonly hz: number;
}
export const MUFFLED: { readonly land: Muffle; readonly cover: Muffle } = {
  land: { level: 0.58, hz: 1000 },
  cover: { level: 0.65, hz: 1500 },
};
/** A step's muffle `w` of the way (0 to 1) from cover's to land's, the level straight and the corner in octaves: a step
 *  behind cover darkens evenly toward land's as the land between rises, never lighter for more land. */
export const stepMuffle = (w: number): Muffle => {
  const { cover: c, land: l } = MUFFLED;
  return w <= 0 ? c : w >= 1 ? l : { level: c.level + (l.level - c.level) * w, hz: c.hz * (l.hz / c.hz) ** w };
};
/** The height above the feet the line to the ears starts from, metres: high enough that the land under the feet and
 *  a kerb do not count as a wall. */
const HEARD_FROM = 0.8;
export type V3 = readonly [number, number, number];
/** Another body's step `loud` at the feet `at`, to ears at `ear`: where it is played from, how much of it is left, and
 *  whether a wall muffles it; null out of its reach, which is at most `most` (Feet.reach). `walled` is the line check, made only for a step in reach. */
export function othersStep(
  ear: V3,
  at: V3,
  loud: number,
  walled: (a: V3, b: V3) => Muffle | null,
  most = Infinity,
): { where: V3; left: number; muffled: Muffle | null } | null {
  const reach = Math.min(reachOf(loud), most),
    d = Math.hypot(at[0] - ear[0], at[1] - ear[1], at[2] - ear[2]);
  if (!(loud > 0) || d >= reach) return null;
  const muffled = walled(ear, [at[0], at[1] + HEARD_FROM, at[2]]);
  return { where: at, left: THEIRS.lift * leftAt(d, reach, THEIRS.near) * (muffled?.level ?? 1), muffled };
}

/** Full level within this many metres of the ears. */
const NEAR = 2;
/** How much of a sound that carries `reach` metres is left `d` metres off: it falls off as distance does, and is gone
 *  at its reach, which is where a bot stops hearing it too. */
export const leftAt = (d: number, reach: number, near = NEAR): number =>
  d >= reach ? 0 : Math.min(1, near / d) * (1 - (d / reach) ** 2);
/** Another body's steps hold full level this far out and are lifted over the player's own: a foe's feet must be heard
 *  over the player's. The reach is untouched, so a bot still hears what a player does. */
export const THEIRS = { near: 6, lift: 4 };

/** What a body's feet are read from: its rules state, or another player's record drawn, with its gait (hf_gait). */
type Footing = Pick<MoveState, "y" | "vx" | "vy" | "vz" | "stance" | "grounded"> & { traverse: unknown; gait: number };

/** A drop shorter than this, metres, is a step down (a stair, a kerb), not a landing. */
const LANDING = 0.5;
/** Metres of a stride a body at rest is counted as having gone. */
const START = 0.45;

/** One body's feet: when a step lands and how loud it is. */
export class Feet {
  private gone = 0;
  /** The highest the body has been since it left the ground, or null on the ground; and whether it left by a climb. */
  private top: number | null = null;
  private climbed = false;
  /** How far the bots hear the body as it comes down this tick (rules hear.rs steps): at a landing, by how fast it
   *  was falling, the fall included; metres. */
  reach = 0;
  private falling = 0;
  /** The step this tick returned was a landing: both feet come down, one just after the other. */
  landed = false;

  /** The body was put somewhere (a respawn, a move): what it was doing before is nothing to do with where it is now. */
  reset(): void {
    this.gone = 0;
    this.top = null;
    this.climbed = false;
    this.landed = false;
    this.reach = 0;
    this.falling = 0;
  }

  /** One tick of the body. The loudness of a step that lands on it, 0 to 1, or 0 for none: a foot comes down each
   *  stride (longer the faster the body goes), and both do at the end of a jump or a fall. A climb is
   *  not a step, and its end is not a landing. */
  tick(s: Footing, dt: number): number {
    this.landed = false;
    // A diver on the bed swims: it takes no steps there, as none afloat.
    const afloat = treading(s.y, s.grounded, !!s.traverse);
    if (!s.grounded || afloat) {
      this.climbed ||= !!s.traverse;
      // Time afloat is not falling: a swimmer wading out has come down from nowhere.
      this.top = afloat ? null : Math.max(this.top ?? s.y, s.y);
      this.falling = stepReach({ gait: Math.hypot(s.vx, s.vy, s.vz) });
      return 0;
    }
    const fell = this.top === null || this.climbed ? 0 : this.top - s.y;
    this.reach = Math.max(stepReach(s), fell >= LANDING ? this.falling : 0);
    this.falling = 0;
    this.top = null;
    this.climbed = false;
    const loud = stepLoud(s);
    if (s.traverse) return 0;
    if (fell >= LANDING) {
      this.gone = 0;
      this.landed = true;
      return Math.max(loud, STEP_LOUD.jog);
    }
    // Standing still does not wipe the ground covered: moving in taps is not a way to move unheard. A body setting
    // off has half a stride behind it already, so its first foot is heard soon after it starts.
    if (loud === 0) {
      this.gone = Math.max(this.gone, START);
      return 0;
    }
    const speed = Math.hypot(s.vx, s.vz),
      stride = (0.6 + 0.2 * speed) * 0.95;
    this.gone += speed * dt;
    if (this.gone < stride) return 0;
    this.gone -= stride;
    return loud;
  }
}

/** The chance a step on leaves cracks a twig, at a jog or faster. */
const TWIG = 0.06;

/** How a body comes down: a foot each stride, or both feet at the end of a fall. */
export type Fall = "step" | "land";
type Spot = { x: number; y: number; z: number };
/** What is under feet at a place, the bare land counted under them `within` metres of it (onBareLand). */
type Underfoot = (s: Spot, within?: number) => { on: Surface; leaves: boolean };
/** A body of loudness `step` (Feet.tick) coming down at `s`, `how` it did: the player's own, or another's
 *  (`from`, othersStep), whose drawn height is a blend and is looked up on the land with the blend's tolerance. */
export function footfall(
  sfx: Pick<Sfx, "step" | "twig">,
  under: Underfoot,
  s: Spot,
  step: number,
  how: Fall,
  from?: Parameters<Sfx["step"]>[4],
): void {
  const { on, leaves } = under(s, from ? BLENDED_LAND : undefined);
  // Coming down into water is the water's landing set and nothing else.
  const set = how !== "step" && on === "water" ? WATER_LANDING : undefined;
  // A body coming down is louder than a foot put down: twice a step, on any ground.
  const first = how === "step" ? step : step * 2;
  sfx.step(on, first, 0, set, from);
  // Leaves lying on the ground rustle over the step that goes through them.
  if (leaves) sfx.step("leaves", step * 0.7, 0.015, undefined, from);
  // A landing is both feet, the second a moment after the first.
  if (how === "land") sfx.step(on, first * 0.8, 0.045, set, from);
  // Under the trees a careless foot cracks a twig: the faster the step, the likelier.
  else if (!from && leaves && Math.random() < TWIG * Math.min(1, step / 0.6)) sfx.twig(step);
}
