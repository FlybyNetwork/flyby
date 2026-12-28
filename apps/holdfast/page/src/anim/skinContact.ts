import { Quaternion, type AnimationClip, type Object3D } from "three/webgpu";
import { departureClock } from "./contactClock.ts";

const bonePattern =
  /^(?:upperarm_l|lowerarm_l|hand_[lr]|(?:index|middle|ring|pinky|thumb)_(?:0[123]|metacarpal)_[lr])$/;

// A sparse additive pose on the visible skeleton. The phase keys come
// from the displayed clock, which can reverse or accelerate on a cut.
// Restore before the next mixer sample, even on an interrupted action.
export function skinContact(root: Object3D, clips: ReadonlyMap<string, AnimationClip>, id: string, motion: string) {
  const name = [id, "standard", motion].join("/");
  const clip = clips.get(name);
  if (!clip) return;
  const count = Math.round(clip.duration * 60) + 1;
  const knots = clip.tracks.find((t) => t.name === "phase.position")?.values;
  const neutral = new Quaternion(),
    delta = new Quaternion(),
    next = new Quaternion();
  if (clip.name !== name || !knots || count < 3 || knots.length !== count * 3 || clip.tracks.length < 2)
    throw Error("Incomplete displayed contact " + name);
  for (let i = 0; i < count; i++) {
    const t = knots[i * 3];
    if (!(t >= 0 && t < 1 && (!i || t > knots[3 * i - 3])) || knots[i * 3 + 1] !== 0 || knots[i * 3 + 2] !== 0)
      throw Error("Invalid contact phase " + name);
  }
  const seen = new Set<string>();
  const joints = clip.tracks.flatMap((track) => {
    const target = track.name.split(".")[0];
    if (seen.has(target) || track.times.length !== count || !track.times.every((t, i) => Math.abs(60 * t - i) < 0.0001))
      throw Error("Invalid contact sample " + name);
    seen.add(target);
    if (track.name === "phase.position") return [];
    const joint = root.getObjectByName(target);
    if (
      !joint ||
      !bonePattern.test(target) ||
      track.name !== target + ".quaternion" ||
      track.values.length !== 4 * count
    )
      throw Error("Invalid contact bone " + track.name);
    for (let i = 0; i < count; i++) {
      delta.fromArray(track.values, 4 * i);
      const limit = !i || i === count - 1 ? 0.0001 : /^(upperarm|lowerarm|hand)_/.test(target) ? 0.09 : 0.3;
      if (!(Math.abs(delta.length() - 1) < 1e-5 && delta.angleTo(neutral) <= limit))
        throw Error("Invalid contact turn " + target);
    }
    return [{ joint, values: track.values, initial: new Quaternion() }];
  });
  let changed = false;
  const clock = departureClock(motion === "cancel-reload");
  function restore() {
    if (!changed) return;
    for (const { joint, initial } of joints) joint.quaternion.copy(initial);
    changed = false;
  }
  function apply(phase: number, dt: number) {
    restore();
    const progress = clock(phase, dt);
    if (!(progress > knots![0] && progress < knots![3 * count - 3])) return;
    let lo = 0,
      hi = count - 1;
    while (hi - lo > 1) {
      const i = (lo + hi) >>> 1;
      if (knots![i * 3] > progress) hi = i;
      else lo = i;
    }
    const t = (progress - knots![3 * lo]) / (knots![3 * hi] - knots![3 * lo]);
    for (const { joint, values, initial } of joints) {
      initial.copy(joint.quaternion);
      delta.fromArray(values, lo * 4).slerp(next.fromArray(values, hi * 4), t);
      joint.quaternion.multiply(delta);
    }
    changed = true;
  }
  return { restore, apply };
}
