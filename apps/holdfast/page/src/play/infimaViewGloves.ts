import { Object3D, Quaternion, Vector3 } from "three/webgpu";
import { reach } from "./viewmodelCrawl.ts";

type Side = "l" | "r";
export type ForegroundHold = Record<Side, { position: number[]; turn: number[]; joints: Record<string, number[]> }>;

type Arrival = { shift: Vector3; turn: Quaternion };

type Residual = { offset: Vector3; rotations: Map<string, Quaternion> };

type Separation = {
  out: number;
  forward: number;
  drop?: number;
  carry: number;
  slide?: number;
  travel?: number;
  retreat?: number;
};
type Contact = {
  pose: ForegroundHold;
  weight: number;
  travel: number;
  returning: number;
  lift: number;
  rise: number;
  clearance: number;
};

// The two hands are calibrated together in the carrier's local frame.
// Evaluate in actor metres before applying the non-uniform camera scale.
// Restore before the animation mixer or any earlier correction runs again.
export function foregroundHold(root: Object3D, pose: ForegroundHold) {
  const carrier = root.getObjectByName("ik_hand_gun");
  if (!carrier) throw Error("Missing foreground carrier");
  const find = (name: string) => {
    const b = root.getObjectByName(name);
    if (!b) throw Error("Missing hand joint " + name);
    return b;
  };
  const saved = new Map<Object3D, Quaternion>();
  const remember = (b: Object3D) => {
    saved.set(b, new Quaternion());
    return b;
  };
  const values = (numbers: number[], size: number) => {
    if (numbers.length !== size || !numbers.every(Number.isFinite)) throw Error("Invalid foreground pose");
    return numbers;
  };
  const rotation = (a: number[]) => {
    const q = new Quaternion().fromArray(values(a, 4));
    if (Math.abs(q.lengthSq() - 1) > 0.001) throw Error("Invalid hand orientation");
    return q.normalize();
  };
  const hands = (["l", "r"] as const).map((side) => {
    const data = pose[side];
    const chain = ["upperarm", "lowerarm", "hand"].map((n) => remember(find(n + "_" + side)));
    const hand = chain[2];
    const joints = Object.entries(data.joints)
      .filter(([name]) => /^(thumb|index|middle|ring|pinky)_(metacarpal|0[123])_/.test(name))
      .map(([name, turn]) => {
        const bone = find(name);
        if (!name.endsWith("_" + side) || !hand.getObjectById(bone.id)) throw Error("Foreign finger pose " + name);
        return { bone: remember(bone), turn: rotation(turn) };
      });
    if (joints.length !== 19) throw Error("Incomplete hand pose");
    return {
      side,
      chain,
      hand,
      joints,
      turn: rotation(data.turn),
      offset: new Vector3().fromArray(values(data.position, 3)),
    };
  });
  const savedPosition = carrier.position.clone(),
    savedRotation = carrier.quaternion.clone();
  const relative = carrier.matrix.clone(),
    offsetMatrix = carrier.matrix.clone();
  const unit = new Vector3(1, 1, 1),
    scale = new Vector3();
  const carryingOffset = hands[1].offset.clone(),
    carryingTurn = hands[1].turn.clone();
  const contactPosition = new Vector3();
  const contactTurn = new Quaternion();
  let following = false;
  let active = false;
  const target = new Vector3(),
    start = new Vector3(),
    world = new Quaternion(),
    parent = new Quaternion();
  function restore() {
    if (following) {
      carrier!.position.copy(savedPosition);
      carrier!.quaternion.copy(savedRotation);
      following = false;
    }
    if (!active) return;
    for (const [bone, q] of saved) bone.quaternion.copy(q);
    active = false;
  }
  // The outgoing rig caps the new wrist's rotation on a handoff.
  // Respect the displayed palm when it cannot reach the source target.
  // This solve happens after the limiter. The mixer gets its own
  // original transforms back before any subsequent frame.
  function follow(arrival?: Arrival) {
    if (!active || !carrier?.parent || following) return;
    const { hand } = hands[1];
    hand.updateWorldMatrix(true, false);
    carrier.parent.updateWorldMatrix(true, false);
    savedPosition.copy(carrier.position);
    savedRotation.copy(carrier.quaternion);
    if (arrival) {
      carryingOffset.add(arrival.shift);
      carryingTurn.premultiply(arrival.turn);
    }
    offsetMatrix.compose(carryingOffset, carryingTurn, unit).invert();
    relative.copy(carrier.parent.matrixWorld).invert().multiply(hand.matrixWorld).multiply(offsetMatrix);
    relative.decompose(carrier.position, carrier.quaternion, scale);
    carrier.quaternion.normalize();
    following = true;
  }
  return {
    restore,
    follow,
    apply(support: number, carrying = support, contact?: Contact, separate?: Separation, residual?: Residual) {
      if (active) throw Error("Restore hand pose before reapplying");
      if (support <= 0 && carrying <= 0) return;
      for (const [bone, q] of saved) q.copy(bone.quaternion);
      active = true;
      carryingOffset.copy(hands[1].offset);
      carryingTurn.copy(hands[1].turn);
      carrier.updateWorldMatrix(true, false);
      for (const { side, hand, offset, turn, chain, joints } of hands) {
        const weight = side === "r" ? carrying : Math.max(support, contact?.weight ?? 0);
        if (weight <= 0 && !separate) continue;
        target.copy(offset);
        world.copy(turn);
        const blend = contact ? 1 - contact.returning : 0;
        if (contact) {
          const a = contact.pose[side];
          contactPosition.fromArray(a.position);
          if (side === "l") contactPosition.y += contact.travel;
          target.lerp(contactPosition, blend);
          if (side === "l") {
            target.x += contact.lift + contact.clearance * 0.55;
            target.z += contact.rise;
            target.y -= contact.clearance;
          }
          world.slerp(contactTurn.fromArray(a.turn).normalize(), blend);
        }
        if (side === "r") {
          if (residual) {
            target.add(residual.offset);
            world.multiply(residual.rotations.get("hand_r")!);
          }
          if (separate) {
            target.x += separate.carry;
            target.y += separate.travel ?? 0;
          }
          if (residual && separate?.slide) {
            target.x -= 0.4 * separate.slide;
            target.y -= 0.2 * separate.slide;
            target.z -= 0.1 * separate.slide;
          }
          carryingOffset.copy(target);
          carryingTurn.copy(world);
          // The return reaches a different wrist angle during release.
          // Offset only the carrier so the visible gloves keep their paths.
          if (separate?.retreat) {
            carryingOffset.x -= separate.retreat;
            carryingOffset.y += separate.retreat;
          }
        }
        hand.getWorldPosition(start);
        if (separate && side === "l" && (separate.out || separate.forward || separate.drop)) {
          target.lerpVectors(start.applyMatrix4(relative.copy(carrier.matrixWorld).invert()), target, weight);
          target.x += separate.out;
          target.y -= separate.forward;
          target.z -= separate.drop ?? 0;
          reach(chain, target.applyMatrix4(carrier.matrixWorld));
        } else reach(chain, start.lerp(target.applyMatrix4(carrier.matrixWorld), weight));
        world.premultiply(carrier.getWorldQuaternion(parent));
        hand.parent!.getWorldQuaternion(parent).invert();
        hand.quaternion.slerp(parent.multiply(world).normalize(), weight);
        for (const j of joints) {
          world.copy(j.turn);
          if (contact) {
            world.slerp(contactTurn.fromArray(contact.pose[side].joints[j.bone.name]).normalize(), blend);
          }
          if (side === "r" && residual) world.multiply(residual.rotations.get(j.bone.name)!);
          j.bone.quaternion.slerp(world, weight);
        }
      }
    },
  };
}

export function handClip(clip: import("three/webgpu").AnimationClip): ForegroundHold {
  const tracks = new Map(clip.tracks.map((t) => [t.name, Array.from(t.values)]));
  if (tracks.size !== 42 || clip.tracks.length !== tracks.size) throw Error("Invalid foreground track count");
  function read(side: Side) {
    const position = tracks.get("hand_" + side + ".position"),
      turn = tracks.get("hand_" + side + ".quaternion");
    if (!position || !turn) throw Error("Missing wrist tracks");
    const joints: Record<string, number[]> = {};
    for (const [name, values] of tracks)
      if (!name.startsWith("hand_") && name.endsWith("_" + side + ".quaternion")) joints[name.split(".")[0]] = values;
    return { position, turn, joints };
  }
  return { l: read("l"), r: read("r") };
}
