import { describe, expect, it } from "vitest";
import type { Box, Capsule, MoveState, World } from "../sim/types.ts";
import { blocked } from "../play/range.ts";
import { Hearing } from "./space.ts";
import { SPEED, TICK } from "../sim/numbers.ts";
import { SEA, SWIM_DEPTH, DOCK_LEVEL } from "../sim/island.ts";
import {
  BLENDED_LAND,
  Feet,
  MUFFLED,
  WATER_LANDING,
  footfall,
  type Fall,
  type Surface,
  STEP_LOUD,
  THEIRS,
  leftAt,
  othersStep,
  reachOf,
  stepMuffle,
  type V3,
  STEP_REACH,
  stepLoud,
  stepReach,
  onBareLand,
} from "./steps.ts";

// Its gait (movement::gait) is its speed unless given: a body heading straight ahead on the flat.
const body = (over: Partial<MoveState> & { gait?: number }): MoveState & { gait: number } =>
  ({
    y: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    stance: "stand",
    grounded: true,
    traverse: null,
    gait: Math.hypot(over.vx ?? 0, over.vz ?? 0),
    ...over,
  }) as MoveState & { gait: number };
/** The steps of `seconds` of a body that stays as it is: how many, and how loud each was. */
function walk(s: ReturnType<typeof body>, seconds: number, feet = new Feet()): number[] {
  const out: number[] = [];
  for (let t = 0; t < seconds / TICK; t++) {
    const loud = feet.tick(s, TICK);
    if (loud > 0) out.push(loud);
  }
  return out;
}

describe("footsteps", () => {
  it("carries as far as the bots hear: a sprint, a jog, soft steps, and nothing standing still", () => {
    expect(stepReach(body({ vz: -6.3 }))).toBe(STEP_REACH.sprint);
    expect(stepReach(body({ vz: -4.4 }))).toBe(STEP_REACH.jog);
    expect(stepReach(body({ vx: 2.3 }))).toBe(STEP_REACH.soft);
    expect(stepReach(body({ vx: 2, stance: "crouch" }))).toBe(STEP_REACH.soft);
    expect(stepReach(body({ vx: 0.3 }))).toBe(0);
  });

  it("reads the gait the rules hear by, cut where they cut it: a slow jog backwards up a hill is a jog", () => {
    const cut = (SPEED.walk + SPEED.jog) / 2;
    expect(stepReach(body({ vx: 3.02, gait: 3.02 }))).toBe(STEP_REACH.soft);
    expect(stepReach(body({ vx: cut + 0.01, gait: cut + 0.01 }))).toBe(STEP_REACH.jog);
    expect(stepReach(body({ vz: 2.6, gait: SPEED.jog }))).toBe(STEP_REACH.jog);
    expect(stepReach(body({ vz: 3.6, gait: SPEED.walk }))).toBe(STEP_REACH.soft);
    expect(new Set(walk(body({ vz: 2.6, gait: SPEED.jog }), 4))).toEqual(new Set([STEP_LOUD.jog]));
    expect(new Set(walk(body({ vz: 2.6 }), 4))).toEqual(new Set([STEP_LOUD.walk]));
  });

  it("lands a foot each stride: about three a second at a jog, quicker and louder at a sprint, slower and softer at a walk", () => {
    const jog = walk(body({ vz: -4.4 }), 10),
      sprint = walk(body({ vz: -6.3 }), 10),
      soft = walk(body({ vx: 2.3 }), 10);
    expect(jog.length).toBeGreaterThanOrEqual(31);
    expect(jog.length).toBeLessThanOrEqual(32);
    expect(sprint.length).toBeGreaterThan(jog.length);
    expect(soft.length).toBeLessThan(jog.length);
    expect(new Set(jog)).toEqual(new Set([STEP_LOUD.jog]));
    expect(sprint[0]).toBe(1);
    expect(soft[0]).toBe(STEP_LOUD.walk);
    // Each way of moving is plainly quieter than the one above it.
    const louds = [
      stepLoud(body({ vz: -6.3 })),
      stepLoud(body({ vz: -4.4 })),
      stepLoud(body({ vx: 2.3 })),
      stepLoud(body({ vx: 2, stance: "crouch" })),
    ];
    expect(louds).toEqual([1, 0.6, 0.3, 0.18]);
    expect(louds.every((l, i) => i === 0 || l <= louds[i - 1] * 0.62)).toBe(true);
    expect(stepLoud(body({}))).toBe(0);
    expect(walk(body({}), 10)).toEqual([]);
  });

  it("makes no steps in the air or on a climb, and both feet come down at the end of a jump", () => {
    expect(walk(body({ vz: -6, grounded: false }), 5)).toEqual([]);
    const feet = new Feet();
    // Up 1 m and down again: landing from a standing jump is as loud as a jog's step; from a sprint, as a sprint's.
    const jump = (v: Partial<MoveState>) => {
      for (const y of [0.3, 1, 0.4]) feet.tick(body({ ...v, y, grounded: false }), TICK);
      return feet.tick(body({ ...v, y: 0 }), TICK);
    };
    expect(jump({})).toBe(STEP_LOUD.jog);
    expect(jump({ vz: -6.3 })).toBe(1);
    expect(feet.tick(body({ y: 0 }), TICK)).toBe(0);
  });

  it("takes a climb as the rules give it, off the ground until its last tick, and its end is not a landing", () => {
    const feet = new Feet();
    walk(body({ vz: -4.4, y: 0 }), 0.5, feet);
    const climb = {} as MoveState["traverse"];
    for (let t = 0; t < 40; t++)
      expect(feet.tick(body({ y: t * 0.05, grounded: false, traverse: climb }), TICK)).toBe(0);
    // The rules end a climb by clearing it and putting the body on the ground in the same tick, 2 m up, moving on.
    expect(feet.tick(body({ y: 2, vz: -3.5 }), TICK)).toBe(0);
    // A jump whose ledge is caught on the way: the climb's end is still no landing.
    feet.tick(body({ y: 2.5, grounded: false }), TICK);
    feet.tick(body({ y: 2.6, grounded: false, traverse: climb }), TICK);
    expect(feet.tick(body({ y: 2, vz: -3.5 }), TICK)).toBe(0);
  });

  it("walks down stairs without stamping, and is silent when put somewhere just above the ground", () => {
    // A crouched walk down ten stairs of 0.23 m, a short drop at each: soft steps only, at the walking rate.
    const feet = new Feet(),
      heard: number[] = [];
    let y = 2.3;
    for (let t = 0; t < 640; t++) {
      const dropping = t % 64 < 13 && y > 0;
      if (dropping) y -= 0.23 / 13;
      const loud = feet.tick(body({ vx: 2, stance: "crouch", y, grounded: !dropping }), TICK);
      if (loud > 0) heard.push(loud);
    }
    expect(heard.length).toBeGreaterThan(10);
    expect(new Set(heard)).toEqual(new Set([STEP_LOUD.crouch]));
    // A respawn, or the page loading: the body starts 0.1 m up and settles.
    const fresh = new Feet();
    for (let t = 0; t < 6; t++) fresh.tick(body({ y: 0.1 - t * 0.02, grounded: false }), TICK);
    expect(fresh.tick(body({ y: 0 }), TICK)).toBe(0);
  });

  it("knows bare land from something built on it", () => {
    // A slab 2 cm thick laid on the land is built, not land.
    expect([
      onBareLand(10, 10),
      onBareLand(10.01, 10),
      onBareLand(10.02, 10),
      onBareLand(10.04, 10),
      onBareLand(13, 10),
      onBareLand(0, undefined),
    ]).toEqual([true, true, false, false, false, false]);
  });

  it("hears a body that moves in taps as often as one that keeps moving", () => {
    // A quarter of a second of jogging, a quarter still, for 8 s: the same ground as 4 s of jogging.
    const feet = new Feet();
    let taps = 0;
    for (let k = 0; k < 8 * 64; k++) taps += feet.tick(body(k % 32 < 16 ? { vz: -4.4 } : {}), TICK) > 0 ? 1 : 0;
    expect(taps).toBeGreaterThanOrEqual(walk(body({ vz: -4.4 }), 4).length);
    // One short tap from rest (0.2 s at a walk, under half a metre) is silent: a shuffle, not a step.
    const one = new Feet();
    let heard = 0;
    for (let k = 0; k < 13; k++) heard += one.tick(body({ vz: -2 }), TICK);
    expect(heard).toBe(0);
  });

  it("forgets a jump when the body is put somewhere else, and says when a step is a landing", () => {
    // In the air above high ground, then moved to low ground and settling there: no landing.
    const feet = new Feet();
    for (const y of [10.3, 11, 10.8]) feet.tick(body({ y, grounded: false }), TICK);
    feet.reset();
    feet.tick(body({ y: 0.1, grounded: false }), TICK);
    expect(feet.tick(body({ y: 0 }), TICK)).toBe(0);
    // Killed on a climb and put back: the next real drop is heard.
    feet.tick(body({ y: 1, grounded: false, traverse: {} as MoveState["traverse"] }), TICK);
    feet.reset();
    for (const y of [0.6, 1, 0.4]) feet.tick(body({ y, grounded: false }), TICK);
    expect(feet.tick(body({ y: 0 }), TICK)).toBe(STEP_LOUD.jog);
    expect(feet.landed).toBe(true);
    // An ordinary stride is not a landing, and a drop of exactly half a metre is.
    const strides = walk(body({ vz: -4.4 }), 1, feet);
    expect(strides.length).toBeGreaterThan(1);
    expect(feet.landed).toBe(false);
    feet.tick(body({ y: 0.5, grounded: false }), TICK);
    feet.tick(body({ y: 0 }), TICK);
    expect(feet.landed).toBe(true);
    feet.tick(body({ y: 0.49, grounded: false }), TICK);
    feet.tick(body({ y: 0 }), TICK);
    expect(feet.landed).toBe(false);
  });
});

describe("another body's steps", () => {
  const ear = [0, 1.7, 0] as const;
  // A wall 4 m ahead, 3 m high and 6 m wide; a tree trunk to the right; the land rising into a ridge 20 m behind.
  const wall: Box[] = [{ min: [-3, 0, -4.2], max: [3, 3, -4] }];
  const trunk: Capsule[] = [{ a: [5, 0, 0], b: [5, 6, 0], r: 0.4 }];
  const ridge = (_x: number, z: number) => (z > 15 && z < 25 ? 4 : 0);
  const line = (a: V3, b: V3) => (blocked(wall, a, b, ridge, [], []) ? MUFFLED.cover : null);

  it("is played where its foot came down, as much of it left as of the player's own at that distance, by how it moves", () => {
    const jog = othersStep(ear, [6, 0, 8], STEP_LOUD.jog, line)!;
    expect(jog.where).toEqual([6, 0, 8]);
    expect(jog.muffled).toBeNull();
    expect(jog.left).toBeCloseTo(THEIRS.lift * leftAt(Math.hypot(6, 1.7, 8), STEP_REACH.jog, THEIRS.near), 9);
    // Louder than the player's own step would be at that distance, at 10 m by three times or more.
    expect(jog.left / leftAt(Math.hypot(6, 1.7, 8), STEP_REACH.jog)).toBeGreaterThan(3);
    // A sprint carries further than a jog, a crouched walk 12 m: past its reach a step is not heard.
    expect(
      [STEP_LOUD.sprint, STEP_LOUD.jog, STEP_LOUD.crouch].map(
        (loud) => [10, 30, 44, 47].filter((d) => othersStep(ear, [d, 0, 0], loud, line)).length,
      ),
    ).toEqual([4, 2, 1]);
    expect(othersStep(ear, [3, 0, 0], 0, line)).toBeNull();
    expect(reachOf(STEP_LOUD.jog * 2), "a landing carries as a sprint").toBe(STEP_REACH.sprint);
  });

  it("is muffled, and quieter, with a wall or the land between, but not a tree or a kerb", () => {
    const open = othersStep(ear, [0, 0, -10], STEP_LOUD.jog, () => null)!;
    const walled = othersStep(ear, [0, 0, -10], STEP_LOUD.jog, line)!;
    expect([open.muffled, walled.muffled]).toEqual([null, MUFFLED.cover]);
    expect(walled.left / open.left).toBeCloseTo(MUFFLED.cover.level, 9);
    expect(MUFFLED, "a step past a hill, and behind cover").toEqual({
      land: { level: 0.58, hz: 1000 },
      cover: { level: 0.65, hz: 1500 },
    });
    expect(othersStep(ear, [0, 0, 30], STEP_LOUD.sprint, line)!.muffled, "over the ridge").toBeTruthy();
    // As play checks: trunks and the boxes only bodies collide with are not walls; nor is a kerb.
    const hearing = new Hearing(
      {
        boxes: [...wall, { min: [8, 0, -1], max: [8.2, 3, 1] }, { min: [-3, 0, 5], max: [3, 0.3, 5.2] }],
        ground: ridge,
        bodyOnly: [1],
        capsules: trunk,
      } as unknown as World,
      Infinity,
    );
    hearing.frame(ear, 0);
    const play = (a: V3, b: V3) => hearing.walled(b.join())(a, b);
    const [behind, past] = [
      othersStep(ear, [0, 0, -10], STEP_LOUD.jog, play)!,
      othersStep(ear, [0, 0, 30], STEP_LOUD.sprint, play)!,
    ];
    expect([behind.muffled, past.muffled], "behind the wall as cover, over the ridge as land").toEqual([
      MUFFLED.cover,
      MUFFLED.land,
    ]);
    expect(
      past.left / othersStep(ear, [0, 0, 30], STEP_LOUD.sprint, () => null)!.left,
      "past the ridge as before",
    ).toBeCloseTo(0.58, 9);
    expect(
      [
        [10, 0, 0],
        [12, 0, 0],
        [0, 0, 10],
      ].map((at) => othersStep(ear, at as unknown as V3, STEP_LOUD.jog, play)!.muffled),
      "past a trunk, a body-only box, a kerb",
    ).toEqual([null, null, null]);
    // A body leaving the ridge for the open: as land while its muffle eases away, never the lighter cover's.
    const leaving = hearing.walled("leaving");
    expect(leaving(ear, [0, 0.8, 30]), "over the ridge").toEqual(MUFFLED.land);
    hearing.frame(ear, 1 / 60);
    expect(leaving(ear, [10, 0.8, 0]), "just out in the open").toEqual(MUFFLED.land);
  });

  it("muffles a step behind cover evenly toward land's as the land between rises: never lighter for more land", () => {
    let last = stepMuffle(0);
    expect([last, stepMuffle(1)]).toEqual([MUFFLED.cover, MUFFLED.land]);
    for (let i = 1; i <= 50; i++) {
      const m = stepMuffle(i / 50);
      expect(m.level, `level at ${i / 50}`).toBeLessThanOrEqual(last.level + 1e-12);
      expect(m.hz, `corner at ${i / 50}`).toBeLessThanOrEqual(last.hz + 1e-9);
      last = m;
    }
  });

  it("makes a line check only for a step in reach: under one a frame with 15 others sprinting about the player", () => {
    let checks = 0;
    const counted = (a: V3, b: V3) => {
      checks++;
      return line(a, b);
    };
    const feet = Array.from({ length: 15 }, () => new Feet()),
      frames = 600;
    let far = 0,
      farSteps = 0;
    for (let f = 0; f < frames; f++)
      feet.forEach((one, k) => {
        // The last body sprints 60 m out, past a sprint's 48 m; the rest from 5 m to 44 m.
        const loud = one.tick(body({ vz: -6.3 }), 1 / 60),
          a = (k / 15) * Math.PI * 2,
          d = k === 14 ? 60 : 5 + k * 3;
        if (loud === 0) return;
        const was = checks;
        othersStep(ear, [Math.cos(a) * d, 0, Math.sin(a) * d], loud, counted);
        if (k === 14) {
          farSteps++;
          far += checks - was;
        }
      });
    expect(farSteps, "the body out of reach is stepping").toBeGreaterThan(30);
    expect(far, "and costs no line check").toBe(0);
    expect(checks / frames).toBeLessThan(1);
    expect(checks / frames).toBeGreaterThan(0.5);
    checks = 0;
    othersStep(ear, [60, 0, 0], STEP_LOUD.sprint, counted);
    expect(checks).toBe(0);
  });
});

/** What a footfall plays: each call to the sound's step, its surface, loudness, set and place. */
function player() {
  const calls: { on: Surface; loud: number; set?: string; where?: V3 }[] = [];
  const sfx = {
    dials: { twig: 0 },
    twig: () => {},
    step: (on: Surface, loud: number, _delay?: number, set?: string, from?: { where: V3 }) => {
      calls.push({ on, loud, set, where: from?.where });
    },
  };
  return { calls, sfx };
}
/** Ticks of a body until it comes down; how it came down and what its feet were told then. */
function comeDown(feet: Feet, ticks: Partial<MoveState>[]): { how: Fall | null; loud: number } {
  let how: Fall | null = null,
    loud = 0;
  for (const over of ticks) {
    const step = feet.tick(body(over), TICK);
    if (step > 0 && feet.landed) {
      how = "land";
      loud = step;
    }
  }
  return { how, loud };
}
/** A drop from `from` to `to` at `vz` m/s across: a tick a step on the top, the fall, a tick on the bottom. */
const drop = (from: number, to: number, vz: number, over: Partial<MoveState> = {}): Partial<MoveState>[] => {
  const out: Partial<MoveState>[] = [{ y: from, vz, ...over }];
  for (let t = TICK, y = from; y > to; t += TICK) {
    y = Math.max(to, from - 4.9 * t * t);
    out.push({ y: Math.max(y, to + 0.001), vy: -9.8 * t, vz, grounded: false, ...over });
    if (y <= to) break;
  }
  out.push({ y: to, vz, ...over });
  return out;
};

describe("a body in the sea", () => {
  const swim = SEA - SWIM_DEPTH;
  it("is not falling while it swims: off a quay, 30 s afloat, then wading out is no landing", () => {
    const feet = new Feet(),
      afloat: Partial<MoveState>[] = [];
    for (let t = 0; t < 30 / TICK; t++) afloat.push({ y: swim, vz: -1.5, grounded: false });
    const fall = drop(DOCK_LEVEL, swim, -1).slice(0, -1);
    // Wading out: on the bottom just over the swim line, then walking up the shore.
    const wade = Array.from({ length: 120 }, (_, i): Partial<MoveState> => ({ y: swim + 0.03 + i * 0.01, vz: -2 }));
    expect(comeDown(feet, [...fall, ...afloat, ...wade]).how).toBeNull();
  });

  it("takes no steps on the bed under the float line: a diver moving along the bottom swims there", () => {
    const feet = new Feet();
    const bed = Array.from({ length: 5 / TICK }, (): Partial<MoveState> => ({ y: swim - 2, vz: -2.2, grounded: true }));
    expect(bed.map((over) => feet.tick(body(over), TICK)).filter((step) => step > 0)).toEqual([]);
  });

  it("still lands from a real fall onto a shallow bottom, as the water's landing at the body's place", () => {
    const { how, loud } = comeDown(new Feet(), drop(DOCK_LEVEL, SEA - 0.5, -4.4));
    expect(how).toBe("land");
    const { calls, sfx } = player(),
      at: V3 = [6, SEA - 0.5, 8],
      ear: V3 = [0, SEA + 1.2, 0];
    const heard = othersStep(ear, at, loud * 2, () => null)!;
    footfall(sfx, () => ({ on: "water", leaves: false }), { x: at[0], y: at[1], z: at[2] }, loud, "land", heard);
    expect(calls.map((c) => [c.on, c.set, c.where])).toEqual([
      ["water", WATER_LANDING, at],
      ["water", WATER_LANDING, at],
    ]);
  });
});

describe("another body's feet", () => {
  it("stand on the bare land up to the blend's tolerance off it, where the player's own stand on stone", () => {
    const under = (s: { y: number }, within?: number) => ({
      on: (onBareLand(s.y, 0, within) ? "sand" : "stone") as Surface,
      leaves: false,
    });
    const { calls, sfx } = player(),
      at: V3 = [3, 0.03, 0];
    footfall(
      sfx,
      under,
      { x: 3, y: 0.03, z: 0 },
      STEP_LOUD.jog,
      "step",
      othersStep([0, 1.7, 0], at, STEP_LOUD.jog, () => null)!,
    );
    footfall(sfx, under, { x: 3, y: 0.03, z: 0 }, STEP_LOUD.jog, "step");
    expect(calls.map((c) => c.on)).toEqual(["sand", "stone"]);
    expect(onBareLand(BLENDED_LAND - 0.001, 0, BLENDED_LAND)).toBe(true);
  });

  it("landing, are heard no further than the bots hear that body: a walker off a kerb-high ledge to 40 m, not 48 m", () => {
    const feet = new Feet(),
      { how, loud } = comeDown(feet, drop(0.6, 0, 2));
    expect(how).toBe("land");
    expect(feet.reach).toBe(STEP_REACH.jog);
    const ear: V3 = [0, 1.7, 0];
    expect(othersStep(ear, [30, 0, 0], loud * 2, () => null, feet.reach)).not.toBeNull();
    expect(othersStep(ear, [44, 0, 0], loud * 2, () => null, feet.reach)).toBeNull();
    // A sprinter off the same ledge is heard as far as its sprint.
    const sprinter = new Feet();
    comeDown(sprinter, drop(0.6, 0, -6.3));
    expect(sprinter.reach).toBe(STEP_REACH.sprint);
  });
});
