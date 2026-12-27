import * as THREE from "three/webgpu";

// Measure the palm in the forearm frame. This works on both rigs even
// when the presentation layer stretches the first-person geometry.
class Wrist {
  private readonly along = new THREE.Vector3();
  private readonly palm = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  constructor(
    private readonly hand: THREE.Object3D,
    private readonly knuckle: THREE.Object3D,
  ) {}
  constrain() {
    const { hand, knuckle, along, palm, axis } = this;
    along.copy(hand.position).normalize();
    palm.copy(knuckle.position);
    for (let b = knuckle.parent; b && b !== hand; b = b.parent)
      palm.multiply(b.scale).applyQuaternion(b.quaternion).add(b.position);
    palm.applyQuaternion(hand.quaternion).normalize();
    const cosine = along.dot(palm);
    if (cosine >= Math.cos(1.43) || !along.lengthSq() || !palm.lengthSq()) return false;
    const excess = Math.acos(Math.max(-1, cosine)) - 1.43;
    // Ease into the limit so the recovering hand can keep moving.
    const angle = excess < 0.12 ? (excess * excess) / 0.24 : excess - 0.06;
    axis.crossVectors(palm, along);
    if (axis.lengthSq() < 1e-12) {
      axis.set(0, 1, 0);
      if (Math.abs(along.y) > 0.9) axis.set(1, 0, 0);
      axis.cross(along);
    }
    hand.quaternion.premultiply(this.turn.setFromAxisAngle(axis.normalize(), angle));
    return true;
  }
}

// Evaluate the next pose from the authored rotations. A discontinuity at
// a blend boundary is spread over the few frames the joint needs to catch
// up. The sampled transforms must never accumulate the visual correction.
export class ArmContinuity {
  private joints: {
    carries: boolean;
    wrist?: Wrist;
    bone: THREE.Object3D;
    raw: THREE.Quaternion;
    last: THREE.Quaternion;
  }[] = [];
  private upperBefore = new THREE.Quaternion();
  private foreBefore = new THREE.Quaternion();
  private shoulderBefore = { l: new THREE.Quaternion(), r: new THREE.Quaternion() };
  private known = false;
  private changed = false;
  constructor(
    root: THREE.Object3D,
    private fitted = false,
    private together = false,
  ) {
    root.traverse((bone) => {
      if (
        !/^(clavicle|(?:upperarm|lowerarm)(?:_twist_0[12])?|hand|(?:index|middle|ring|pinky|thumb)_(?:0[123]|metacarpal))_[lr]$/.test(
          bone.name,
        )
      )
        return;
      const digit =
        this.fitted && bone.name.startsWith("hand_") && bone.getObjectByName("middle_01_" + bone.name.slice(-1));
      const wrist = digit ? new Wrist(bone, digit) : undefined;
      const carries = /^(?:upperarm|lowerarm)_r$/.test(bone.name);
      this.joints.push({ carries, bone, wrist, raw: bone.quaternion.clone(), last: bone.quaternion.clone() });
    });
  }
  restore() {
    if (this.changed) for (const j of this.joints) j.bone.quaternion.copy(j.raw);
    this.changed = false;
  }
  reset() {
    this.restore();
    this.known = false;
  }
  // The carrying shoulder and elbow arrive together: the first to finish
  // would leave the other's turn uncancelled and swing the gun.
  private catchup(limit: number) {
    let share = 1;
    for (const j of this.joints)
      if (j.carries) {
        const turn = j.last.angleTo(j.bone.quaternion);
        if (turn > limit) share = Math.min(share, limit / turn);
      }
    return share;
  }
  apply(dt: number, trackArm = this.fitted) {
    const limit = 14.4 * dt;
    const share = this.together && this.known && limit > 0 ? this.catchup(limit) : 1;
    for (const j of this.joints) {
      const q = j.bone.quaternion;
      if (j.bone.name === "clavicle_l") this.shoulderBefore.l.copy(this.known ? j.last : q);
      if (j.bone.name === "clavicle_r") this.shoulderBefore.r.copy(this.known ? j.last : q);
      if (trackArm && j.bone.name === "lowerarm_l") this.foreBefore.copy(this.known ? j.last : q);
      if (trackArm && j.bone.name === "upperarm_l") this.upperBefore.copy(this.known ? j.last : q);
      j.raw.copy(q);
      if (j.carries && share < 1) {
        q.slerp(j.last, 1 - share);
        this.changed = true;
      }
      if (this.fitted) {
        if (j.wrist?.constrain()) this.changed = true;
        const distance = this.known && limit > 0 ? j.last.angleTo(q) : 0;
        if (limit > 0 && distance > limit) {
          // The carrying hand may already be seated while the other palm
          // is still turning. Keep the index finger outside the grip for
          // the remaining arc at an 11 cm radius. Never hold the wrist
          // farther away than the contact tolerance.
          q.slerp(j.last, 1 - limit / distance);
          // Interpolating between two allowed wrist rotations can still
          // fold the palm when there is a large change of twist.
          if (j.wrist?.constrain() && j.last.angleTo(q) > limit) q.copy(j.last.rotateTowards(q, limit));
          this.changed = true;
        }
        j.last.copy(q);
        continue;
      }
      if (this.known && limit > 0 && j.last.angleTo(q) > limit) {
        q.copy(j.last.rotateTowards(q, limit));
        this.changed = true;
      } else j.last.copy(q);
    }
    this.known = true;
  }
}
