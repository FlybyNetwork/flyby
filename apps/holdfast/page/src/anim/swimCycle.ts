// Visual animation only. The caller supplies the interpolated posture
// and signed pitch. Both motion clocks advance through every transition.
import * as T from "three/webgpu";

export interface SwimDisplay {
  swimPosture?: number;
  swimPitch?: number;
  swim?: "Surface" | "Under";
  forward?: number;
  right?: number;
}

type Track = T.KeyframeTrack;
type Channel = {
  bone: T.Object3D;
  tread: Track;
  stroke: Track;
  sweep?: Track;
  mirror?: boolean;
  opposite: boolean;
  knee: boolean;
  prior: T.Quaternion;
};
type Cycle = {
  joints: Channel[];
  hips: T.Object3D;
  start: Track;
  end: Track;
  duration: number;
  middle?: T.Object3D;
  high?: T.Object3D;
  spine?: T.Object3D;
  shoulder?: T.Object3D;
  collarL?: T.Object3D;
  collarR?: T.Object3D;
  palmL?: T.Object3D;
  palmR?: T.Object3D;
  reach?: T.Object3D;
  ankleL?: T.Object3D;
  ankleR?: T.Object3D;
  arm?: T.Object3D;
  chest?: T.Object3D;
  head?: T.Object3D;
  neck?: T.Object3D;
  left?: T.Object3D;
  right?: T.Object3D;
};

const v = () => new T.Vector3(),
  q = () => new T.Quaternion();
const lateral = new T.Vector3(1, 0, 0),
  hinge = new T.Vector3(0, 0, 1);
const armTrack = /^(clavicle|upperarm|lowerarm|hand|index|middle|ring|thumb|pinky)(?:_\w+)?_[lr]\./;
const prefix = "MM_Common_swim1h_";

// The packed bank uses uniformly timed keys. Wrap the last span to
// sample zero. A clip's final key may be a slightly different pose.
function read(track: Track, phase: number, pose: T.Quaternion, tmp: T.Quaternion) {
  const count = track.times.length - 1;
  if (count <= 0) return pose.fromArray(track.values).normalize();
  const t = phase * count,
    i = Math.floor(t);
  return pose
    .fromArray(track.values, i * 4)
    .slerp(tmp.fromArray(track.values, ((i + 1) % count) * 4), t - i)
    .normalize();
}
function position(track: Track, phase: number, out: T.Vector3, tmp: T.Vector3) {
  const count = track.times.length - 1;
  if (count <= 0) return out.fromArray(track.values);
  const t = phase * count,
    i = Math.floor(t);
  return out.fromArray(track.values, i * 3).lerp(tmp.fromArray(track.values, ((i + 1) % count) * 3), t - i);
}
function bind(root: T.Object3D, clips: ReadonlyMap<string, T.AnimationClip>, free: boolean): Cycle | undefined {
  const tread = clips.get(prefix + "Surface_Idle");
  const crawl = clips.get(prefix + "Surface_Sprint_F");
  const carry = clips.get(prefix + "Surface_Strafe_F_Slow");
  const hips = root.getObjectByName("pelvis");
  if (!hips || !tread || !crawl || !carry || !(tread.duration > 0)) return;
  const map = (c: T.AnimationClip) => new Map(c.tracks.map((t) => [t.name, t]));
  const forward = map(crawl),
    held = map(carry);
  const idle = map(tread);
  const start = tread.tracks.find((t) => t.name === "pelvis.position"),
    end = forward.get("pelvis.position");
  if (!start || !end) return;
  const joints: Channel[] = [];
  for (const track of tread.tracks) {
    if (!track.name.endsWith(".quaternion") || /^(ik_|root\.|center_of_mass\.)/.test(track.name)) continue;
    const key = track.name.slice(0, -11);
    const bone = root.getObjectByName(key);
    const mirror = armTrack.test(track.name) && key.endsWith("_r");
    const stroke = (!free && mirror ? held : forward).get(track.name);
    // The two arms use opposite bone translations. Reflecting the
    // clavicle across the chest supplies the parent basis for mirroring
    // the entire left arm, including the keyed hand and fingers.
    const left = track.name.replace(/_r\./, "_l.");
    const sweep = free && armTrack.test(track.name) ? idle.get(left) : undefined;
    if (bone && stroke)
      joints.push({
        bone,
        tread: track,
        stroke,
        sweep,
        opposite: mirror,
        mirror: key === "clavicle_r",
        knee: key === "calf_l" || key === "calf_r",
        prior: q(),
      });
  }
  if (joints.some((c) => c.bone === hips))
    return {
      joints,
      hips,
      start,
      end,
      duration: tread.duration,
      middle: root.getObjectByName("spine_02"),
      high: root.getObjectByName("spine_04"),
      spine: root.getObjectByName("spine_01"),
      shoulder: root.getObjectByName("spine_05"),
      collarL: root.getObjectByName("clavicle_l"),
      collarR: root.getObjectByName("clavicle_r"),
      palmL: root.getObjectByName("hand_l"),
      palmR: root.getObjectByName("hand_r"),
      reach: root.getObjectByName("upperarm_l"),
      ankleL: root.getObjectByName("foot_l"),
      ankleR: root.getObjectByName("foot_r"),
      arm: root.getObjectByName("upperarm_r"),
      chest: root.getObjectByName("spine_03"),
      neck: root.getObjectByName("neck_01"),
      head: joints.find((c) => c.bone.name === "head")?.bone,
      left: root.getObjectByName("thigh_l"),
      right: root.getObjectByName("thigh_r"),
    };
}

export class SwimCycle {
  // The legacy carry stays available for historical and one-arm banks.
  constructor(private readonly free = false) {}
  private cycle?: Cycle;
  private stowing = false;
  private stowed?: T.Object3D;
  private submerged = 0;
  private across = 0;
  private phase = 0;
  private live = false;
  private readonly a = q();
  private readonly b = q();
  private readonly tmp = q();
  private readonly pitch = q();
  private readonly p = v();
  private readonly r = v();
  private readonly point = v();
  private readonly axis = v();
  private readonly space = q();
  private readonly delta = q();
  private bend(bone: T.Object3D | undefined, angle: number) {
    if (!bone?.parent || !angle) return;
    bone.parent.getWorldQuaternion(this.delta).invert().multiply(this.space);
    const axis = this.point.copy(this.axis).applyQuaternion(this.delta);
    bone.quaternion.premultiply(this.delta.setFromAxisAngle(axis, angle));
  }

  // Leave the authored sweep intact, including fingers and forearm
  // roll. Tip its plane about the shoulder so the hand catches water.
  private paddle(
    root: T.Object3D,
    arm: T.Object3D | undefined,
    hand: T.Object3D | undefined,
    amount: number,
    phase: number,
  ) {
    if (!arm || !hand || !amount) return;
    const shoulder = root.worldToLocal(arm.getWorldPosition(this.p));
    const direction = root.worldToLocal(hand.getWorldPosition(this.r)).sub(shoulder);
    const length = direction.length();
    if (length < 0.05) return;
    const target = 1.25 + 0.07 * Math.sin(phase * Math.PI * 2);
    if (shoulder.y + direction.y <= target) return;
    const angle =
      Math.asin(T.MathUtils.clamp(direction.y / length, -1, 1)) -
      Math.asin(T.MathUtils.clamp((target - shoulder.y) / length, -1, 1));
    this.axis.set(direction.z, 0, -direction.x);
    if (this.axis.lengthSq() < 1e-6) return;
    this.axis.normalize();
    this.bend(arm, Math.min(0.55, angle) * amount);
  }

  // Keep the recovering leg below the surface as the root climbs.
  // The run can start while a boot is still straight behind the hip.
  // Swing the whole trailing leg down on a smooth curve. Keep the knee
  // and ankle animation, then let the existing ground solver take over.
  landStroke(root: T.Object3D, thigh: T.Object3D, foot: T.Object3D, elapsed: number) {
    // The first grounded tick has zero elapsed time. On the quay
    // the root has already climbed by 20 cm on that tick, leaving
    // 1.10 m of water. Allow a little room above the ankle.
    if (!(elapsed >= 0 && elapsed < 0.24)) return;
    const target = 1.06 - 0.62 * T.MathUtils.smoothstep(elapsed, 0, 0.208);
    const at = root.worldToLocal(foot.getWorldPosition(this.r));
    if (at.y <= target) return;
    const hip = root.worldToLocal(thigh.getWorldPosition(this.p));
    const direction = at.sub(hip);
    const trail = T.MathUtils.smoothstep(-direction.z, 0.18, 0.52);
    if (!trail) return;
    const length = direction.length();
    const angle =
      Math.asin(T.MathUtils.clamp(direction.y / length, -1, 1)) -
      Math.asin(T.MathUtils.clamp((target - hip.y) / length, -1, 1));
    root.getWorldQuaternion(this.space);
    this.axis.set(direction.z, 0, -direction.x).normalize();
    this.bend(thigh, Math.min(0.56, angle) * trail);
  }

  get active() {
    return this.live;
  }
  // The selector may reassign visibility before another present(), or
  // even restart the body on that tick. Leave the stroke phase alone.
  releaseHeld() {
    if (this.stowed) this.stowed.visible = true;
    this.stowed = undefined;
  }
  present(model: T.Object3D) {
    if (!this.stowing || model !== this.stowed) this.releaseHeld();
    if (this.stowing && model.visible) {
      this.stowed = model;
      model.visible = false;
    }
  }
  reset(finishStroke = false) {
    this.releaseHeld();
    this.phase = this.across = this.submerged = 0;
    this.live = false;
    this.stowing = this.free && finishStroke;
  }

  apply(dt: number, root: T.Object3D, clips: ReadonlyMap<string, T.AnimationClip>, input: SwimDisplay) {
    if (!Number.isFinite(input.swimPosture)) {
      this.reset();
      return false;
    }
    const cycle = (this.cycle ??= bind(root, clips, this.free));
    if (!cycle) return false;
    const { hips, joints, start, end, duration } = cycle;
    const w = T.MathUtils.clamp(input.swimPosture!, 0, 1);
    const pitch = Number.isFinite(input.swimPitch) ? T.MathUtils.clamp(input.swimPitch!, -1, 1) : 0;
    const seconds = Math.max(0, dt);
    this.phase = (this.phase + seconds / duration) % 1;
    this.submerged = T.MathUtils.clamp(this.submerged + (input.swim === "Under" ? seconds : -seconds), 0, 0.45);
    const crawl = (4 * this.phase) % 1;
    const lateralSpeed = input.right ?? 0;
    this.across += T.MathUtils.clamp(lateralSpeed - this.across, -seconds * 3, seconds * 3);
    // The idle take carries an item on the right. During a real swim
    // both palms scull, even at rest or while changing depth. Keep the
    // phase continuous into the authored two-arm forward stroke.
    const sweep = this.free ? 1 - w : 0;
    this.stowing = this.free;
    const { a, b, tmp, p, r, point } = this;
    this.pitch.setFromAxisAngle(lateral, ((this.free ? 0.24 : 0) - pitch) * w);
    const continuous = this.live;
    const maxStep = seconds * 13.8,
      threshold = Math.cos(maxStep * 0.5);
    for (const channel of joints) {
      const { bone, tread, stroke, prior } = channel;
      read(tread, this.phase, a, tmp);
      if (channel.knee && w < 1) {
        // Keep the tread's recovery bent at the knee near full
        // extension so the sole stays above the bottom of the rig.
        const need = 1.49 - 2 * Math.asin(Math.min(1, Math.abs(a.z)));
        a.premultiply(tmp.setFromAxisAngle(hinge, -0.5 * (need + Math.hypot(need, 0.2))));
      }
      if (channel.sweep && sweep > 0) {
        read(channel.sweep, (this.phase * 2 + (channel.opposite ? 0.25 : 0)) % 1, b, tmp);
        if (channel.mirror) b.premultiply(tmp.set(0, 0, 1, 0));
        a.slerp(b, sweep);
      }
      read(stroke, crawl, b, tmp);
      a.slerp(b, w);
      if (bone === hips) a.premultiply(this.pitch);
      // Protect the wrap of fast shoulder keys. The posture from the
      // movement sample itself has no second ease or spring.
      else if (continuous && maxStep < Math.PI && Math.abs(prior.dot(a)) < threshold) {
        a.copy(prior.rotateTowards(a, maxStep));
      }
      bone.quaternion.copy(a);
      prior.copy(a);
    }
    // Parent space of the source pelvis is centimetres. The authoring
    // pivot is in the water. Restore the foot origin used by the actor.
    // Keep the source's lateral weight shift and vertical ripple.
    position(start, this.phase, p, point);
    position(end, crawl, r, point);
    const angle = w * (Math.PI / 2 - pitch),
      bob = T.MathUtils.lerp((p.y + 15) * 0.55, (r.y - 29) * 0.7, w);
    hips.position.set(
      T.MathUtils.lerp(p.x, r.x, w),
      130 - 35 * Math.cos(angle) - (this.free ? 13.85 : 15) * w + bob - 4 * (1 - w),
      -35 * Math.sin(angle) + T.MathUtils.lerp(p.z - 3, r.z + 53, w) * 0.42,
    );
    root.getWorldQuaternion(this.space);
    this.axis.set(1, 0, 0);
    // Lead with the face at the waterline. Share the turn between
    // upper spine and neck so the kick still follows the body pitch.
    if (this.free) {
      // Set the lower back along the surface, then unfold the upper
      // spine and look ahead. The legs trail below the roll of the hips.
      this.bend(cycle.spine, 0.37 * w);
      this.bend(cycle.middle, -0.06 * w);
      this.bend(cycle.chest, 0.12 * (1 - w) + w * (-0.328 + w * 0.43 * pitch));
      // The nominal head joint lies behind and below the visible face.
      // Raise the neck at the waterline, then tuck the chin so the eye
      // stays on the camera path. Counter the upper turn at the collars
      // to keep the filmed shoulder sweeps. Require an authored head track
      // so a partial rig cannot accumulate the correction on every tick.
      const lift = cycle.head ? w : 0;
      if (cycle.head) {
        // Source pelvis distances are centimetres. The feet sink under
        // the hips on the return to tread. Ease the rise about the neck.
        const rise = Math.max(0, pitch) * w;
        hips.position.y += 0.38 * w - 0.1 * (1 - w) - 7 * rise;
        hips.position.z += 4 * rise - 0.5 * (1 - w);
      }
      this.bend(cycle.high, -0.2 * w - 0.03 * lift);
      this.bend(cycle.shoulder, -0.405 * w - 0.4 * lift);
      this.bend(cycle.neck, -0.37 + 0.12 * lift);
      this.bend(cycle.head, 0.09 + 0.59 * lift);
      this.bend(cycle.collarL, 0.38 * w + 0.43 * lift);
      this.bend(cycle.collarR, 0.38 * w + 0.43 * lift);
      this.bend(cycle.arm, 0.33 * (1 - w) * (1 - sweep));
      // Let the feet follow the dive after the chest. At entry a rigid
      // turn about the pelvis exposes both boots behind the swimmer.
      // The current kick can still be rising on the fourteenth submerged
      // frame. Let the lower body follow a little later, at the same rate.
      const lag = Math.min(0.52, Math.max(0, -pitch) * 1.65) * (1 - T.MathUtils.smoothstep(this.submerged, 0.15, 0.44));
      this.bend(cycle.left, -(0.495 + lag) * w);
      this.bend(cycle.right, -(0.495 + lag) * w);
      this.axis.set(0, 0, 1);
      this.bend(cycle.spine, 0.12 * T.MathUtils.clamp(this.across, -1, 1) * sweep);
    } else {
      this.bend(cycle.chest, 0.12 * (1 - w) + w * w * (-0.445 + 0.43 * pitch));
      this.bend(cycle.neck, -0.37 * (1 - w));
      this.bend(cycle.arm, 0.33 + 0.26 * w);
    }
    this.axis.set(0, 1, 0).applyQuaternion(this.pitch);
    this.bend(cycle.reach, 0.16 * (1 - w));
    this.bend(cycle.left, -0.06 * w);
    this.bend(cycle.right, 0.06 * w);
    // A deep recovery folds the boots inward. Only open the hips
    // during the close pass, measured across the swimmer's own frame.
    if (cycle.ankleL && cycle.ankleR && w < 1) {
      cycle.ankleL.getWorldPosition(p).sub(cycle.ankleR.getWorldPosition(r));
      const across = p.applyQuaternion(this.delta.copy(this.space).invert()).x;
      const spacing = this.free ? 0.244 : 0.21;
      if (across < spacing) {
        this.axis.set(0, 0, 1);
        const spread = Math.min(spacing, (spacing - across) * 1.07) * (1 - w * w);
        this.bend(cycle.left, spread);
        this.bend(cycle.right, -spread);
      }
    }
    if (sweep > 0) {
      this.paddle(root, cycle.reach, cycle.palmL, sweep, this.phase * 2);
      this.paddle(root, cycle.arm, cycle.palmR, sweep, this.phase * 2 + 0.25);
    }
    this.live = true;
    return true;
  }
}
