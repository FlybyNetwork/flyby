import { MathUtils, Quaternion, Vector3, type Object3D, type Skeleton, type SkinnedMesh } from "three/webgpu";

// A fitted alternate pose uses skin bind lengths for every finger. One
// imported ring fingertip has a different translation in the action rig.
// Keep the correction local to this pose and return the full input on exit.
export function supportReach(root: Object3D, hand: Object3D, digits: { bone: Object3D }[]) {
  const shoulder = supportShoulder(hand);
  let skin: Skeleton | undefined;
  root.traverse((o) => {
    const mesh = o as SkinnedMesh;
    if (mesh.isSkinnedMesh && mesh.skeleton.bones.some((b) => b === hand)) skin = mesh.skeleton;
  });
  if (!skin) throw Error("Missing support skin");
  const bind = (bone: Object3D) => {
    const i = skin!.bones.findIndex((n) => n === bone);
    if (i < 0) throw Error("Missing support bind " + bone.name);
    return skin!.boneInverses[i];
  };
  const offsets = digits.map(({ bone }) => ({
    bone,
    prior: new Vector3(),
    rest: new Vector3().setFromMatrixPosition(bind(bone.parent!).clone().multiply(bind(bone).clone().invert())),
  }));
  let changed = false;
  return {
    restore() {
      if (changed) for (const item of offsets) item.bone.position.copy(item.prior);
      changed = false;
    },
    apply(goal: Vector3, weight: number, assist = 1) {
      if (!changed) for (const item of offsets) item.prior.copy(item.bone.position);
      changed = true;
      for (const item of offsets) item.bone.position.lerpVectors(item.prior, item.rest, weight);
      shoulder.apply(goal, weight * assist);
    },
  };
}

// Both paired rigs have this chain. The caller saves and restores the
// collar along with its own arm joints between samples.
export function supportShoulder(hand: Object3D) {
  const elbow = hand.parent,
    upper = elbow?.parent,
    collar = upper?.parent;
  if (!elbow || !upper || !collar?.parent || collar.name !== "clavicle_l") throw Error("Missing support shoulder");
  const shoulder = new Vector3(),
    pivot = new Vector3(),
    axis = new Vector3(),
    to = new Vector3(),
    end = new Vector3();
  const world = new Quaternion(),
    local = new Quaternion(),
    turn = new Quaternion();
  return {
    collar,
    apply(goal: Vector3, weight: number) {
      // Intersect the arm's reach sphere with the clavicle arc. Rotate
      // only far enough to leave a shallow elbow bend. Never stretch the
      // arm or move the object when an authored pose is out of reach.
      const a = upper.getWorldPosition(shoulder),
        b = elbow.getWorldPosition(axis);
      const length = 0.975 * (a.distanceTo(b) + b.distanceTo(hand.getWorldPosition(end)));
      if (a.distanceTo(goal) <= length) return;
      collar.getWorldPosition(pivot);
      a.sub(pivot);
      to.subVectors(goal, pivot);
      axis.crossVectors(a, to);
      // Reject parallel directions independently of the scene's units.
      // The squared cross product alone varies with the fourth power of scale.
      if (axis.lengthSq() <= 1e-10 * a.lengthSq() * to.lengthSq()) return;
      const c = (a.lengthSq() + to.lengthSq() - length * length) / (2 * a.length() * to.length());
      const radians = MathUtils.clamp(a.angleTo(to) - Math.acos(MathUtils.clamp(c, -1, 1)), 0, 0.68);
      turn.setFromAxisAngle(axis.normalize(), radians * weight);
      collar.getWorldQuaternion(world);
      collar.parent!.getWorldQuaternion(local).invert();
      collar.quaternion.copy(local.multiply(turn).multiply(world).normalize());
    },
  };
}
