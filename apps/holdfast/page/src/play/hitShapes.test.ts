import { beforeAll, describe, expect, it } from "vitest";
import { loadSim, type SimExports } from "../../rules/js/sim-wasm.ts";
import { WEAPONS } from "../sim/weapons.ts";
import type { Pose } from "../net/view.ts";
import { judgedBody } from "./hitShapes.ts";

let sim: SimExports;
beforeAll(async () => {
  sim = await loadSim();
  sim.hf_world_test();
});

describe("the shapes another player is judged by", () => {
  const WARDEN = WEAPONS.findIndex((w) => w.id === "warden");
  const still = {
    pos: [0, 0, 0],
    vel: [0, 0, 0],
    yaw: 0.4,
    pitch: 0,
    stance: 0,
    flags: 1,
    lean: 0,
    eye: 1.62,
    weapon: WARDEN,
    shots: 0,
    climb: null,
    swim: 0,
    swimPitch: 0,
  } as unknown as Pose;
  const ruled = () => {
    expect(sim.hf_body_at(0, 0, 0, 1.21, 0, 0.4, WARDEN, 0, 0, 0, 0, 0, 0)).toBe(12);
    const io = new Float64Array(sim.memory.buffer, sim.hf_io(), 96);
    return Array.from({ length: 12 }, (_, k) => Array.from(io.subarray(k * 8, k * 8 + 8)));
  };
  it("stand on the hips that player is drawn with, planted or in a turn step", () => {
    const judged = judgedBody(sim);
    const rows = (hips?: Pose["hips"]) => {
      judged.reset();
      judged.step(0, { ...still, hips });
      return judged.rows();
    };
    const square = rows(),
      planted = rows({ facing: -0.5, step: 0, ticks: 0 }),
      stepping = rows({ facing: -0.5, step: 1, ticks: 9 });
    expect(rows({ facing: 0.4, step: 0, ticks: 0 })).toEqual(square);
    expect(sim.hf_body_at(0, 0, 0, 1.62, 0, 0.4, WARDEN, 0, 0, 0, 0, 0, 0, 0, -0.5, 10)).toBe(12);
    expect(stepping).toEqual(
      Array.from({ length: 12 }, (_, k) => Array.from(new Float64Array(sim.memory.buffer, sim.hf_io() + 64 * k, 8))),
    );
    for (const [a, b] of [
      [square, planted],
      [planted, stepping],
    ])
      expect(Math.hypot(...[0, 1, 2].map((k) => a[0][k] - b[0][k]))).toBeGreaterThan(0.05);
  });
  it("are the rules' for a crouch with the gun in hand", () => {
    const judged = judgedBody(sim);
    judged.step(0, { ...still, stance: 1, eye: 1.21 });
    expect(judged.rows()).toEqual(ruled());
  });
});
