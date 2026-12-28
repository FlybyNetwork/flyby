import { describe, it, expect } from "vitest";
import { Group } from "three/webgpu";
import { SwimDraw, shoreArmTime, shoreAiming, shoreHidden, waterInput } from "./swimDraw.ts";

describe("water exit presentation", () => {
  it.each([30, 60, 144, 240])("uses one draw after surfacing at %i Hz", (hz) => {
    const clock = new SwimDraw(),
      holder = new Group(),
      dt = 1 / hz;
    expect(clock.step(dt, holder, false, false)).toBeUndefined();
    for (let i = 0; i < hz; i++) {
      expect(clock.step(dt, holder, true, false)).toBeUndefined();
      expect(holder.visible).toBe(false);
    }
    const phases = [];
    for (let i = 0; i < hz; i++) {
      const cue = clock.step(dt, holder, false, false);
      if (!cue) continue;
      expect(holder.visible).toBe(cue.progress >= 0.45);
      expect(cue.progress).toBeGreaterThan(phases.at(-1) ?? 0);
      phases.push(cue.progress);
    }
    expect(phases.length).toBe(Math.ceil(0.36 * hz));
    expect(phases.at(-1)).toBe(1);
  });

  it("preserves the observer movement interval except at the start of a shore draw", () => {
    const clock = new SwimDraw();
    const intervals = [0, 1 / 240, 1 / 144, 1 / 60, 1 / 30, 0.086, 0.21];
    for (const dt of intervals) expect(shoreArmTime(dt, clock.step(dt, undefined, false, false))).toBe(dt);
    for (const dt of intervals) expect(shoreArmTime(dt, clock.step(dt, undefined, true, false))).toBe(dt);
    let elapsed = 0;
    for (const dt of [...intervals, ...intervals]) {
      elapsed += dt;
      const time = shoreArmTime(dt, clock.step(dt, undefined, false, false));
      if (elapsed >= 0.36 * 0.52 || !dt) expect(time).toBe(dt);
      else {
        expect(time).toBeGreaterThanOrEqual(0.54 * dt);
        expect(time).toBeLessThan(dt);
      }
    }
    clock.step(0.01, undefined, true, false);
    expect(shoreArmTime(0.01, clock.step(0.01, undefined, false, true))).toBe(0.01);
    for (const dt of intervals) expect(shoreArmTime(dt, clock.step(dt, undefined, false, false))).toBe(dt);
  });

  it("restores only its own model and restarts the stroke on immediate re-entry", () => {
    const clock = new SwimDraw(),
      held = new Group(),
      other = new Group();
    other.visible = false;
    clock.step(0.1, held, true, false);
    clock.step(0.1, held, false, false);
    clock.step(0.1, held, true, false);
    expect(held.visible).toBe(false);
    expect(clock.step(0.1, held, false, false)?.progress).toBeCloseTo(0.1 / 0.36);
    clock.step(0.1, other, true, false);
    expect(held.visible).toBe(true);
    clock.reset();
    expect(other.visible).toBe(false);
    expect(clock.step(0.1, held, false, false)).toBeUndefined();
  });

  it("yields immediately to the incoming action without resuming a stale draw", () => {
    const clock = new SwimDraw(),
      held = new Group();
    clock.step(0.1, held, true, false);
    expect(clock.step(0.1, held, false, true)).toBeUndefined();
    expect(held.visible).toBe(true);
    expect(clock.step(0.1, held, false, false)).toBeUndefined();
  });
});

describe("shared exit clock", () => {
  it.each([30, 60, 144, 240])("shows both holders together after a wet reload interruption at %i Hz", (hz) => {
    const front = new SwimDraw(),
      body = new SwimDraw(),
      held = new Group(),
      dt = 1 / hz;
    const partial = { swim: "Surface", reload: 0.48 };
    expect(waterInput(partial).reload).toBe(-1);
    expect(partial.reload).toBe(0.48);
    const dry = { reload: 0.48 };
    expect(waterInput(dry)).toBe(dry);
    front.step(dt, held, true, true);
    body.step(dt, undefined, true, true);
    expect(held.visible).toBe(false);
    for (let frame = 1; frame <= Math.ceil(0.36 * hz) + 1; frame++) {
      const fp = front.step(dt, held, false, shoreAiming(1e-323));
      const tp = body.step(dt, undefined, false, shoreAiming(0.001));
      expect(fp?.progress).toBe(tp?.progress);
      expect(held.visible).toBe(!shoreHidden(tp));
      expect(held.visible).toBe(frame >= Math.ceil(0.45 * 0.36 * hz));
    }
    front.step(dt, held, true, false);
    expect(front.step(dt, held, false, shoreAiming(0.02))).toBeUndefined();
    expect(held.visible).toBe(true);
  });
});
