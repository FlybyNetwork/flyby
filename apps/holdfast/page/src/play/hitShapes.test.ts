import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadSim, type SimExports } from "../../rules/js/sim-wasm.ts";
import { WEAPONS } from "../sim/weapons.ts";
import type { Pose } from "../net/view.ts";
import { judgedBody } from "./hitShapes.ts";

const climbs = vi.hoisted(() => [] as number[][][][]);
vi.mock("virtual:climbs", () => ({ default: climbs }));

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
  it("are those of the clip that draws a climb, where the page has one, and met where the rules would meet them", () => {
    const judged = judgedBody(sim),
      climb = { kind: 4, t: 0.31, heading: 0.7 } as unknown as Pose["climb"];
    judged.step(0, { ...still, pos: [3, 1, -2], climb });
    const ruled = judged.rows();
    const shots: [number[], number[]][] = Array.from({ length: 400 }, (_, i) => {
      const turn = i * 2.4,
        from = [3 + 4 * Math.sin(turn), 1 + (i % 20) * 0.11, -2 + 4 * Math.cos(turn)],
        way = [3 - from[0] + ((i % 7) - 3) * 0.1, ((i % 5) - 2) * 0.2, -2 - from[2]],
        long = Math.hypot(...way);
      return [from, way.map((v) => v / long)];
    });
    const byRules = shots.map(([p, u]) => judged.meets(p, u, 10));
    // The rules' own shapes, told as a clip's: right, up and ahead of the feet.
    const [sin, cos] = [Math.sin(0.7), Math.cos(0.7)],
      local = ([x, y, z]: number[]) => [(x - 3) * cos - (z + 2) * sin, y - 1, -(x - 3) * sin - (z + 2) * cos];
    const told = ruled.map((r) => [...local(r.slice(0, 3)), ...local(r.slice(3, 6)), r[6]]);
    const near = (a: number, b: number) => a === b || Math.abs(a - b) < 1e-6;
    climbs[4] = [told, told];
    judged.rows().forEach((row, k) => row.forEach((v, i) => expect(near(v, ruled[k][i])).toBe(true)));
    const hits = byRules.filter(Number.isFinite).length;
    expect(hits).toBeGreaterThan(100);
    expect(hits).toBeLessThan(400);
    expect(shots.filter(([p, u], i) => !near(judged.meets(p, u, 10), byRules[i]))).toEqual([]);
    const higher = told.map((s) => s.map((v, k) => (k === 1 || k === 4 ? v + 0.5 : v)));
    climbs[4] = [higher, higher];
    expect(near(judged.rows()[0][1], ruled[0][1] + 0.5)).toBe(true);
    climbs.length = 0;
    expect(judged.rows()).toEqual(ruled);
  });
  it("are the rules' for a crouch with the gun in hand", () => {
    const judged = judgedBody(sim);
    judged.step(0, { ...still, stance: 1, eye: 1.21 });
    expect(judged.rows()).toEqual(ruled());
  });
});
