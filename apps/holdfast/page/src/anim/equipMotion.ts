import * as T from "three/webgpu";
import type { Transfer } from "./swimDraw.ts";
type Reach = (side: "l" | "r", goal: T.Vector3, pole: T.Vector3) => void;

type Part = T.Object3D;
const v = () => new T.Vector3(),
  q = () => new T.Quaternion();
const base = q(),
  turn = q(),
  held = q(),
  tmp = q(),
  goal = v(),
  pole = v(),
  local = v(),
  at = v();

// Reference motion in the prop's coordinate frame. Keep the current
// character's grip and elbow bend, including its stance and moving torso.
export class EquipMotion {
  private readonly take;
  constructor(clips: Map<string, T.AnimationClip>) {
    const clip = clips.get("Equip");
    const p = clip?.tracks.find((t) => t.name === "poseDelta.position");
    const r = clip?.tracks.find((t) => t.name === "poseDelta.quaternion");
    if (!p || !r) throw Error("Missing transition Equip");
    this.take = { p: p.values, r: r.values, end: p.times.length - 1 };
  }

  pose({ progress }: Transfer, frame: Part, left: Part, right: Part, weight: number, reach: Reach) {
    const { p, r, end } = this.take;
    // Spend the first few samples reaching the incoming pose. The
    // reference contains a wrist flourish in the middle of the
    // draw, too wide when compressed into the short switching interval.
    const u = progress * (0.56 + 0.44 * progress);
    const sample = 111 * u;
    const f = Math.min(end - 1e-6, sample),
      i = Math.floor(f);
    const mix = weight * T.MathUtils.smoothstep(1 - progress, 0, 0.28);
    frame.getWorldQuaternion(base);
    frame.worldToLocal(left.getWorldPosition(local));
    held.copy(base).invert().multiply(left.getWorldQuaternion(tmp));
    turn
      .fromArray(r, i * 4)
      .slerp(tmp.fromArray(r, i * 4 + 4), f - i)
      .slerp(tmp.identity(), 1 - mix * 0.78);
    turn.premultiply(base).multiply(tmp.copy(base).invert()).multiply(right.getWorldQuaternion(tmp));
    goal
      .fromArray(p, i * 3)
      .lerp(at.fromArray(p, i * 3 + 3), f - i)
      .applyQuaternion(base)
      .multiplyScalar(mix)
      .add(right.getWorldPosition(at));
    const solve = (side: "l" | "r", wrist: Part) => {
      const elbow = wrist.parent!;
      pole.copy(elbow.getWorldPosition(at)).sub(elbow.parent!.getWorldPosition(at)).normalize();
      reach(side, goal, pole);
      wrist.quaternion.copy(elbow.getWorldQuaternion(tmp).invert().multiply(turn));
    };
    solve("r", right);
    frame.getWorldQuaternion(base);
    turn.copy(base).multiply(held);
    goal.copy(local).applyMatrix4(frame.matrixWorld);
    solve("l", left);
  }
}
