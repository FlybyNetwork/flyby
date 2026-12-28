import * as T from "three/webgpu";

const support = /^(lowerarm_twist_02|hand|(?:thumb|index|middle|ring|pinky)_(?:0[123]|metacarpal))_l$/;
const directions: T.Vector3[] = [];
for (const x of [-1, 0, 1])
  for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) directions.push(new T.Vector3(x, y, z));
type Witnesses = { limbs: number[][]; fallen: number[]; glove: number[]; soles: [number[], number[]] };
const cache = new WeakMap<T.BufferGeometry, Witnesses>();

// Keep the outermost vertices of each dressed segment in bind space.
// Re-evaluate only these points with the actual skin weights at runtime.
// Both arms are solved later, so they cannot prop up the whole torso.
function witnesses(mesh: T.SkinnedMesh) {
  const g = mesh.geometry;
  const known = cache.get(g);
  if (known) return known;
  const { skinIndex: j, skinWeight: w, position } = g.attributes;
  const limits = new Map<number, { at: number[]; value: number[] }>();
  const p = new T.Vector3();
  for (let i = 0; i < position.count; i++) {
    let index = 0,
      best = 0;
    for (let c = 0; c < 4; c++) {
      const weight = w.getComponent(i, c);
      if (weight > best) {
        best = weight;
        index = j.getComponent(i, c);
      }
    }
    const name = mesh.skeleton.bones[index].name;
    if (!name) continue;
    let ends = limits.get(index);
    if (!ends) {
      ends = { at: [], value: directions.map(() => -Infinity) };
      limits.set(index, ends);
    }
    p.fromBufferAttribute(position, i);
    for (let k = 0; k < directions.length; k++) {
      const h = p.dot(directions[k]);
      if (h > ends.value[k]) {
        ends.value[k] = h;
        ends.at[k] = i;
      }
    }
  }
  const limbs = Array.from({ length: 4 }, () => new Set<number>());
  const fallen = new Set<number>(),
    glove = new Set<number>(),
    soles: [Set<number>, Set<number>] = [new Set(), new Set()];
  for (const [j, { at }] of limits) {
    const joint = mesh.skeleton.bones[j].name;
    const side = /^(foot|ball)_([lr])$/.exec(joint)?.[2];
    const leg = /^(calf|ball|foot).*_([lr])$/.exec(joint);
    const arm = /^(lowerarm|hand|index|middle|thumb|ring|pinky).*_([lr])$/.exec(joint);
    const part = leg ?? arm;
    for (const i of at) {
      fallen.add(i);
      if (part) limbs[(arm ? 2 : 0) + (part[2] === "r" ? 1 : 0)].add(i);
      if (support.test(mesh.skeleton.bones[j].name)) glove.add(i);
      if (side) soles[side === "l" ? 0 : 1].add(i);
    }
  }
  const result: Witnesses = {
    limbs: limbs.map((set) => [...set]),
    fallen: [...fallen],
    glove: [...glove],
    soles: [[...soles[0]], [...soles[1]]],
  };
  cache.set(g, result);
  return result;
}

// Sole witnesses share only a few driving joints. Build each skinning
// matrix once per check, keeping the same weight order and bind transforms
// as getVertexPosition. A second check after IK must use the new bones.
function soleSkin(mesh: T.SkinnedMesh, ids: number[]) {
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
  const joints = new Map<number, T.Matrix4>();
  const points = ids.map((i) => {
    const rest = new T.Vector3().fromBufferAttribute(position, i);
    const weights: { weight: number; matrix: T.Matrix4 }[] = [];
    for (let k = 0; k < 4; k++) {
      const weight = skinWeight.getComponent(i, k);
      if (!weight) continue;
      const j = skinIndex.getComponent(i, k);
      if (!joints.has(j)) joints.set(j, new T.Matrix4());
      weights.push({ weight, matrix: joints.get(j)! });
    }
    return { rest, weights };
  });
  return { points, slots: [...joints] };
}
const soles = new WeakMap<number[], ReturnType<typeof soleSkin>>();
const boundPoint = new T.Vector4(),
  weightedPoint = new T.Vector4();

export class DressedSupport {
  private readonly meshes: T.SkinnedMesh[] = [];
  private readonly at = new T.Vector3();
  private readonly prior = [new Map<T.Object3D, T.Quaternion>(), new Map<T.Object3D, T.Quaternion>()];
  private readonly tracked = [false, false];
  private readonly joints;
  // Only reuse an ended, clamped clip. Death snapshots keep arriving
  // after the pose is static, including in a lobby full of players.
  private cached?: T.AnimationAction;
  private readonly origin = new T.Vector3();
  private readonly facing = new T.Quaternion();
  private readonly savedHips = new T.Vector3();
  private readonly savedJoints = Array.from({ length: 4 }, () => new T.Quaternion());
  private savedLand: ((x: number, z: number) => number) | null = null;
  private readonly pivot = new T.Vector3();
  private readonly along = new T.Vector3();
  private readonly axis = new T.Vector3();
  private readonly turn = new T.Quaternion();
  constructor(root: T.Object3D) {
    this.joints = ["thigh_l", "thigh_r", "upperarm_l", "upperarm_r"].map((name) => root.getObjectByName(name));
    root.traverse((o) => {
      if ((o as T.SkinnedMesh).isSkinnedMesh && o.name === "ArberrySlim") {
        this.meshes.push(o as T.SkinnedMesh);
      }
    });
  }
  private lastSurface: ((x: number, z: number) => number) | null = null;
  private readonly normal = new T.Vector3();
  private readonly inclination = new T.Quaternion();
  private aligning = false;
  // During flight the drawn body is level. Start from that pose at touchdown.
  airborne() {
    this.inclination.identity();
    this.aligning = true;
  }
  // Remote falls already have an eased rotation. A local fall has a
  // terrain sampler, even as the outgoing stance tilt decays to level.
  align(root: T.Object3D, tilt: T.Quaternion, land: ((x: number, z: number) => number) | null, dt = Infinity) {
    if (!this.meshes.length) return;
    const { x, z } = root.position;
    const normal = this.normal.set(0, 1, 0);
    if (land) {
      const dx = land(x + 0.25, z) - land(x - 0.25, z);
      const dz = land(x, z + 0.25) - land(x, z - 0.25);
      const up = this.at.set(-dx, 0.5, -dz).normalize();
      const target = this.turn.setFromUnitVectors(normal, up);
      if (!this.aligning) this.inclination.copy(tilt);
      const remaining = this.inclination.angleTo(target);
      if (remaining < 1e-6 || dt === Infinity) this.inclination.copy(target);
      else if (dt > 0)
        this.inclination.rotateTowards(target, Math.min(2.35 * dt, remaining * (1 - Math.exp(-10 * dt))));
    } else this.inclination.copy(tilt);
    this.aligning = true;
    normal.applyQuaternion(this.inclination);
    root.quaternion.premultiply(this.inclination);
  }
  // The lowest dressed surface can move from the soles to a glove,
  // backpack or helmet. Keep the game origin fixed. The raw mixer pose
  // is restored before every sample, so this cannot accumulate.
  fall(
    hips: T.Object3D,
    root: T.Object3D,
    land: ((x: number, z: number) => number) | null,
    weight: number,
    ended?: T.AnimationAction,
  ) {
    const origin = root.position;
    if (!this.meshes.length) return;
    const n = this.normal;
    // Remote clients stop supplying the height sampler when a fall
    // starts. The smoothed tilt is still almost level on frame one.
    // Keep the last live surface only while it agrees with the root.
    if (
      !land &&
      this.lastSurface &&
      n.y < 0.9999999999 &&
      Math.abs(this.lastSurface(origin.x, origin.z) - origin.y) < 0.04
    )
      land = this.lastSurface;
    if (
      ended &&
      this.cached === ended &&
      land === this.savedLand &&
      this.origin.equals(origin) &&
      Math.abs(this.facing.dot(root.quaternion)) > 0.999999999999
    ) {
      hips.position.copy(this.savedHips);
      for (let i = 0; i < this.joints.length; i++) this.joints[i]?.quaternion.copy(this.savedJoints[i]);
      return;
    }
    this.cached = undefined;
    this.syncSkin();
    hips.updateWorldMatrix(true, true);
    let shift = -Infinity;
    for (const mesh of this.meshes) {
      for (const i of witnesses(mesh).fallen) {
        const p = mesh.getVertexPosition(i, this.at).applyMatrix4(mesh.matrixWorld);
        const floor = land
          ? land(p.x, p.z)
          : origin.y - ((p.x - origin.x) * n.x + (p.z - origin.z) * n.z) / Math.max(0.1, n.y);
        shift = Math.max(shift, floor - p.y + 0.003);
      }
    }
    if (shift > 0) {
      hips.getWorldPosition(this.at).y += shift;
      hips.position.copy(hips.parent!.worldToLocal(this.at));
    }
    // Relax each limb into the support plane as the fall ends. Follow
    // the lowest distal surface, retaining the bend of knees and elbows.
    if (weight <= 0) return;
    for (const [index, joint] of this.joints.entries()) {
      if (!joint?.parent) continue;
      const pivot = joint.getWorldPosition(this.pivot);
      joint.updateWorldMatrix(false, true);
      const along = this.along.set(0, 0, 0);
      let count = 0;
      for (const mesh of this.meshes) {
        for (const i of witnesses(mesh).limbs[index]) {
          along.add(mesh.getVertexPosition(i, this.at).applyMatrix4(mesh.matrixWorld));
          count++;
        }
      }
      if (!count) continue;
      along
        .multiplyScalar(1 / count)
        .sub(pivot)
        .projectOnPlane(n);
      if (along.lengthSq() < 0.0025) continue;
      along.normalize();
      // In the plane of the swing each vertex follows a circle about
      // the joint. Use the earliest contact angle of all those circles.
      let angle = 0.65;
      for (const mesh of this.meshes) {
        for (const i of witnesses(mesh).limbs[index]) {
          const p = mesh.getVertexPosition(i, this.at).applyMatrix4(mesh.matrixWorld);
          const ground = land
            ? land(p.x, p.z)
            : origin.y - ((p.x - origin.x) * n.x + (p.z - origin.z) * n.z) / Math.max(0.1, n.y);
          const clearance = (p.y - ground - 0.005) * n.y;
          p.sub(pivot);
          const reach = p.dot(along),
            height = p.dot(n);
          if (reach <= 0.01) continue;
          if (clearance <= 0) {
            angle = 0;
            break;
          }
          const radius = Math.hypot(reach, height);
          const target = height - clearance;
          if (target <= -radius) continue;
          angle = Math.min(angle, Math.atan2(height, reach) - Math.asin(target / radius));
        }
      }
      if (angle > 0) {
        this.axis.crossVectors(n, along).applyQuaternion(joint.parent.getWorldQuaternion(this.turn).invert());
        joint.quaternion.premultiply(this.turn.setFromAxisAngle(this.axis, angle * weight));
      }
    }
    if (ended) {
      this.cached = ended;
      this.savedHips.copy(hips.position);
      this.origin.copy(origin);
      this.facing.copy(root.quaternion);
      this.savedLand = land;
      for (let i = 0; i < this.joints.length; i++) {
        const joint = this.joints[i];
        if (joint) this.savedJoints[i].copy(joint.quaternion);
      }
    }
  }
  private readonly strides = [0, 1].map(() => ({ frames: 0, last: new T.Vector3(), velocity: new T.Vector3() }));
  private readonly goal = new T.Vector3();
  private readonly delta = new T.Vector3();
  // updateWorldMatrix does not refresh a SkinnedMesh's inverse bind
  // matrix. Use the same transform as the draw after a moving-root tick.
  syncSkin() {
    for (const mesh of this.meshes) {
      mesh.updateWorldMatrix(true, false);
      mesh.updateMatrixWorld(true);
    }
  }
  private droppingAtSpawn = false;
  // An actor first seen falling has no take-off to blend from. Protect
  // the soles immediately until this first uninterrupted descent ends.
  initialDrop(first: boolean, descending: boolean) {
    this.droppingAtSpawn = descending && (first || this.droppingAtSpawn);
    return this.droppingAtSpawn;
  }
  private descending = 0;
  private takeoff?: number;
  // The simulation root rises through a climb. Keep the launch surface
  // fixed beneath the trailing foot until it actually leaves the floor.
  floorAt(height: number, crossing: boolean) {
    if (!crossing) this.takeoff = height;
    return Math.min(this.takeoff ?? height, height);
  }
  private pressed = 0;
  private approach = 0;
  // A forward run can stop against the obstacle several ticks before
  // the traversal pose arrives. Keep the leading knee inside its stance.
  stopAt(dt: number, forward: number, right: number, pushing: boolean) {
    if (forward > 0.5) this.approach = 0.2;
    this.approach = Math.max(0, this.approach - dt);
    const stopped = pushing && Math.hypot(forward, right) < 0.05 && this.approach > 0;
    this.pressed = T.MathUtils.clamp(this.pressed + (stopped ? dt : -dt) * 10, 0, 1);
    return this.pressed;
  }
  clearKnee(
    thigh: T.Object3D,
    side: 0 | 1,
    root: T.Vector3,
    yaw: number,
    tr: { clip: string; heading: number; ledge?: number; palm?: T.Vector3 | null } | null,
  ) {
    if (!this.meshes.length) return;
    const up = tr?.clip.endsWith("_Up") && tr.palm && tr.ledge !== undefined;
    if (!up && !this.pressed) return;
    const heading = up ? tr!.heading : yaw;
    const x = Math.sin(heading),
      z = Math.cos(heading);
    const front = up ? tr!.palm! : root;
    const margin = up ? 0.12 : -0.3;
    const top = up ? tr!.ledge! : Infinity;
    let angle = 0;
    thigh.updateWorldMatrix(true, true);
    thigh.getWorldPosition(this.pivot);
    for (const mesh of this.meshes) {
      mesh.updateWorldMatrix(true, false);
      for (const i of witnesses(mesh).limbs[side]) {
        const p = mesh.getVertexPosition(i, this.at).applyMatrix4(mesh.matrixWorld);
        const depth = (front.x - p.x) * x + (front.z - p.z) * z + margin + 0.04;
        if (depth <= 0 || p.y >= top) continue;
        const turn = depth / Math.max(0.22, this.pivot.y - p.y);
        angle = Math.max(angle, turn * (up ? T.MathUtils.smoothstep(top - p.y, 0, 0.03) : this.pressed));
      }
    }
    if (angle > 0) {
      this.axis.set(-z, 0, x).applyQuaternion(thigh.parent!.getWorldQuaternion(this.basis).invert());
      thigh.quaternion.premultiply(this.turn.setFromAxisAngle(this.axis, Math.min(0.68, angle * 1.1)));
    }
  }
  // Upward traversals finish on a solid top. The game supplies the
  // palm target 12 cm in from the lip. Approach it on a short ramp to
  // avoid a vertical snap at the edge. Over-vaults have no landing here.
  climbSurface(
    floor: number,
    height: number,
    tr: { clip: string; heading: number; ledge?: number; palm?: T.Vector3 | null },
  ) {
    const { palm, ledge, heading } = tr;
    if (!palm || ledge === undefined || !tr.clip.endsWith("_Up") || ledge <= floor) return null;
    const rise = T.MathUtils.smoothstep((height - floor) / (ledge - floor), 0.54, 0.92);
    if (!rise) return null;
    const dx = -Math.sin(heading),
      dz = -Math.cos(heading);
    return (x: number, z: number) => {
      const depth = (x - palm.x) * dx + (z - palm.z) * dz + 0.12;
      return floor + rise * Math.max(0, ledge - floor + Math.min(0, depth) * 4);
    };
  }
  // As a fall approaches the landing pose, feed a gradually rising
  // support plane into the same solver that will take over on contact.
  landing(airborneDescent: boolean, dt: number) {
    this.descending = airborneDescent ? Math.min(0.12, this.descending + dt) : 0;
    return 0.3 * (1 - T.MathUtils.smoothstep(this.descending, 0, 0.12));
  }
  resetStride() {
    for (const s of this.strides) s.frames = 0;
  }
  reset() {
    this.droppingAtSpawn = false;
    this.aligning = false;
    this.pressed = this.approach = 0;
    this.takeoff = undefined;
    this.descending = 0;
    this.cached = undefined;
    this.savedLand = null;
    this.lastSurface = null;
    this.releaseFeet();
    this.resetStride();
  }

  // The seated boot solver uses the same moving frame as the gait.
  // Rebase the velocity as well as the endpoint before its next sample.
  turnStride(delta: T.Quaternion) {
    for (const stride of this.strides)
      if (stride.frames) {
        stride.last.applyQuaternion(delta);
        stride.velocity.applyQuaternion(delta);
      }
  }
  // On the last step an obstacle can stop the root while the planted
  // ankle is still travelling. For an already seated boot, limit motion
  // relative to the character, so root stops do not become foot jolts.
  // For a separate obstacle solve use world velocity instead and
  // give the sole priority over the velocity limit at contact.
  stride(
    thigh: T.Object3D,
    foot: T.Object3D,
    side: 0 | 1,
    dt: number,
    floor: number,
    origin?: T.Vector3,
    residual = 0,
  ) {
    const { frames, last, velocity } = this.strides[side];
    if (!this.meshes.length || dt <= 0) return;
    const goal = foot.getWorldPosition(this.goal);
    if (origin) goal.sub(origin);
    const bottom = goal.y + (origin ? residual : this.boot(thigh, side, floor, null));
    let moved = false;
    if (frames >= 2) {
      const change = this.delta
        .subVectors(goal, last)
        .multiplyScalar(1 / dt)
        .sub(velocity);
      if (change.lengthSq() > 64) {
        goal.copy(last).addScaledVector(change.setLength(8).add(velocity).clampLength(0, 13), dt);
        moved = true;
      }
    }
    if (goal.y < bottom) {
      goal.y = bottom;
      moved = true;
    }
    if (origin) goal.add(origin);
    return moved ? goal : undefined;
  }
  endStride(foot: T.Object3D, side: 0 | 1, dt: number, origin?: T.Vector3) {
    const s = this.strides[side],
      at = foot.getWorldPosition(this.at);
    if (origin) at.sub(origin);
    if (s.frames++ && dt > 0) s.velocity.subVectors(at, s.last).multiplyScalar(1 / dt);
    s.last.copy(at);
  }
  releaseFeet() {
    this.tracked.fill(false);
  }
  constrain(side: 0 | 1, leg: { bone: T.Object3D }[], dt: number) {
    if (!this.tracked[side] || dt <= 0) return false;
    let affected = false;
    const cache = this.prior[side];
    for (const { bone } of leg) {
      const q = bone.quaternion,
        previous = cache.get(bone);
      const step = previous?.angleTo(q) ?? 0;
      if (previous && step > 14.4 * dt) {
        const fraction = (14.4 * dt) / step;
        q.slerp(previous, 1 - fraction);
        affected = true;
      }
    }
    return affected;
  }
  remember(side: 0 | 1, leg: { bone: T.Object3D }[]) {
    if (!this.meshes.length) return;
    const cache = this.prior[side];
    for (const { bone } of leg) {
      const previous = cache.get(bone);
      if (previous) previous.copy(bone.quaternion);
      else cache.set(bone, bone.quaternion.clone());
    }
    this.tracked[side] = true;
  }
  private readonly low = new T.Vector3();
  private readonly basis = new T.Quaternion();
  // An ankle speed correction can spend the remaining rotation of the
  // foot. Share any lift still needed across joints with room to turn.
  finishStep(
    side: 0 | 1,
    leg: { bone: T.Object3D }[],
    dt: number,
    floor: number,
    land: ((x: number, z: number) => number) | null,
  ) {
    if (!this.constrain(side, leg, dt)) return;
    for (let pass = 0; pass < 4; pass++) {
      const lift = this.boot(leg[0].bone, side, floor, land);
      if (lift < 0.003) break;
      for (let i = 0; i < 3; i++) {
        const joint = leg[i].bone;
        this.along.subVectors(this.low, joint.getWorldPosition(this.pivot));
        this.axis.set(-this.along.z, 0, this.along.x);
        const radius = this.axis.length();
        if (radius < 0.025) continue;
        this.axis.normalize().applyQuaternion(joint.getWorldQuaternion(this.basis).invert());
        joint.quaternion.multiply(this.turn.setFromAxisAngle(this.axis, Math.min(0.16, (0.5 * lift) / radius)));
      }
      this.constrain(side, leg, dt);
    }
  }
  // Ankle and toe centres don't account for sole thickness. Keep
  // the authored swing above the ground and lift only a sunken boot.
  boot(thigh: T.Object3D, side: 0 | 1, floor: number, land?: ((x: number, z: number) => number) | null) {
    if (!this.meshes.length) return 0;
    let lift = 0;
    thigh.updateWorldMatrix(true, true);
    for (const mesh of this.meshes) {
      mesh.updateWorldMatrix(true, false);
      const ids = witnesses(mesh).soles[side];
      if (!ids.length) continue;
      if (mesh.morphTargetInfluences?.length) {
        for (const i of ids) {
          const p = mesh.getVertexPosition(i, this.at).applyMatrix4(mesh.matrixWorld);
          const depth = (land ? land(p.x, p.z) : floor) - p.y + 0.003;
          if (depth > lift) {
            this.low.copy(p);
            lift = depth;
          }
        }
        continue;
      }
      let skin = soles.get(ids);
      if (!skin) {
        skin = soleSkin(mesh, ids);
        soles.set(ids, skin);
      }
      const { bones, boneInverses } = mesh.skeleton;
      for (const [j, matrix] of skin.slots) matrix.multiplyMatrices(bones[j].matrixWorld, boneInverses[j]);
      for (const { rest, weights } of skin.points) {
        boundPoint.set(rest.x, rest.y, rest.z, 1).applyMatrix4(mesh.bindMatrix);
        const p = this.at.set(0, 0, 0);
        for (const { weight, matrix } of weights) {
          weightedPoint.copy(boundPoint).applyMatrix4(matrix);
          p.x += weightedPoint.x * weight;
          p.y += weightedPoint.y * weight;
          p.z += weightedPoint.z * weight;
        }
        p.applyMatrix4(mesh.bindMatrixInverse).applyMatrix4(mesh.matrixWorld);
        const depth = (land ? land(p.x, p.z) : floor) - p.y + 0.003;
        if (depth > lift) {
          this.low.copy(p);
          lift = depth;
        }
      }
    }
    return lift;
  }

  /** The land and the lean a standing body was last shown with, which a fall begins from. */
  stand(land?: ((x: number, z: number) => number) | null, tilt?: T.Quaternion) {
    // On the first dead frame the caller has already updated the stance
    // tilt. Seed the blend from the last frame actually shown.
    this.aligning = !!tilt;
    if (tilt) this.inclination.copy(tilt);
    this.lastSurface = land ?? null;
  }
}
