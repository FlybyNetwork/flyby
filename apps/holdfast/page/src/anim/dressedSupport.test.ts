import { Locomotion } from "./locomotion.ts";
import { expect, it } from "vitest";
import * as T from "three/webgpu";
import { DressedSupport } from "./dressedSupport.ts";

function actor() {
  const root = new T.Group(),
    hips = new T.Bone(),
    hand = new T.Bone();
  hips.name = "pelvis";
  hand.name = "hand_l";
  root.add(hips);
  hips.add(hand);
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute([0, -0.08, 0, 0, -0.25, 0, 0.1, 0, 0], 3));
  g.setAttribute("skinWeight", new T.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  g.setAttribute("skinIndex", new T.Uint16BufferAttribute([0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0], 4));
  const mesh = new T.SkinnedMesh(g);
  mesh.name = "ArberrySlim";
  root.add(mesh);
  root.updateMatrixWorld(true);
  mesh.bind(new T.Skeleton([hips, hand]));
  return { hips, mesh, root, solve: new DressedSupport(root) };
}

for (const swim of ["Surface", "Under"] as const) {
  it("forgets both planted strides on entry to " + swim, () => {
    const { root, hips } = actor(),
      dt = 1 / 60;
    const clip = "MM_Common_swim1h_" + swim + "_Idle";
    const motion = new Locomotion(root, new Map([[clip, new T.AnimationClip(clip, 1, [])]]));
    const support = motion["dressedSupport"];
    const ankle = new T.Object3D();
    for (const side of [0, 1] as const) {
      ankle.position.x = side ? -0.5 : 0.5;
      for (let i = 0; i < 3; i++) support.endStride(ankle, side, dt, root.position);
      ankle.position.x = 0;
      expect(support.stride(hips, ankle, side, dt, 0, root.position)).toBeDefined();
    }
    expect(
      motion.update(dt, {
        swim,
        stance: "stand",
        grounded: false,
        rising: false,
        sprinting: false,
        yaw: 0,
        pitch: 0,
        ads: false,
        traverse: null,
        pushing: false,
        forward: 0,
        right: 0,
      }),
    ).toBe(clip);
    // The first dry sample must use today's ankle positions.
    for (const side of [0, 1] as const) {
      expect(support.stride(hips, ankle, side, dt, 0, root.position)).toBeUndefined();
    }
  });
}

it("keeps both boot solve passes within a single rotation budget and releases it for the next pose", () => {
  const { solve } = actor(),
    bone = new T.Bone(),
    leg = [{ bone }];
  solve.remember(0, leg);
  for (const yaw of [1, 1.2]) {
    bone.rotation.y = yaw;
    expect(solve.constrain(0, leg, 1 / 60)).toBe(true);
    expect(bone.rotation.y).toBeCloseTo(0.24, 6);
  }
  solve.remember(0, leg);
  bone.rotation.y = 1;
  expect(solve.constrain(0, leg, 1 / 60)).toBe(true);
  expect(bone.rotation.y).toBeCloseTo(0.48, 6);
  solve.releaseFeet();
  bone.rotation.y = -1;
  expect(solve.constrain(0, leg, 1 / 60)).toBe(false);
  expect(bone.rotation.y).toBeCloseTo(-1, 6);
});

it("keeps blended sole samples exact on a moving root and after a second ankle turn", () => {
  const { mesh, hips, root, solve } = actor();
  hips.name = "foot_l";
  const g = mesh.geometry;
  g.getAttribute("skinIndex").setXYZW(0, 0, 1, 0, 0);
  g.getAttribute("skinWeight").setXYZW(0, 0.625, 0.375, 0, 0);
  const at = new T.Vector3(),
    land = (x: number, z: number) => 2 + 0.03 * x - 0.02 * z;
  for (const angle of [0, 0.18, -0.32, 0]) {
    root.position.set(3 + angle, 0.8, 11 - angle);
    root.rotation.y = angle;
    mesh.skeleton.bones[1].rotation.x = angle;
    for (const turn of [-0.1, 0.022]) {
      hips.rotation.z = turn;
      root.updateMatrixWorld(true);
      let expected = 0;
      for (const i of [0, 2]) {
        mesh.getVertexPosition(i, at).applyMatrix4(mesh.matrixWorld);
        expected = Math.max(expected, land(at.x, at.z) - at.y + 0.003);
      }
      expect(solve.boot(hips, 0, 0, land)).toBe(expected);
    }
  }
});

it("measures the correct sole and leaves the other boot unconstrained", () => {
  const { solve, mesh, hips } = actor();
  hips.name = "foot_l";
  expect(solve.boot(hips, 0, 0)).toBeCloseTo(0.083, 6);
  expect(solve.boot(hips, 1, 0)).toBe(0);
  expect(solve.boot(hips, 0, 0, () => 0.1)).toBeCloseTo(0.183, 6);
  expect(mesh.position.y).toBe(0);
});

it("refreshes the attached skin before the draw when the root rises", () => {
  const { root, hips, solve } = actor();
  hips.name = "foot_l";
  root.position.y = 0.06;
  solve.syncSkin();
  const before = solve.boot(hips, 0, 0);
  root.updateMatrixWorld(true);
  expect(before).toBeCloseTo(0.023, 6);
  expect(solve.boot(hips, 0, 0)).toBeCloseTo(before, 6);
});

it("absorbs a sudden stop in ankle travel and forgets it on restart", () => {
  const { hips, solve } = actor();
  hips.name = "foot_l";
  const dt = 1 / 60;
  hips.position.y = 0.2;
  solve.endStride(hips, 0, dt);
  hips.position.x = 0.18;
  solve.endStride(hips, 0, dt);
  expect(solve.stride(hips, hips, 0, dt, 0)?.x).toBeGreaterThan(0.18);
  solve.reset();
  expect(solve.stride(hips, hips, 0, dt, 0)).toBeUndefined();
});

it("seats the lowest glove against a sloped plane without moving the actor or accumulating height", () => {
  for (const local of [false, true]) {
    const { root, solve, hips, mesh } = actor();
    root.position.set(10, 2, -7);
    const before = root.position.clone();
    const normal = new T.Vector3(-0.2, 1, 0.1).normalize(),
      up = new T.Vector3(0, 1, 0);
    const tilt = local ? new T.Quaternion() : new T.Quaternion().setFromUnitVectors(up, normal);
    const surface = (x: number, z: number) => 2 + 0.2 * (x - 10) - 0.1 * (z + 7);
    const land = local ? surface : null;
    solve.align(root, tilt, land);
    expect(up.applyQuaternion(root.quaternion).distanceTo(normal)).toBeLessThan(1e-6);
    for (let i = 0; i < 2; i++) {
      solve.fall(hips, root, land, 1);
      root.updateMatrixWorld(true);
      const world = mesh.getVertexPosition(1, new T.Vector3()).applyMatrix4(mesh.matrixWorld);
      expect(world.y - surface(world.x, world.z)).toBeCloseTo(0.003, 6);
      expect(root.position.toArray()).toEqual(before.toArray());
    }
  }
});

it("keeps the slope through a decaying stance tilt and eases from level on landing", () => {
  for (const hz of [30, 60, 120])
    for (const airborne of [true, false]) {
      const { root, solve, hips } = actor(),
        dt = 1 / hz;
      const target = new T.Quaternion().setFromUnitVectors(
        new T.Vector3(0, 1, 0),
        new T.Vector3(-0.32, 1, 0.13).normalize(),
      );
      const tilt = target.clone().slerp(new T.Quaternion(), 0.35),
        prior = tilt.clone();
      if (airborne) {
        solve.airborne();
        prior.identity();
      }
      const ground = (x: number, z: number) => 0.32 * x - 0.13 * z;
      if (!airborne) solve.stand(ground, tilt);
      let remaining = prior.angleTo(target);
      for (let k = 0; k < 2 * hz; k++) {
        tilt.slerp(new T.Quaternion(), dt * 8);
        root.quaternion.identity();
        solve.align(root, tilt, ground, dt);
        expect(root.quaternion.angleTo(prior)).toBeLessThan(2.36 * dt);
        const angle = root.quaternion.angleTo(target);
        expect(angle).toBeLessThanOrEqual(remaining + 1e-6);
        prior.copy(root.quaternion);
        remaining = angle;
      }
      expect(remaining).toBeLessThan(1e-6);
      solve.reset();
      root.quaternion.identity();
      solve.align(root, new T.Quaternion(), ground, dt);
      expect(root.quaternion.angleTo(target)).toBeGreaterThan(0.2);
    }
});

it("relaxes an unsupported limb after impact and preserves contact on replay", () => {
  const root = new T.Group(),
    hips = new T.Bone(),
    thigh = new T.Bone(),
    foot = new T.Bone();
  hips.name = "pelvis";
  thigh.name = "thigh_l";
  foot.name = "foot_l";
  root.add(hips);
  hips.add(thigh);
  thigh.add(foot);
  thigh.position.set(0, 0.15, 0);
  foot.position.set(0, 0, 0.65);
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute([0, -0.08, 0, 0, 0.11, 0.65], 3));
  g.setAttribute("skinWeight", new T.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0], 4));
  g.setAttribute("skinIndex", new T.Uint16BufferAttribute([0, 0, 0, 0, 2, 0, 0, 0], 4));
  const mesh = new T.SkinnedMesh(g);
  mesh.name = "ArberrySlim";
  root.add(mesh);
  root.updateMatrixWorld(true);
  mesh.bind(new T.Skeleton([hips, thigh, foot]));
  const solve = new DressedSupport(root);
  solve.align(root, new T.Quaternion(), null);
  solve.fall(hips, root, null, 0);
  expect(thigh.rotation.x).toBe(0);
  for (let i = 0; i < 2; i++) {
    solve.fall(hips, root, null, 1);
    root.updateMatrixWorld(true);
    expect(mesh.getVertexPosition(1, new T.Vector3()).applyMatrix4(mesh.matrixWorld).y).toBeCloseTo(0.005, 5);
  }
});

it("uses the outgoing terrain until the slope rotation catches up and forgets it on restart", () => {
  const { solve, root, hips, mesh } = actor();
  const land = (x: number) => 0.25 * x;
  const tilt = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), 0.02);
  const sample = () => {
    root.quaternion.identity();
    hips.position.set(0.3, 0, 0);
    solve.align(root, tilt, null);
    solve.fall(hips, root, null, 0);
    root.updateMatrixWorld(true);
    return mesh.getVertexPosition(1, new T.Vector3()).applyMatrix4(mesh.matrixWorld);
  };
  solve.stand(land);
  const first = sample();
  expect(first.y - land(first.x)).toBeCloseTo(0.003, 5);
  solve.reset();
  const after = sample();
  expect(after.y - Math.tan(0.02) * after.x).toBeCloseTo(0.003, 5);
});

it("reuses only a frozen pose on the same surface and forgets it when moved", () => {
  const { root, solve, mesh, hips } = actor();
  const action = new T.AnimationMixer(root).clipAction(new T.AnimationClip("rest", 1, []));
  let hits = 0;
  const read = mesh.getVertexPosition.bind(mesh);
  mesh.getVertexPosition = (i, v) => {
    hits++;
    return read(i, v);
  };
  solve.align(root, new T.Quaternion(), null);
  solve.fall(hips, root, null, 1, action);
  const height = hips.position.y,
    initial = hits;
  expect(initial).toBeGreaterThan(0);
  hips.position.y = 0;
  solve.fall(hips, root, null, 1, action);
  expect(hits).toBe(initial);
  expect(hips.position.y).toBe(height);
  root.position.x = 1;
  solve.fall(hips, root, null, 1, action);
  expect(hits).toBeGreaterThan(initial);
  const moved = hits;
  solve.reset();
  solve.fall(hips, root, null, 1, action);
  expect(hits).toBeGreaterThan(moved);
});

it("replays a fresh arm pose and clock after a long take", () => {
  const root = new T.Group(),
    shoulder = new T.Bone();
  shoulder.name = "clavicle_r";
  shoulder.rotation.z = 0.25;
  root.add(shoulder);
  const rest = shoulder.quaternion.clone();
  const motion = new Locomotion(root, new Map());
  const arm = motion["arms"].find((a) => a.bone === shoulder)!;
  motion["mixer"].update(480);
  arm.held.setFromAxisAngle(new T.Vector3(1, 0, 0), 0.4);
  shoulder.rotation.z = -0.3;
  motion.restart();
  expect(motion["mixer"].time).toBe(0);
  expect(arm.held.toArray()).toEqual(rest.toArray());
});

it("starts a falling character with supported soles and preserves subsequent jump easing", () => {
  const { solve } = actor();
  expect(solve.initialDrop(true, true)).toBe(true);
  for (let i = 0; i < 12; i++) expect(solve.initialDrop(false, true)).toBe(true);
  expect(solve.initialDrop(false, false)).toBe(false);
  expect(solve.initialDrop(false, true)).toBe(false);
  expect(solve.landing(true, 0.06)).toBeCloseTo(0.15);
  solve.reset();
  expect(solve.initialDrop(true, false)).toBe(false);
  expect(solve.initialDrop(false, true)).toBe(false);
  expect(solve.initialDrop(true, true)).toBe(true);
  solve.reset();
  expect(solve.initialDrop(false, true)).toBe(false);
});

it("eases the contact plane into a descent and resets for the next one", () => {
  const { solve } = actor();
  expect(solve.landing(true, 0.06)).toBeCloseTo(0.15);
  expect(solve.landing(true, 0.06)).toBe(0);
  expect(solve.landing(false, 0.01)).toBeCloseTo(0.3);
  solve.landing(true, 0.17);
  solve.reset();
  expect(solve.landing(true, 0.06)).toBeCloseTo(0.15);
});

it("limits root-relative stride changes on a seated boot when the root stops", () => {
  const { root, hips, solve } = actor();
  const dt = 1 / 60;
  hips.position.y = 0.1;
  solve.endStride(hips, 0, dt, root.position);
  root.position.z = 0.15;
  solve.endStride(hips, 0, dt, root.position);
  hips.position.z = 0.22;
  const goal = solve.stride(hips, hips, 0, dt, 0, root.position)!;
  expect(goal.z).toBeCloseTo(0.15 + dt * 8);
  expect(goal.y).toBeGreaterThanOrEqual(0.1);
});

it("holds the launch floor while the root rises and lets a released pose descend", () => {
  const { solve } = actor();
  expect(solve.floorAt(2, false)).toBe(2);
  expect(solve.floorAt(2.8, true)).toBe(2);
  expect(solve.floorAt(1.8, true)).toBe(1.8);
  expect(solve.floorAt(3, false)).toBe(3);
  solve.reset();
  expect(solve.floorAt(4, true)).toBe(4);
});

it("takes the destination surface only on upward climbs and follows approach heading", () => {
  const { solve } = actor();
  const tr = { clip: "Mantle_Climb_64_Up", heading: Math.PI / 2, palm: new T.Vector3(1, 3.04, 0), ledge: 3 };
  expect(solve.climbSurface(2, 2, tr)).toBeNull();
  expect(solve.climbSurface(2, 3, { ...tr, palm: null })).toBeNull();
  expect(solve.climbSurface(2, 3, { ...tr, clip: "Mantle_Step_32_Over" })).toBeNull();
  const ground = solve.climbSurface(2, 3, tr)!;
  expect(ground(1.12, 0)).toBeCloseTo(3);
  expect(ground(1.22, 0)).toBeCloseTo(2.6);
  expect(ground(2, 0)).toBeCloseTo(2);
});

it("only anticipates contact on an interrupted forward stride and releases the knee", () => {
  const { solve } = actor();
  expect(solve.stopAt(0.05, 0, 0, true)).toBe(0);
  expect(solve.stopAt(0.05, 2, 0, true)).toBe(0);
  expect(solve.stopAt(0.05, 0, 0, true)).toBeCloseTo(0.5);
  expect(solve.stopAt(0.05, 0, 0, true)).toBe(1);
  expect(solve.stopAt(0.05, 0, 0, false)).toBeCloseTo(0.5);
  solve.reset();
  expect(solve.stopAt(0.05, 0, 0, true)).toBe(0);
});

it("keeps the remaining vertical correction after a constrained step", () => {
  const { root, hips, solve } = actor();
  hips.position.y = 0.2;
  const goal = solve.stride(hips, hips, 0, 1 / 60, 0, root.position, 0.06);
  expect(goal?.y).toBeCloseTo(0.26);
});

it("cushions a short first descent without planting a moving body or changing later jumps", () => {
  const air = "MM_Common_Strafe_In_Place_Jump_Air_F_02",
    idle = "MM_Common_Stand_Idle_01";
  const land = "MM_Common_Strafe_Shuffle_Jump_Land_F",
    walk = "MM_Common_Strafe_Walk_F_01";
  const root = new T.Group();
  const motion = new Locomotion(
    root,
    new Map([air, idle, land, walk].map((name) => [name, new T.AnimationClip(name, 4, [])])),
  );
  for (const hz of [60, 144, 240]) {
    const tick = (grounded: boolean, forward = 0, rising = false) =>
      motion.update(1 / hz, {
        stance: "stand",
        grounded,
        rising,
        forward,
        right: 0,
        pushing: forward > 0,
        sprinting: false,
        yaw: 0,
        pitch: 0,
        ads: false,
        traverse: null,
      });
    const fall = (height: number, seconds: number, speed = 0) => {
      const n = Math.round(hz * seconds);
      for (let f = 0; f < n; f++) {
        root.position.y = 11 + height * (1 - (f / n) ** 2);
        tick(false, speed);
      }
      root.position.y = 11;
      return tick(true, speed);
    };
    motion.restart();
    expect(fall(0.46, 0.23)).toBe(land);
    expect(tick(true, 1.3)).toBe(walk);
    motion.restart();
    expect(fall(0.46, 0.23, 1.3)).toBe(walk);
    motion.restart();
    expect(fall(0.09, 0.1)).toBe(idle);
    expect(fall(0.46, 0.23)).toBe(idle);
    motion.restart();
    expect(fall(0.46, 0.02)).toBe(idle);
    motion.restart();
    root.position.y = 14;
    tick(false);
    motion.restart();
    expect(fall(0.46, 0.23)).toBe(land);
    for (let f = 0; f < hz; f++) tick(true);
    tick(false, 0, true);
    expect(fall(1, 0.4)).toBe(land);
  }
});
