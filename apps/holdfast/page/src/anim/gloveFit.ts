import * as T from "three/webgpu";
import { supportPath } from "./supportPath.ts";
import { supportReach } from "./supportReach.ts";

type Side = "r" | "l";
type Solve = (side: Side, point: T.Vector3) => void;
const q = () => new T.Quaternion();

// Two measured anchors, both in the visible item's frame. A wrist
// translation alone cannot clear a curled glove throughout a roll.
export class SupportGrip {
  readonly digits: { bone: T.Object3D; a: T.Quaternion; b: T.Quaternion }[] = [];
  private readonly hand: T.Object3D;
  readonly at = new T.Vector3();
  private readonly low = new T.Vector3();
  private readonly point = new T.Vector3();
  private readonly goal = new T.Vector3();
  readonly highTurn = q();
  private readonly lowTurn = q();
  private readonly turn = q();
  private readonly tmp = q();
  readonly reach?: ReturnType<typeof supportReach>;
  travel = 0;
  private readonly path?: ReturnType<typeof supportPath>;
  constructor(root: T.Object3D, clip: T.AnimationClip, exit?: T.AnimationClip) {
    if (exit) this.path = supportPath(clip, exit);
    this.hand = root.getObjectByName("hand_l")!;
    const seen = new Set<string>();
    for (const { name, values } of clip.tracks) {
      const [id, channel] = name.split(".");
      if (values.some((value) => !Number.isFinite(value))) throw Error("Non-finite support track " + name);
      if (seen.has(name)) throw Error("Repeated support track " + name);
      seen.add(name);
      if (id === "hand_l" && channel === "position" && values.length === 6) {
        this.at.fromArray(values);
        this.low.fromArray(values, 3);
      } else if (channel === "quaternion" && values.length === 8) {
        const a = q().fromArray(values),
          b = q().fromArray(values, 4);
        if (Math.min(a.lengthSq(), b.lengthSq()) < 1e-6) throw Error("Invalid support orientation");
        a.normalize();
        b.normalize();
        if (id === "hand_l") {
          this.highTurn.copy(a);
          this.lowTurn.copy(b);
        } else {
          const bone = this.hand.getObjectByName(id);
          if (!bone || !id.endsWith("_l")) throw Error("Missing support digit " + id);
          this.digits.push({ bone, a, b });
        }
      } else throw Error("Invalid support track " + name);
    }
    if (!seen.has("hand_l.position") || !seen.has("hand_l.quaternion") || this.digits.length !== 19)
      throw Error("Incomplete support pose");
    this.reach = supportReach(root, this.hand, this.digits);
  }
  apply(item: T.Object3D, brace: number, contact: number, solve: Solve, assist = 1) {
    const w = T.MathUtils.smoothstep(contact, 0.32, 0.78);
    brace = T.MathUtils.smoothstep(brace, 0.24, 0.62);
    // Turn the fingers for a compact hold while the wrist is still
    // moving around the outside of the carried silhouette.
    const ready = Math.max(w, 0);
    if (!ready) return;
    const { hand, goal, turn, tmp } = this;
    // Open on the free side before unrolling the fingers. Retain the
    // original arm path beyond that initial release.
    this.point.lerpVectors(this.at, this.low, brace);
    this.path?.sample(this.travel, brace);
    this.path?.point(this.point);
    const travel = 0.105 * T.MathUtils.smoothstep(1 - contact, 0.03, 0.54);
    this.point.x -= travel;
    if (item.name === "infima_sniper") this.point.y -= travel * 0.35;
    if (item.name === "infima_rifle") this.point.z -= travel * 0.5 * brace;
    // Recover outside the silhouette before the palm curls. A loose
    // hand still travelling up from the wall should not form a fist.
    hand.getWorldPosition(goal).lerp(item.localToWorld(this.point), ready);
    tmp.slerpQuaternions(this.highTurn, this.lowTurn, brace);
    this.path?.turn("hand_l", tmp);
    item.getWorldQuaternion(turn).multiply(tmp);
    hand.getWorldQuaternion(tmp).slerp(turn, ready);
    this.reach?.apply(goal, ready, assist);
    solve("l", goal);
    hand.quaternion.copy(hand.parent!.getWorldQuaternion(turn).invert().multiply(tmp));
    const curl = Math.max(w, 0);
    for (const { bone, a, b } of this.digits) {
      tmp.slerpQuaternions(a, b, brace);
      this.path?.turn(bone.name, tmp);
      bone.quaternion.slerp(tmp, curl);
    }
  }
}
