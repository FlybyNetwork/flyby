import { describe, expect, it } from "vitest";
import { CrouchPivot } from "./crouchPivot.ts";

describe("turning on the spot in a crouch", () => {
  it("keeps both feet under a small turn across the yaw seam", () => {
    const feet = new CrouchPivot();
    feet.update(1 / 60, Math.PI - 0.05, true);
    feet.update(1 / 60, -Math.PI + 0.05, true);
    for (const x of feet.offset) expect(x).toBeCloseTo(-0.1, 6);
    expect(feet.lift).toEqual([0, 0]);
  });
  it("takes alternating steps and returns each foot to the ground", () => {
    const feet = new CrouchPivot(),
      steps: number[] = [];
    for (let i = 0; i < 300; i++) {
      const previous = feet.lift.slice();
      feet.update(1 / 60, Math.min(i, 220) * 0.016, true);
      expect(feet.lift.filter((x) => x > 0.0001).length).toBeLessThanOrEqual(1);
      for (const k of [0, 1]) if (previous[k] < 0.0001 && feet.lift[k] > 0.0001) steps.push(k);
    }
    expect(steps.length).toBeGreaterThan(2);
    expect(steps.slice(0, 3)).toEqual([1, 0, 1]);
    expect(Math.max(...feet.lift)).toBeLessThan(0.0001);
  });
  it("limits twist on fast reversals and releases the plant for movement", () => {
    const feet = new CrouchPivot();
    for (let f = 0; f < 180; f++) {
      feet.update(1 / 60, Math.sin(f * 0.2) * 2, true);
      for (const x of feet.offset) expect(Math.abs(x)).toBeLessThanOrEqual(0.57);
    }
    for (let f = 0; f < 60; f++) feet.update(1 / 60, 0, false);
    expect(feet.offset).toEqual([0, 0]);
    expect(feet.lift).toEqual([0, 0]);
    feet.reset();
    feet.update(1 / 60, 2, true);
    expect(feet.offset).toEqual([0, 0]);
  });
  it("lands a short flick without a long corrective step", () => {
    for (const angle of [17, 20, 25, 30])
      for (const sign of [-1, 1]) {
        const feet = new CrouchPivot();
        let peak = 0,
          end = 0;
        for (let f = 0; f < 60; f++) {
          feet.update(1 / 60, (sign * Math.min(f / 5, 1) * angle * Math.PI) / 180, true);
          peak = Math.max(peak, ...feet.offset.map((a) => a * sign));
          if (feet.lift.some((v) => v > 1e-6)) end = f;
        }
        expect(peak).toBeLessThan(0.1);
        expect(end).toBeLessThanOrEqual(30);
        expect(Math.max(...feet.offset.map(Math.abs))).toBeLessThan(0.02);
      }
  });
  it("keeps a supporting foot with 125 Hz mouse updates at different display rates", () => {
    for (const speed of [3, 8]) {
      const counts: number[] = [];
      for (const hz of [60, 120, 144, 300]) {
        const feet = new CrouchPivot();
        let slip = 0,
          steps = 0,
          last = 0;
        for (let i = 0; i <= hz * 2; i++) {
          const prev = feet.offset.slice(),
            prior = feet.lift.slice();
          const yaw = (Math.floor((i / hz) * 125) * speed) / 125;
          feet.update(1 / hz, yaw, true);
          if (prior.some((d, j) => d <= 1e-8 && feet.lift[j] > 1e-8)) steps++;
          slip += Math.min(...prev.map((a, j) => Math.abs(feet.offset[j] + yaw - last - a)));
          last = yaw;
        }
        expect(slip).toBeLessThan(0.3);
        counts.push(steps);
      }
      expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(2);
    }
  });
});
