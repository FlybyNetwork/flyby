import * as T from "three/webgpu";
import { expect, it } from "vitest";
import type { ViewmodelInput } from "./viewmodel.ts";
import { Crawl } from "./viewmodelCrawl.ts";

function rig() {
  const mount = new T.Group();
  const bone = (parent: T.Object3D, name: string, x: number, y: number, z: number) => {
    const b = new T.Bone();
    parent.add(b);
    b.name = name + "_l";
    b.position.set(x, y, z);
    return b;
  };
  const upper = bone(mount, "upperarm", -0.26, -0.17, 0);
  const elbow = bone(upper, "lowerarm", -0.05, -0.19, -0.18);
  const hand = bone(elbow, "hand", 0.12, 0.06, -0.22);
  for (const [i, name] of ["index", "middle", "ring", "pinky"].entries())
    bone(hand, name + "_01", 0.025 - 0.017 * i, 0, -0.065);
  const actor = mount.clone();
  const crawl = new Crawl(mount, actor);
  return { mount, crawl, hand, actor };
}

type Sample = Partial<ViewmodelInput>;
const water = { swim: "Under", swimFloor: true, grounded: true, lowered: 1, forward: 1.25, lateral: 0 } as const;
const dry = { stance: "stand", grounded: true, speed: 0, lowered: 0, ads: 0, reload: -1 } as const;
const press = (w: number): Sample => ({ climb: w, climbClip: "Mantle_Climb_64_Up", climbProgress: 0.43 });

function swimmer(rate = 60) {
  const { mount, crawl, hand, actor } = rig();
  // The source skeleton is in centimetres.
  actor.getObjectByName("hand_l")!.position.set(15, -10, 30);
  const dt = 1 / rate;
  function draw(s: Sample, reveal = false) {
    crawl.restore();
    if (reveal) crawl.resume(s);
    const transform = crawl.apply(dt, { ...dry, ...s } as ViewmodelInput, mount, new T.Matrix4()).clone();
    const point = hand.getWorldPosition(new T.Vector3()).applyMatrix4(transform);
    const q = new T.Quaternion().setFromRotationMatrix(transform);
    const palm = q.clone().multiply(hand.getWorldQuaternion(new T.Quaternion()));
    return { transform, point, palm, q, p: new T.Vector3().setFromMatrixPosition(transform) };
  }
  return { draw, crawl };
}

// Keep the body pose and the base mount identical, isolating the
// additive camera-space transform from the action underneath it.
for (const hz of [30, 60, 120]) {
  for (const what of ["reload", "climb out", "drop in", "reverse"] as const) {
    it("carries the stroke through " + what + " at " + hz + " Hz", () => {
      const { draw } = swimmer(hz);
      const leaving = what === "drop in";
      let last = draw({});
      let turn = 0,
        move = 0,
        peak = 0,
        hand = 0,
        palm = 0;
      for (let i = 0; i < 2 * hz; i++) {
        const t = i / hz - 0.65;
        const w = T.MathUtils.clamp(t * 4, 0, 1);
        const blocked = t >= 0 && t < 0.45;
        let sample: Sample = water;
        if (what === "reload" && blocked) sample = { ...water, reload: t };
        if (what === "climb out" && t >= 0) sample = press(w);
        if (what === "drop in") sample = { ...(t >= 0 ? water : {}), ...press(1 - w) };
        if (what === "reverse" && t >= 0)
          sample = t < 0.13 ? press(w) : { ...water, ...press(Math.max(0, 1.04 - 4 * t)) };
        const now = draw(sample);
        if (!leaving || i > 0) {
          turn = Math.max(turn, last.q.angleTo(now.q));
          move = Math.max(move, last.p.distanceTo(now.p));
          hand = Math.max(hand, last.point.distanceTo(now.point));
          palm = Math.max(palm, last.palm.angleTo(now.palm));
        }
        if (t < 0 && !leaving) peak = Math.max(peak, now.p.length());
        if (t > 0.3 && t < 0.44 && what === "reload") expect(now.p.length()).toBeLessThan(1e-6);
        last = now;
      }
      if (!leaving) expect(peak).toBeGreaterThan(0.1);
      if (what !== "climb out") expect(last.p.length()).toBeGreaterThan(0.1);
      expect(turn).toBeLessThan((0.068 * 60) / hz);
      expect(move).toBeLessThan((0.025 * 60) / hz);
      expect(hand).toBeLessThan((0.033 * 60) / hz);
      expect(palm).toBeLessThan((0.074 * 60) / hz);
    });
  }
}

for (const hz of [60, 120, 240]) {
  it("finishes a released climb after short water contact at " + hz + " Hz", () => {
    const edge = (y: number) => ({ ...press(1), climbProgress: 0.5, ledge: new T.Vector3(-0.13, y, -0.47) });
    for (const from of [press(1), edge(-0.11), edge(-0.22)]) {
      for (const wet of [1, Math.round(0.05 * hz), Math.round(0.16 * hz), hz]) {
        const { draw } = swimmer(hz);
        let prev = draw(from);
        for (let i = 0; i < hz * 0.6; i++) prev = draw(from);
        let hand = 0,
          palm = 0,
          turn = 0,
          move = 0;
        for (let i = 1; i <= hz * 0.75; i++) {
          const now = draw(i <= wet ? water : dry);
          hand = Math.max(hand, prev.point.distanceTo(now.point));
          palm = Math.max(palm, prev.palm.angleTo(now.palm));
          turn = Math.max(turn, prev.q.angleTo(now.q));
          move = Math.max(move, prev.p.distanceTo(now.p));
          prev = now;
        }
        expect(turn).toBeLessThan((0.064 * 60) / hz);
        expect(move).toBeLessThan((0.023 * 60) / hz);
        expect(hand).toBeLessThan((0.04 * 60) / hz);
        expect(palm).toBeLessThan((0.1 * 60) / hz);
        if (wet < hz) expect(prev.p.length()).toBeLessThan(1e-6);
      }
    }
  });
}

it("resumes at the visible depth on a first frame after switching views", () => {
  const { draw, crawl } = swimmer();
  for (const sample of [
    water,
    dry,
    { ...water, swim: "Surface" as const, swimFloor: false, swimVertical: 2 },
    dry,
    water,
  ]) {
    const first = draw(sample, true);
    for (let i = 0; i < 150; i++) draw(sample);
    const end = draw(sample);
    expect(first.q.angleTo(end.q)).toBeLessThan(1e-6);
    expect(first.p.distanceTo(end.p)).toBeLessThan(1e-6);
    expect(first.point.distanceTo(end.point)).toBeLessThan(1e-5);
  }
  expect(draw({ ...water, reload: 0.63 }, true).p.length()).toBeLessThan(1e-6);
  crawl.reset();
  expect(draw(dry).transform.equals(new T.Matrix4())).toBe(true);
});

for (const kind of ["step", "mantle"] as const) {
  it("keeps the last " + kind + " sample when the body clears traversal on water entry", () => {
    const a = swimmer(),
      b = swimmer();
    const from = {
      ...press(1),
      climbProgress: 0.96,
      climbClip: kind === "step" ? "Mantle_Step_16_Up" : "Mantle_Climb_64_Up",
    };
    let last = a.draw(from);
    for (let i = 0; i < 36; i++) {
      last = a.draw(from);
      b.draw(water);
    }
    for (let i = 1; i <= 36; i++) {
      const next = a.draw(water),
        ref = b.draw(water);
      expect(last.q.angleTo(next.q)).toBeLessThan(0.068);
      expect(last.p.distanceTo(next.p)).toBeLessThan(0.025);
      expect(last.point.distanceTo(next.point)).toBeLessThan(0.033);
      expect(last.palm.angleTo(next.palm)).toBeLessThan(0.08);
      if (i === 36) {
        expect(next.q.angleTo(ref.q)).toBeLessThan(0.0001);
        expect(next.p.distanceTo(ref.p)).toBeLessThan(0.0001);
      }
      last = next;
    }
    // A cut directly to another view must drop the previous reach.
    a.draw(from);
    const shown = a.draw(water, true),
      ref = b.draw(water, true);
    expect(shown.q.angleTo(ref.q)).toBeLessThan(0.0001);
    expect(shown.p.distanceTo(ref.p)).toBeLessThan(0.0001);
  });
}

it("distinguishes leaving the water on foot from starting a sprint", () => {
  const { crawl } = swimmer();
  for (const sprinting of [false, true]) {
    expect(crawl.wading(water)).toBe(true);
    for (const lowered of [1, 0.92, 0.71, 0.46, 0.13]) {
      expect(crawl.wading({ lowered, sprinting })).toBe(!sprinting);
    }
    expect(crawl.wading({ lowered: 0 })).toBe(false);
    expect(crawl.wading({ lowered: 0.44 })).toBe(false);
  }
  crawl.wading(water);
  crawl.reset();
  expect(crawl.wading({ lowered: 0.6 })).toBe(false);
});
