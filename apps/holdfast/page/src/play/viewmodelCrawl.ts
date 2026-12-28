import { SwimReach } from "../anim/swimPosture.ts";
import * as THREE from "three/webgpu";
import { ClimbArm, PushPalm } from "../anim/climbArm.ts";
import type { ViewmodelInput } from "./viewmodel.ts";

// The body's chest crawl covers about 1.33 m per pair of strokes.
// Counter the hands in camera space, compressing the body's reach so
// the recovering wrist stays in front of the near plane. No camera bob.
export class Crawl {
  private readonly right?: SwimArm;
  private pushPalm: PushPalm;
  private climbArm: ClimbArm;
  private swim = 0;
  private returning = false;
  private shown = false;
  private strokeOffset = new THREE.Matrix4();
  private strokePalm = new THREE.Quaternion();
  private lastContact = 0;
  private dropping = false;
  private lipWeight = 0;
  private lipInput = new THREE.Vector3();
  private lastProgress = 0;
  private lastRise = 0;
  private lastSpan = 0;
  private readonly water = new SwimReach();
  private swimReach = new THREE.Vector3();
  private swimFrame = new THREE.Quaternion();
  private immersion = 0;
  private impact = 0;
  private side = 0;
  private airborne = 0;
  private landing = 0;
  private movement = new THREE.Matrix4();
  private gesturePalm = new THREE.Quaternion();
  private stepping = false;
  private shortStep = false;
  private boosting = false;
  private shoulder: THREE.Object3D;
  private source: THREE.Object3D;
  private relative = new THREE.Vector3();
  private origin = new THREE.Vector3();
  private ledge = new THREE.Vector3();
  private angle = new THREE.Euler();
  private offset = new THREE.Matrix4();
  private local = new THREE.Matrix4();
  private goal = new THREE.Vector3();
  private inverse = new THREE.Matrix4();
  private arm: THREE.Object3D[];
  private previous: THREE.Quaternion[];
  private anchor = new THREE.Vector3();
  private pole = new THREE.Vector3();
  private moved = false;
  private bindInverse?: THREE.Quaternion;
  private twist = new THREE.Quaternion();
  private axis = new THREE.Vector3();
  private palmForward = new THREE.Vector3();
  private direction = new THREE.Vector3();
  private palm = new THREE.Quaternion();
  private rotation = new THREE.Quaternion();
  private fingers: {
    bone: THREE.Object3D;
    source: THREE.Object3D;
    open?: THREE.Quaternion;
    curl: THREE.Quaternion;
    before: THREE.Quaternion;
  }[] = [];

  constructor(
    rig: THREE.Object3D,
    private actor: THREE.Object3D,
    private bodyRig = false,
  ) {
    if (rig.getObjectByName("hand_r") && actor.getObjectByName("hand_r")) this.right = new SwimArm(rig, actor);
    this.shoulder = actor.getObjectByName("upperarm_l")!;
    this.source = actor.getObjectByName("hand_l")!;
    this.arm = ["upperarm_l", "lowerarm_l", "hand_l"].map((name) => rig.getObjectByName(name)!);
    this.climbArm = new ClimbArm(this.arm);
    this.previous = this.arm.map(() => new THREE.Quaternion());
    const hand = this.arm[2];
    this.pushPalm = new PushPalm(hand);
    // The sleeve closes in the skin's bind pose. A held pose can already
    // have substantial wrist twist, so use the skin as the neutral frame.
    rig.traverse((node) => {
      const mesh = node as THREE.SkinnedMesh;
      if (!mesh.isSkinnedMesh || this.bindInverse) return;
      const { bones, boneInverses } = mesh.skeleton;
      const wrist = bones.indexOf(hand as THREE.Bone),
        elbow = bones.indexOf(this.arm[1] as THREE.Bone);
      if (wrist < 0 || elbow < 0) return;
      const bind = boneInverses[wrist].clone().multiply(boneInverses[elbow].clone().invert());
      this.bindInverse = new THREE.Quaternion().setFromRotationMatrix(bind).normalize();
    });
    const knuckle = (n: string) =>
      hand.worldToLocal(hand.getObjectByName(n + "_01_l")!.getWorldPosition(new THREE.Vector3()));
    const back = knuckle("middle").normalize().negate();
    this.palmForward.copy(back).negate();
    const across = knuckle("index").sub(knuckle("pinky"));
    const up = back.clone().cross(across).normalize();
    this.palm.setFromRotationMatrix(new THREE.Matrix4().makeBasis(across.crossVectors(up, back), up, back)).invert();
    this.palm.premultiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.29, -0.12, 0)));
    hand.traverse((bone) => {
      if (bone === hand || !(bone as THREE.Bone).isBone) return;
      const source = actor.getObjectByName(bone.name);
      if (source) this.fingers.push({ bone, source, curl: source.quaternion.clone(), before: bone.quaternion.clone() });
    });
  }

  restore() {
    this.right?.restore();
    if (!this.moved) return;
    for (const f of this.fingers) f.bone.quaternion.copy(f.before);
    this.arm.forEach((b, i) => b.quaternion.copy(this.previous[i]));
    this.arm[0].position.copy(this.anchor);
    this.moved = false;
  }

  reset() {
    this.restore();
    this.climbArm.reset();
    this.returning = this.shown = false;
    this.lastContact = this.lastProgress = this.lastRise = this.lastSpan = 0;
    this.dropping = false;
    this.lipWeight = 0;
    this.water.reset();
    this.swimReach.setScalar(0);
    this.right?.reset();
    this.immersion = this.swim = this.impact = this.side = this.airborne = this.landing = 0;
  }

  // Track the end of the swim on hidden views too. The lowered amount
  // stays high for a few dry ticks even without a new sprint.
  wading(s: Pick<ViewmodelInput, "swim" | "lowered" | "sprinting">) {
    this.returning = !!s.swim || (this.returning && s.lowered > 0.001 && !s.sprinting);
    return this.returning;
  }

  // Only the active arm is posed. On a reveal take the stroke and water
  // level from the current body instead of interpolating across a cut.
  resume(s: Pick<ViewmodelInput, "swim">) {
    this.shown = !!s.swim || this.swim > 0 || this.water.active;
    return this.shown;
  }

  // Run in metres before first-person scaling and lens correction. The arm
  // solver runs on an unscaled rig even when the view used a different FOV.
  apply(dt: number, s: ViewmodelInput, mount: THREE.Group, view: THREE.Matrix4, lens?: THREE.Matrix4) {
    // On splashdown the body switches directly to its stroke. Keep
    // the previous reach for the receding part of the foreground only.
    const contact = s.climb ?? 0;
    // The contact can outlive a few wet ticks. Once released at
    // splashdown, finish from that pose even if the next tick is dry.
    const trailing = (!!s.swim || this.dropping) && !this.shown && !contact && this.lastContact > 0;
    this.dropping = trailing;
    if (!trailing) {
      this.lipWeight = s.ledge ? contact : 0;
      if (this.lipWeight) this.lipInput.copy(s.ledge!);
    }
    const climb = (this.lastContact = trailing ? Math.max(0, this.lastContact - dt * 3.45) : contact);
    // Small inertial response in camera space. Suppress at the sights and
    // during authored actions. A mantle is not a jump.
    const ease = 1 - Math.exp(-dt * 12);
    this.side += (THREE.MathUtils.clamp((s.lateral ?? 0) / 4, -1, 1) - this.side) * ease;
    const fresh = this.shown;
    this.shown = false;
    const stroke = Number(!!s.swim && s.reload < 0);
    if (fresh) {
      this.water.reset();
      this.climbArm.reset();
      this.side = this.airborne = this.landing = this.impact = 0;
      for (const f of this.fingers) f.curl.copy(f.source.quaternion);
      this.swim = stroke;
      this.immersion = Number(s.swim === "Under");
      this.swimReach.setScalar(0);
    } else {
      // A faster release brings the outside of the free glove back
      // through the camera. Finish by 0.30 s on the action clock.
      this.swim += THREE.MathUtils.clamp(stroke - this.swim, -dt * (s.swim ? 3.4 : 3), dt * 3.6);
    }
    if (!s.swim && !this.swim) this.water.reset();
    if (s.swim) {
      this.water.follow(dt, s, fresh);
      // Read the actual world take. Undo heading and scale, keeping its
      // lateral sweep, extension, recovery and finger articulation.
      this.immersion += (Number(s.swim === "Under") - this.immersion) * ease;
      const inv = this.actor.getWorldQuaternion(this.swimFrame).invert();
      const reach = this.source.getWorldPosition(this.relative).sub(this.shoulder.getWorldPosition(this.origin));
      reach.applyQuaternion(inv).multiplyScalar(0.01 / this.shoulder.getWorldScale(this.origin).x);
      this.swimReach.lerp(reach, fresh ? 1 : ease);
    }
    this.impact = s.hit ? (s.hit.head ? 1 : 0.6) : this.impact * Math.exp(-dt * 10);
    if (!s.grounded && !climb && !s.swim) this.airborne = Math.min(1, this.airborne + dt * 5);
    else {
      if (this.airborne && !climb) this.landing = this.airborne;
      this.airborne = 0;
    }
    this.landing *= Math.exp(-dt * 11);
    const available = 1 - s.ads;
    const free = available * (1 - climb) * (s.reload >= 0 ? 0 : 1);
    const carry = this.swim * available * (1 - climb);
    const dip =
      carry * (0.055 - 0.033 * this.swimReach.y - 0.015 * this.water.rise + 0.009 * this.water.bottom) +
      (this.impact * 0.026 + this.airborne * 0.012 + this.landing * 0.029) * free;
    if (dip || free * this.side) {
      const roll = carry * this.swimReach.z * 0.15 + (this.impact * 0.07 + this.side * 0.045) * free;
      this.movement.makeRotationFromEuler(this.angle.set(-dip * 1.5, 0, roll));
      this.movement.setPosition(-0.012 * this.side * free, -dip, -dip * 0.3);
      view = this.movement.multiply(view);
    }
    if (s.climbClip) {
      this.stepping = s.climbClip.includes("Step_");
      this.shortStep = s.climbClip === "Mantle_Step_16_Up";
      this.boosting = s.climbClip.includes("Boost_");
    }
    const progress = (this.lastProgress = trailing ? this.lastProgress : (s.climbProgress ?? 0));
    const balance = climb > 0 && this.stepping;
    const swimming = THREE.MathUtils.smoothstep(this.swim, 0, 1) * available;
    const swim = swimming * (1 - climb);
    const support = climb + swim;
    const resting = climb <= 0.001 && swim <= 0.001;
    if (resting && !this.bodyRig && !this.climbArm.active) return view;
    const nod = 0.021 * Math.sin(-0.65) + 0.007;
    // Sample the same arm as the world clip. Above the waist the local
    // body can be shrunk for rendering, so recover the reach in metres.
    // Keep only its height and horizontal span in the narrower camera view.
    let rise = 0,
      span = 0;
    if (climb) {
      const scale = this.shoulder.getWorldScale(this.origin).x;
      const delta = this.source.getWorldPosition(this.relative).sub(this.shoulder.getWorldPosition(this.origin));
      delta.multiplyScalar(0.01 / scale);
      rise = this.lastRise = trailing ? this.lastRise : THREE.MathUtils.clamp(delta.y, -0.55, 0.3);
      span = this.lastSpan = trailing ? this.lastSpan : Math.hypot(delta.x, delta.z);
      // A step carries the gun high through the tuck. A pull-up brings
      // the shoulder down and out as the palm takes the weight.
      const tuck = balance ? Math.sin(Math.PI * progress) : 0;
      this.offset.makeRotationFromEuler(
        this.angle.set(
          (0.04 - rise * 0.12 + 0.042 * tuck) * climb,
          (balance ? -0.08 : -0.135) * climb,
          (balance ? -0.14 : -0.24) * climb,
          "YXZ",
        ),
      );
      this.offset.setPosition(0.018 * climb, (-0.057 + 0.045 * rise + 0.027 * tuck) * climb, -0.04 * climb);
    } else {
      this.offset.makeRotationFromEuler(
        this.angle.set((-0.035 + nod) * climb, 0.09 * climb, (-0.27 + 0.11) * climb, "YXZ"),
      );
      this.offset.setPosition((0.045 + 0.033) * climb, -0.032 * climb, (-0.047 - 0.065) * climb);
    }
    // Keep the climb or pickup continuously present as the remaining
    // stroke fades out. Both offsets pivot around the carried hand.
    if (swim) {
      const pitch = -0.435 + 0.041 * this.water.rise;
      this.strokeOffset.makeRotationFromEuler(
        this.angle.set(pitch * swim, 0.07 * swim, (-0.13 + 0.11 * this.swimReach.y) * swim, "XYZ"),
      );
      const pivot = this.origin.set(0.15, -0.15, -0.27);
      const shift = pivot.sub(this.relative.copy(pivot).applyMatrix4(this.strokeOffset));
      shift.x += 0.006 * swim;
      shift.y -= 0.028 * swim;
      shift.z -= 0.132 * swim;
      this.offset.premultiply(this.strokeOffset.setPosition(shift));
    }
    const w = Math.min(1, climb + swim);
    const fraction = w > 0 ? swim / w : 0;
    this.local.multiplyMatrices(this.offset, view);
    mount.matrix.identity();
    mount.updateMatrixWorld(true);
    this.arm.forEach((b, i) => this.previous[i].copy(b.quaternion));
    this.anchor.copy(this.arm[0].position);
    this.moved = true;
    const hand = this.arm[2];
    const wrist = hand.getWorldPosition(this.goal).applyMatrix4(this.local);
    const clear = support * (s.reload < 0 ? 1 : 1 - THREE.MathUtils.smoothstep(s.reload, 0, 0.08));
    wrist.x -= 0.07 * clear * clear;
    wrist.y -= 0.102 * clear;
    if (swim) {
      const { x, y, z } = this.swimReach;
      // Compress the return behind the shoulder into the bottom corner
      // of the foreground view. The waterline stays on the world camera.
      const depth = 0.465 + 0.41 * z + 0.12 * this.water.sweep * (z - 0.2);
      const lift = (0.55 + 0.47 * this.water.pull) * y;
      wrist.lerp(
        crawlTarget.set(
          -0.159 - 0.4 * x,
          (-0.295 + lift + 0.05 * this.immersion + 0.1 * this.water.rise - 0.04 * this.water.bottom) * depth,
          -depth,
        ),
        swimming,
      );
    }
    if (balance) {
      // The hand clears the hold, bears down briefly and trails out
      // of frame as the eye passes the wall.
      const smooth = THREE.MathUtils.smoothstep;
      const push = smooth(progress, 0.22, 0.68);
      const distance = 0.44 + 0.14 * span - 0.105 * push;
      // On the shortest step the arm has only 18 frames to leave the
      // hold. Keep the balancing hand up through the end of the step.
      const elevation = this.shortStep ? -0.18 - 0.09 * push : -0.4 - 0.53 * push;
      wrist.lerp(crawlTarget.set(-0.145 - 0.066 * push, elevation * distance, -distance), climb);
    } else if (climb) {
      // As the head clears the lip, the point bearing weight goes out
      // of the bottom of the picture. Bring the wrist back on release.
      const push = this.boosting
        ? THREE.MathUtils.smoothstep(progress, 0.09, 0.39) * (1 - THREE.MathUtils.smoothstep(progress, 0.58, 0.97))
        : THREE.MathUtils.smoothstep(progress, 0.19, 0.62);
      const distance = 0.44 + 0.22 * span - 0.107 * push;
      const lift = Math.sin(Math.PI * Math.min(1, progress / 0.48));
      const elevation = -0.28 + 0.16 * rise + 0.13 * lift - 0.77 * push;
      wrist.lerp(crawlTarget.set(-0.105 + 0.055 * lift - 0.075 * push, elevation * distance, -distance), climb);
    }
    if (climb && this.lipWeight) {
      // Reproject onto the real lip at the arm's reachable depth. Undo the
      // pack lens first. Fade to the gesture as the lip goes out of view,
      // retaining the visible reach for a wall lower than the picture.
      const edge = this.ledge.copy(this.lipInput);
      if (lens) edge.applyMatrix4(this.inverse.copy(lens).invert());
      const front = Math.max(0.01, -edge.z);
      const x = edge.x / front,
        y = edge.y / front;
      const smooth = THREE.MathUtils.smoothstep;
      const visible = (1 - smooth(Math.abs(x), 0.48, 0.88)) * (1 - smooth(Math.abs(y), 0.42, 0.77));
      const press = smooth(progress, 0.06, 0.27) * (1 - smooth(progress, 0.59, 0.86));
      const amount = visible * press * smooth(-edge.z, 0.02, 0.18) * (climb / this.lipWeight) ** 2;
      if (amount > 0) {
        const d = -wrist.z;
        wrist.lerp(edge.set(d * x, d * y, -d), amount);
      }
    }
    this.inverse.copy(this.local).invert();
    if (swim) this.right?.stroke(this.inverse, swim, this.immersion, this.water, fresh ? 1 : ease, !!s.swim);
    if (climb || swim || this.bodyRig) {
      // With the camera aligned to the sights, the body rig's left
      // shoulder can be in the centre of the picture. Ease the cropped
      // sleeve back towards the shoulder of the dedicated camera rig.
      const upper = this.arm[0];
      const shoulder = upper.getWorldPosition(this.origin).applyMatrix4(this.local);
      const sleeve = this.bodyRig ? 1 : support;
      if (this.bodyRig) {
        // Keep the palm at the fitted point. Limit the distance back to
        // the shoulder to the two segments of the actual rig.
        const elbow = this.arm[1].getWorldPosition(this.pole).applyMatrix4(this.local);
        const length =
          shoulder.distanceTo(elbow) + elbow.distanceTo(hand.getWorldPosition(this.relative).applyMatrix4(this.local));
        shoulder
          .set(-0.31, -0.27, -0.3 + 0.17 * climb)
          .sub(wrist)
          .clampLength(0, 0.96 * length)
          .add(wrist);
      } else {
        shoulder.x = Math.min(-0.36, shoulder.x);
        shoulder.y = Math.min(-0.23, shoulder.y);
        shoulder.z = Math.max(-0.13, shoulder.z);
        if (swim) shoulder.lerp(this.relative.set(-0.36, -0.24, -0.105), swim / support);
      }
      upper.position.lerp(upper.parent!.worldToLocal(shoulder.applyMatrix4(this.inverse)), sleeve);
      const elbow = this.arm[1].getWorldPosition(this.pole);
      elbow.lerp(this.origin.set(-0.38, -0.46, -0.26).applyMatrix4(this.inverse), sleeve);
    }
    reach(this.arm, wrist.applyMatrix4(this.inverse), climb || swim || this.bodyRig ? this.pole : undefined);
    if (resting) {
      for (const f of this.fingers) f.before.copy(f.bone.quaternion);
      this.climbArm.apply(dt, 0);
      return view;
    }
    // Turn the palm down onto the ground. The visible fingers take
    // their curl from the corresponding hand in the body's crawl.
    this.inverse.multiplyMatrices(this.local, hand.parent!.matrixWorld);
    this.rotation.setFromRotationMatrix(this.inverse.extractRotation(this.inverse)).invert().multiply(this.palm);
    if (swim) {
      const { x, y, z } = this.swimReach;
      this.gesturePalm.setFromEuler(this.angle.set(0.32 + 0.48 * y, 0.48 * x, -0.28 + 0.22 * z, "XYZ"));
      this.strokePalm
        .setFromRotationMatrix(this.inverse)
        .invert()
        .multiply(this.gesturePalm)
        .multiply(this.pushPalm.down);
      this.rotation.slerp(this.strokePalm, fraction);
    }
    const lower = this.arm[1];
    const change = this.twist;
    hand.quaternion.slerp(this.rotation, w);
    const axis = this.axis.copy(hand.position).normalize();
    // As the arm comes back, the palm follows the elbow through
    // the recovery so the cuff stays open.
    const palm = this.direction.copy(this.palmForward).applyQuaternion(hand.quaternion);
    const bend = palm.angleTo(axis);
    const limit = THREE.MathUtils.lerp(climb ? 0.33 : 0.54, 0.36, fraction);
    if (bend > limit) {
      this.rotation.setFromUnitVectors(palm, axis);
      hand.quaternion.premultiply(change.identity().slerp(this.rotation, (w * (bend - limit)) / bend));
    }
    // Transfer the axial twist to the forearm without changing the palm
    // position or direction. Keep a small share in the cuff.
    if (this.bindInverse) {
      change.copy(hand.quaternion).multiply(this.bindInverse);
      const along = change.x * axis.x + change.y * axis.y + change.z * axis.z;
      const roll = 2 * Math.atan2(along * (change.w < 0 ? -1 : 1), Math.abs(change.w));
      change.setFromAxisAngle(axis, w * 0.9 * roll);
      lower.quaternion.multiply(change);
      hand.quaternion.premultiply(change.invert());
    }
    for (const f of this.fingers) {
      f.before.copy(f.bone.quaternion);
      if (f.open) f.bone.quaternion.slerp(f.open, clear);
      if (climb || swim) f.curl.slerp(f.source.quaternion, Math.min(1, dt * 12));
      f.bone.quaternion.slerp(f.curl, w);
    }
    if (swim) this.pushPalm.open(0.7 * swim);
    if (climb) this.pushPalm.open(THREE.MathUtils.smoothstep(climb, 0.04, 0.68));
    this.climbArm.apply(dt, support);
    return this.local;
  }
}
const crawlTarget = new THREE.Vector3();

/** Turns a bone about its world position so the point `was` comes round to `now`, as seen from `from`. */
function swing(bone: THREE.Object3D, from: THREE.Vector3, was: THREE.Vector3, now: THREE.Vector3) {
  const turn = new THREE.Quaternion().setFromUnitVectors(
    was.clone().sub(from).normalize(),
    now.clone().sub(from).normalize(),
  );
  bone.quaternion.copy(
    bone
      .parent!.getWorldQuaternion(new THREE.Quaternion())
      .invert()
      .multiply(turn)
      .multiply(bone.getWorldQuaternion(new THREE.Quaternion())),
  );
  bone.updateMatrixWorld(true);
}

/** Puts the end of a two-bone chain at `target`, the middle joint kept to the side it bends to and the end's turn kept. */
export function reach([upper, lower, end]: THREE.Object3D[], target: THREE.Vector3, elbow?: THREE.Vector3) {
  const a = upper.getWorldPosition(new THREE.Vector3()),
    b = lower.getWorldPosition(new THREE.Vector3()),
    c = end.getWorldPosition(new THREE.Vector3());
  const keep = end.getWorldQuaternion(new THREE.Quaternion()),
    l1 = a.distanceTo(b),
    l2 = b.distanceTo(c),
    to = target.clone().sub(a);
  const d = Math.max(0.05 * (l1 + l2), Math.min((l1 + l2) * 0.999, to.length()));
  to.normalize();
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d),
    out = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const pole = (elbow ?? b).clone().sub(a);
  pole.addScaledVector(to, -pole.dot(to)).normalize();
  swing(upper, a, b, a.clone().addScaledVector(to, along).addScaledVector(pole, out));
  swing(
    lower,
    lower.getWorldPosition(new THREE.Vector3()),
    end.getWorldPosition(new THREE.Vector3()),
    a.clone().addScaledVector(to, d),
  );
  end.quaternion.copy(end.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(keep));
}

// The actor drives the two strokes independently. Read the right wrist
// in its own shoulder frame, then use the same foreshortening as the left.
// All changes are local to the view and restored before the mixer runs.
class SwimArm {
  private readonly arm: THREE.Object3D[];
  private readonly saved: { bone: THREE.Object3D; q: THREE.Quaternion }[] = [];
  private readonly palm: PushPalm;
  private readonly wrist: THREE.Object3D;
  private readonly shoulder: THREE.Object3D;
  private readonly motion = new THREE.Vector3();
  private readonly along = new THREE.Vector3();
  private readonly start = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly goal = new THREE.Vector3();
  private readonly pole = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly turn = new THREE.Quaternion();
  private readonly angle = new THREE.Euler();
  private moved = false;

  constructor(
    rig: THREE.Object3D,
    private actor: THREE.Object3D,
  ) {
    this.arm = ["upperarm_r", "lowerarm_r", "hand_r"].map((k) => rig.getObjectByName(k)!);
    this.shoulder = actor.getObjectByName("upperarm_r")!;
    this.wrist = actor.getObjectByName("hand_r")!;
    this.palm = new PushPalm(this.arm[2], true);
    const middle = this.arm[2].getObjectByName("middle_01_r");
    if (middle) this.arm[2].worldToLocal(middle.getWorldPosition(this.along)).normalize();
    for (const bone of this.arm.slice(0, 2)) this.saved.push({ bone, q: bone.quaternion.clone() });
    this.arm[2].traverse((bone) => {
      if ((bone as THREE.Bone).isBone) this.saved.push({ bone, q: bone.quaternion.clone() });
    });
  }
  restore() {
    if (!this.moved) return;
    for (const { bone, q } of this.saved) bone.quaternion.copy(q);
    this.arm[0].position.copy(this.start);
    this.moved = false;
  }
  reset() {
    this.restore();
    this.motion.setScalar(0);
  }

  stroke(inverse: THREE.Matrix4, w: number, immersion: number, water: SwimReach, ease: number, wet: boolean) {
    const [upper, lower, hand] = this.arm;
    for (const { bone, q } of this.saved) q.copy(bone.quaternion);
    this.start.copy(upper.position);
    this.moved = true;
    if (wet) {
      const offset = this.wrist.getWorldPosition(this.point).sub(this.shoulder.getWorldPosition(this.goal));
      offset
        .applyQuaternion(this.actor.getWorldQuaternion(this.q).invert())
        .multiplyScalar(0.01 / this.shoulder.getWorldScale(this.goal).x);
      this.motion.lerp(offset, ease);
    }
    const { x, y, z } = this.motion;
    const depth = 0.465 + 0.41 * z + 0.12 * water.sweep * (z - 0.2);
    const lift = (0.55 + 0.47 * water.pull) * y;
    const target = this.goal.set(
      0.159 - 0.4 * x,
      (-0.295 + lift + 0.05 * immersion + 0.1 * water.rise - 0.04 * water.bottom) * depth,
      -depth,
    );
    target.applyMatrix4(inverse).lerp(hand.getWorldPosition(this.point), 1 - w);
    this.pole
      .set(0.38, -0.46, -0.26)
      .applyMatrix4(inverse)
      .lerp(lower.getWorldPosition(this.point), 1 - w);
    upper.position.lerp(upper.parent!.worldToLocal(this.point.set(0.36, -0.24, -0.105).applyMatrix4(inverse)), w);
    reach(this.arm, target, this.pole);
    this.turn.setFromEuler(this.angle.set(0.32 + 0.48 * y, 0.48 * x, 0.28 - 0.22 * z));
    this.q.setFromRotationMatrix(inverse).multiply(this.turn).multiply(this.palm.down);
    this.q.premultiply(lower.getWorldQuaternion(this.turn).invert());
    hand.quaternion.slerp(this.q, w);
    // Let the wrist follow the forearm on the recovery, as on the left.
    if (this.along.lengthSq()) {
      const axis = this.point.copy(hand.position).normalize();
      const direction = this.goal.copy(this.along).applyQuaternion(hand.quaternion);
      const bend = direction.angleTo(axis);
      if (bend > 0.36)
        hand.quaternion.premultiply(
          this.turn.identity().slerp(this.q.setFromUnitVectors(direction, axis), (w * (bend - 0.36)) / bend),
        );
    }
    this.palm.open(w);
  }
}
