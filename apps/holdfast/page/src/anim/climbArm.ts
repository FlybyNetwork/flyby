import * as THREE from "three/webgpu";

// The support elbow can straighten at the ledge, where the bend plane and
// wrist twist are ambiguous. Follow the solved joints from the last drawn
// pose, including the return to the hold. Never feed this back to the mixer.
export class ClimbArm {
  private last: THREE.Quaternion[];
  private following = false;

  constructor(private arm: THREE.Object3D[]) {
    this.last = arm.map(() => new THREE.Quaternion());
  }

  get active() {
    return this.following;
  }

  reset() {
    this.following = false;
  }

  apply(dt: number, weight: number, planted = false) {
    if (!this.following && !weight) return;
    const ease = planted ? 1 : 1 - Math.exp(-dt * 24);
    let moving = false;
    for (let i = 0; i < this.arm.length; i++) {
      const q = this.arm[i].quaternion,
        last = this.last[i];
      const gap = last.angleTo(q);
      if (!this.following || gap < 0.003) last.copy(q);
      else {
        const share = Math.min(1 - weight * (1 - ease), (dt * (i === 0 && !planted ? 8 : 13.5)) / gap);
        q.copy(last.slerp(q, share));
        moving ||= share < 1;
      }
    }
    this.following = weight > 0 || moving;
  }
}

// Direction of an open hand from the knuckles, in its own rig.
// Aim the phalanges down the palm with a slight fan, preserving their
// individual twists. A locomotion clip can otherwise leave a tight grip.
export class PushPalm {
  readonly down = new THREE.Quaternion();
  private digits: { bone: THREE.Object3D; q: THREE.Quaternion }[] = [];

  constructor(hand: THREE.Object3D, planted = false) {
    const point = (name: string) => hand.getObjectByName(name)?.getWorldPosition(new THREE.Vector3());
    const side = hand.name === "hand_r" ? "_r" : "_l";
    const index = point("index_01" + side),
      middle = point("middle_01" + side),
      pinky = point("pinky_01" + side);
    if (!index || !middle || !pinky) return;
    const forward = hand.worldToLocal(middle).normalize();
    const across = hand.worldToLocal(index).sub(hand.worldToLocal(pinky)).normalize();
    const fan = across.clone();
    if (side === "_r") across.negate();
    const back = forward.clone().negate(),
      up = back.clone().cross(across).normalize();
    across.crossVectors(up, back);
    this.down.setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, up, back)).invert();
    const inv = hand.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (const [i, name] of ["index", "middle", "ring", "pinky"].entries()) {
      const joint = (n: number) => hand.getObjectByName(name + "_0" + n + side);
      const root = joint(1);
      if (!root) continue;
      const parent = inv.clone().multiply(root.parent!.getWorldQuaternion(new THREE.Quaternion()));
      for (let j = 1; j <= 3; j++) {
        const bone = joint(j);
        if (!bone) break;
        const q = bone.quaternion.clone();
        const axis = (joint(j + 1) ?? bone).position.clone().normalize().applyQuaternion(q);
        const to = forward
          .clone()
          .addScaledVector(side === "_r" ? fan : across, (1 - i) * 0.028)
          .addScaledVector(up, planted ? -0.028 * j : -0.064 * j - i * 0.024)
          .normalize()
          .applyQuaternion(parent.clone().invert());
        q.premultiply(new THREE.Quaternion().setFromUnitVectors(axis, to));
        this.digits.push({ bone, q });
        parent.multiply(q);
      }
    }
    // On a load-bearing palm the thumb must fan out in the plane
    // of the fingers. The underlying gait keeps it curled underneath.
    if (planted) {
      const thumb = (n: number) => hand.getObjectByName("thumb_0" + n + side);
      const first = thumb(1);
      if (!first) return;
      const parent = inv.clone().multiply(first.parent!.getWorldQuaternion(new THREE.Quaternion()));
      for (let i = 1; i <= 3; i++) {
        const bone = thumb(i)!;
        const q = bone.quaternion.clone();
        const axis = (thumb(i + 1) ?? bone).position.clone().normalize().applyQuaternion(q);
        const direction = forward
          .clone()
          .multiplyScalar(0.32 + 0.12 * i)
          .addScaledVector(side === "_r" ? fan : across, 0.85)
          .addScaledVector(up, 0.12)
          .normalize()
          .applyQuaternion(parent.clone().invert());
        q.premultiply(new THREE.Quaternion().setFromUnitVectors(axis, direction));
        this.digits.push({ bone, q });
        parent.multiply(q);
      }
    }
  }

  open(weight: number) {
    for (const { bone, q } of this.digits) bone.quaternion.slerp(q, weight);
  }
}
