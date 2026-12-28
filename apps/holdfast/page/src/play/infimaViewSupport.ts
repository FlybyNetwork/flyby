// Optional two-sample support motion in the animated carrier's local
// coordinates. The overlay never rotates or translates the carrying hand.
// Let the source take drive the arm again when it leaves the artwork.
import { MathUtils, Quaternion, Vector3, type Object3D, type AnimationClip } from "three/webgpu";
import { reach } from "./viewmodelCrawl.ts";
import { supportPath, supportExchange } from "../anim/supportPath.ts";
import { supportShoulder } from "../anim/supportReach.ts";

// The empty Warden take returns to a bare rail. Take over the wrist
// after seating and start closing on the way in. Waiting for the bare
// pose first sends the wrist back out to the start of the grip path.
function returningSupport(progress: number, empty: boolean, warden: boolean, clip: string) {
  const source = supportExchange(progress, empty);
  if (!warden || !empty || progress <= 0.6 || progress >= 0.9) return source;
  const contact = MathUtils.smoothstep(progress, 0.6, 0.69);
  // Step outside the housing in carrier space, then close on the
  // measured path of each support. The two broad grips close later.
  const lift =
    progress < 0.61 ? MathUtils.smoothstep(progress, 0.6, 0.61) : 1 - MathUtils.smoothstep(progress, 0.61, 0.681);
  switch (clip) {
    case "held_FP_infima-angled":
    case "held_FP_infima-vertical":
    case "held_FP_grip-handstop":
      return { contact, travel: 1 - MathUtils.smoothstep(progress, 0.645, 0.764), lift };
    case "held_FP_grip-angled":
      return { contact, travel: 1 - MathUtils.smoothstep(progress, 0.65, 0.764), lift };
    case "held_FP_grip-vertical":
      return { contact, travel: 1 - MathUtils.smoothstep(progress, 0.657, 0.773), lift };
    default:
      return source;
  }
}

export function foregroundSupport(root: Object3D, clip: AnimationClip, exit?: AnimationClip) {
  const path = exit && supportPath(clip, exit);
  function find(key: string) {
    const o = root.getObjectByName(key);
    if (!o) throw Error("Missing support joint " + key);
    return o;
  }
  const carrier = find("ik_hand_gun"),
    arm = ["upperarm_l", "lowerarm_l", "hand_l"].map(find);
  const hand = arm[2],
    start = new Vector3(),
    finish = new Vector3();
  const seen = new Set<string>();
  const joints: { bone: Object3D; a: Quaternion; b: Quaternion }[] = [];
  for (const { name, values } of clip.tracks) {
    if (seen.has(name) || !values.every(Number.isFinite)) throw Error("Invalid support track " + name);
    seen.add(name);
    if (name === "hand_l.position" && values.length === 6) {
      start.fromArray(values);
      finish.fromArray(values, 3);
    } else {
      if (
        !/^(?:hand|(?:thumb|index|middle|ring|pinky)_(?:metacarpal|0[123]))_l\.quaternion$/.test(name) ||
        values.length !== 8
      )
        throw Error("Invalid support joint " + name);
      const bone = find(name.split(".")[0]),
        a = new Quaternion().fromArray(values),
        b = new Quaternion().fromArray(values, 4);
      if (!hand.getObjectById(bone.id) || Math.abs(a.lengthSq() - 1) > 0.001 || Math.abs(b.lengthSq() - 1) > 0.001)
        throw Error("Invalid support orientation " + name);
      joints.push({ bone, a: a.normalize(), b: b.normalize() });
    }
  }
  if (joints.length !== 20 || !seen.has("hand_l.position") || !seen.has("hand_l.quaternion"))
    throw Error("Incomplete support motion");
  const shoulder = supportShoulder(hand);
  const saved = [shoulder.collar, ...arm.slice(0, 2), ...joints.map((j) => j.bone)].map((bone) => ({
    bone,
    turn: new Quaternion(),
  }));
  const target = new Vector3(),
    point = new Vector3(),
    local = new Quaternion(),
    world = new Quaternion();
  const fixed = new Vector3(),
    pivot = new Vector3(),
    axis = new Vector3(),
    pole = new Vector3();
  // A steep forearm can put the palm outside the wrist cone. The final
  // joint limiter would then move the fingertips through the support.
  // Keep the requested hand transform and swivel the elbow around the
  // shoulder-to-wrist axis by the shortest feasible angle.
  const knuckle = find("middle_01_l"),
    palm = new Vector3(),
    centre = new Vector3(),
    normal = new Vector3();
  function allowBend(weight: number) {
    if (weight <= 0.8) return;
    hand.getWorldPosition(point);
    knuckle.getWorldPosition(palm).sub(point).normalize();
    if (!palm.lengthSq()) return;
    arm[1].getWorldPosition(pole);
    const span = normal.subVectors(point, pole).length();
    const limit = Math.cos(1.422); // leave a small margin below the 1.43 rad wrist guard
    if (normal.dot(palm) >= span * limit) return;
    arm[0].getWorldPosition(pivot);
    axis.subVectors(point, pivot).normalize();
    const along = normal.dot(axis),
      axial = axis.dot(palm);
    centre.copy(point).addScaledVector(axis, -along);
    const radius = pole.sub(centre).length();
    const scale = radius * Math.sqrt(Math.max(0, 1 - axial * axial));
    if (scale <= span * 1e-6) return;
    // The projected palm and elbow radius define the signed swivel.
    const bound = (along * axial - span * limit) / scale;
    const aim = Math.acos(Math.max(-1, Math.min(1, bound)));
    const now = Math.acos(Math.max(-1, Math.min(1, pole.dot(palm) / scale)));
    if (aim <= now) return;
    const side = normal.crossVectors(pole, palm).dot(axis) < 0 ? -1 : 1;
    const t = Math.min(1, (weight - 0.8) * 5);
    pole.applyAxisAngle(axis, side * (now - aim) * t * t * (3 - 2 * t)).add(centre);
    reach(arm, point, pole);
  }
  let changed = false;
  return {
    handstop: clip.name === "held_FP_grip-handstop",
    restore() {
      if (changed) for (const { bone, turn } of saved) bone.quaternion.copy(turn);
      changed = false;
    },
    exchange(aim: number, progress: number, empty: boolean, warden = false) {
      const pose = returningSupport(progress, empty, warden, clip.name);
      this.apply(aim, pose.contact, pose.travel, "lift" in pose ? pose.lift : 0);
    },
    /** from: the hold the hand would have with nothing fitted. The support is then laid on as the change from it. */
    apply(aim: number, w: number, travel = 0, lift = 0, from?: { position: Vector3; turn: Quaternion }, fingers = w) {
      if (changed) throw Error("Support pose sampled twice");
      if (w <= 0) return;
      changed = true;
      for (const { bone, turn } of saved) turn.copy(bone.quaternion);
      const bound = target.lerpVectors(start, finish, aim);
      if (travel) carrier.localToWorld(fixed.copy(bound));
      path?.sample(travel, aim);
      path?.point(bound);
      const change = from?.turn.clone().invert();
      if (from) {
        bound.sub(from.position).add(carrier.worldToLocal(hand.getWorldPosition(point)));
        change!.multiply(carrier.getWorldQuaternion(world).invert().multiply(hand.getWorldQuaternion(local)));
      }
      const goal = hand.getWorldPosition(point).lerp(carrier.localToWorld(bound), w);
      if (lift)
        goal.addScaledVector(target.set(0.032, 0, -0.01).applyQuaternion(carrier.getWorldQuaternion(world)), lift);
      if (from) {
        arm[0].getWorldPosition(pivot);
        const far =
            0.968 * (arm[1].getWorldPosition(pole).distanceTo(pivot) + pole.distanceTo(hand.getWorldPosition(axis))),
          want = goal.distanceTo(pivot);
        if (want > far)
          goal
            .sub(pivot)
            .setLength(far + (want - far) * w * w)
            .add(pivot);
      }
      shoulder.apply(goal, w);
      if (travel && !from) {
        // Keep the bend plane of the resting contact. Projecting the
        // original elbow against each moving target lets the plane turn
        // sharply when the glove passes close to the upper-arm axis.
        arm[0].getWorldPosition(pivot);
        axis.subVectors(fixed, pivot).normalize();
        arm[1].getWorldPosition(pole);
        pole.addScaledVector(axis, -(axis.dot(pole) - axis.dot(pivot)));
        reach(arm, goal, pole);
      } else reach(arm, goal);
      local.copy(arm[1].getWorldQuaternion(world)).invert().multiply(carrier.getWorldQuaternion(world));
      for (const { bone, a, b } of joints) {
        world.slerpQuaternions(a, b, aim);
        path?.turn(bone.name, world);
        if (bone === hand) {
          if (change) world.multiply(change);
          world.premultiply(local);
        }
        bone.quaternion.slerp(world, bone === hand ? w : fingers);
      }
      allowBend(w);
    },
  };
}
