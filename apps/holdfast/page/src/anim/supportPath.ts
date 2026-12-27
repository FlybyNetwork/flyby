// Two fitted carries share an offline release. The first pose of that
// release must equal the ordinary relaxed contact, in this camera's rig.
// Keep the animation bank immutable when several panes seek independently.
import { MathUtils, Quaternion, Vector3, type AnimationClip } from "three/webgpu";

type Track = AnimationClip["tracks"][number];
const smooth = (n: number, a: number, b: number) => MathUtils.smoothstep(n, a, b);

// The support departs along its fitted path before the host take owns
// the wrist. Reverse the same path after the last carry event. Progress
// comes from the caller in both views. No second clock or speed change.
export function supportExchange(t: number, empty: boolean) {
  if (t < 0) return { contact: 1, travel: 0 };
  if (!Number.isFinite(t) || t > 1) throw Error("Invalid support phase");
  const end = empty ? 0.77 : 0.685;
  const depart = t < 0.4;
  const contact = depart ? 1 - smooth(t, 0.06, 0.15) : smooth(t, end - 0.115, end + 0.015);
  // The two source clocks have different lengths. Give the first
  // opening of the fingers the same number of displayed samples.
  const travel = depart ? Math.min(1, t / (empty ? 0.08 : 0.104)) : 1 - smooth(t, end, end + 0.13);
  return { contact, travel };
}

export function supportPath(hold: AnimationClip, exit: AnimationClip) {
  const rows = new Map<string, Track>(),
    seen = new Set<string>();
  const pos = exit.tracks.find((t) => t.name === "hand_l.position");
  if (
    !pos ||
    !Number.isInteger(pos.times.length) ||
    pos.times.length < 3 ||
    exit.tracks.length !== 21 ||
    hold.tracks.length !== 21
  )
    throw Error("Incomplete hand release");
  const frames = pos.times.length;
  const point = new Vector3(),
    a = new Quaternion(),
    b = new Quaternion();
  for (const t of exit.tracks) {
    const held = hold.tracks.find((h) => h.name === t.name);
    const size = t === pos ? 3 : 4;
    if (
      !held ||
      held.values.length !== 2 * size ||
      seen.has(t.name) ||
      t.times.length !== frames ||
      t.values.length !== frames * size ||
      !t.values.every(Number.isFinite) ||
      !t.times.every((time, i) => Math.abs(time - i / 60) < 1e-5)
    )
      throw Error("Invalid release track " + t.name);
    if (t !== pos) {
      if (!t.name.endsWith("_l.quaternion")) throw Error("Wrong release side");
      for (let i = 0; i < frames; i++)
        if (Math.abs(a.fromArray(t.values, 4 * i).lengthSq() - 1) > 0.001) throw Error("Invalid release orientation");
    }
    for (let i = 0; i < size; i++)
      if (held.values[i] !== t.values[i]) throw Error("Discontinuous hand release " + t.name);
    seen.add(t.name);
    if (t !== pos) rows.set(t.name.slice(0, t.name.indexOf(".")), t);
  }
  if (rows.size !== 20 || !rows.has("hand_l")) throw Error("Missing release joint");
  // Parameterise each take by wrist distance, with a floor for the
  // opening fingers when the wrist is nearly stationary. The two rigs
  // use different units. Only relative distances within one take matter.
  const path = new Float64Array(frames),
    v = pos.values;
  const step = (i: number) => Math.hypot(v[i] - v[i - 3], v[i + 1] - v[i - 2], v[i + 2] - v[i - 1]);
  let length = 0;
  for (let frame = 1; frame < frames; frame++) length += step(3 * frame);
  const floor = length > 0 ? (0.53 * length) / (frames - 1) : 1;
  for (let f = 1; f < frames; f++) path[f] = path[f - 1] + Math.max(step(3 * f), floor);
  let i = 0,
    ratio = 0,
    strength = 0;
  return {
    sample(travel: number, brace = 0) {
      if (!Number.isFinite(travel) || travel < 0 || travel > 1) throw Error("Invalid hand travel");
      const distance = travel * path[frames - 1];
      i = 0;
      while (i < frames - 2 && distance > path[i + 1]) i++;
      ratio = (distance - path[i]) / (path[i + 1] - path[i]);
      strength = brace ? smooth(travel, 0, 0.25) : Number(travel > 0);
    },
    point(target: Vector3) {
      if (!strength) return;
      const base = 3 * i,
        v = pos.values;
      point.fromArray(v, base);
      point.x += (v[base + 3] - point.x) * ratio;
      point.y += (v[base + 4] - point.y) * ratio;
      point.z += (v[base + 5] - point.z) * ratio;
      target.lerp(point, strength);
    },
    turn(name: string, target: Quaternion) {
      if (!strength) return;
      const track = rows.get(name);
      if (!track) throw Error("Missing release rotation " + name);
      const v = track.values;
      a.fromArray(v, 4 * i).normalize();
      b.fromArray(v, 4 * i + 4).normalize();
      target.slerp(a.slerp(b, ratio), strength);
    },
  };
}
