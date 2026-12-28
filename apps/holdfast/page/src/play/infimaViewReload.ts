import {
  type Camera,
  type Object3DEventMap,
  type SkinnedMesh,
  type Interpolant,
  type KeyframeTrack,
  AnimationClip,
  BufferAttribute,
  Matrix4,
  Mesh,
  Object3D,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Material,
} from "three/webgpu";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import type { ForegroundHold } from "./infimaViewGloves.ts";
import { reach } from "./viewmodelCrawl.ts";

const ease = (t: number, a = 0, b = 1) => {
  const u = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return u * u * (3 - 2 * u);
};
const track = (clip: AnimationClip, name: string) => {
  const t = clip.tracks.find((x) => x.name === name);
  if (!t) throw Error("Missing reload track " + name);
  return t;
};
// three's types leave out the method its own mixer calls.
const reader = (t: KeyframeTrack, size: number) =>
  (t as unknown as { createInterpolant(out: Float32Array): Interpolant }).createInterpolant(new Float32Array(size));
const sampler = (clip: AnimationClip, name: string, size: number) => reader(track(clip, name), size);

/** The pack's take on the reload's own clock, with the tracks the reload brings in place of the pack's. */
export function onReloadClock(source: AnimationClip, reload: AnimationClip) {
  const clock = track(reload, "clock.position"),
    first = source.tracks[0].times[0];
  return new AnimationClip(
    source.name,
    -1,
    source.tracks.map((t) => {
      const own = reload.tracks.find((r) => r.name === t.name);
      if (own) return own.clone();
      const size = t.getValueSize(),
        out = t.clone(),
        values = new Float32Array(size * clock.times.length);
      const at = reader(t, size);
      clock.times.forEach((_, i) =>
        values.set(at.evaluate(first + (clock.values[3 * i] - 1) / 30) as Float32Array, size * i),
      );
      out.times = clock.times.slice();
      out.values = values;
      return out;
    }),
  );
}

// Of a front grip's own way off, the part that opens the fingers and clears it. The hand's path does the rest.
const CLEAR = 0.4;
// An upright grip is left and taken sideways, this far out, between these parts of each reload.
// Where in each reload the fingers stand open, on the way off and on the way back.
const OPEN = [
  [0.055, 0.742],
  [0.045, 0.84],
];
const SIDE = [
  [0, 0.085],
  [0, 0.085],
];
// How far a hand on its way to a bare gun closes, and from where in each reload.
const HALF = 0.55,
  CLOSE = [
    [0.64, 0.76],
    [0.79, 0.85],
  ],
  DIVE = [0.02, 0.055, 0.07, 0.142, 0.7];

// How fast the hand gives up what is left of its old way, into a reload and home from one cut short, in radians a second
// of a critical spring.
const INTO = 17,
  HOME = 10.5;
// Radians a second.
const OPENS = 15.5;
class Eased {
  readonly off = new Vector3();
  readonly speed = new Vector3();
  private readonly gone = new Vector3();
  step(dt: number, rate: number) {
    const { off, speed, gone } = this,
      fade = Math.exp(-rate * dt);
    gone.copy(speed).addScaledVector(off, rate).multiplyScalar(dt);
    off.add(gone).multiplyScalar(fade);
    speed.addScaledVector(gone, -rate).multiplyScalar(fade);
  }
  stop() {
    this.off.setScalar(0);
    this.speed.setScalar(0);
  }
}
const between = new Quaternion();
/** The turn from one to the other the short way, as an axis times its angle. */
function turned(from: Quaternion, to: Quaternion, out: Vector3) {
  between.copy(from).invert().premultiply(to);
  const side = between.w < 0 ? -1 : 1,
    s = Math.hypot(between.x, between.y, between.z);
  return out
    .set(between.x, between.y, between.z)
    .multiplyScalar(s < 1e-9 ? 2 * side : (side * 2 * Math.atan2(s, Math.abs(between.w))) / s);
}
class EasedTurn extends Eased {
  readonly want = new Quaternion();
  readonly wanted = new Quaternion();
  readonly last = new Quaternion();
  readonly before = new Quaternion();
}

const pair = (): Bones => [new Quaternion(), new Quaternion()];
// How fast an elbow opens or closes, in radians a second: just under what the view lets a joint do.
const ELBOW = 14;
type Bones = [Quaternion, Quaternion];
/** The arm between a shoulder and a hand, by its two bones' turns in the chest: which way the elbow stands out from the line between
 *  them, and how each bone is rolled in the plane of the three. Eased as that, and not bone by bone, it is one arm in every picture:
 *  nearly straight, two bones that turn on their own would swing the elbow round the line. An elbow bends one way only: a hold laid
 *  on a gun out of its reach can have it the wrong way round, and is read as the arm it stands for. */
class ArmWay {
  readonly side = new Eased();
  readonly rolls = new Eased();
  going = false;
  readonly rest = pair();
  readonly want = pair();
  readonly last = pair();
  readonly before = pair();
  private readonly ends: Vector3[];
  private readonly long: number[];
  private readonly hinge: Vector3;
  private readonly made = pair();
  private readonly chest = new Quaternion();
  private readonly frame = new Quaternion();
  private readonly spin = new Quaternion();
  private readonly basis = new Matrix4();
  private readonly to = new Vector3();
  private readonly reached = new Vector3();
  private readonly out = new Vector3();
  private readonly other = new Vector3();
  private readonly across = new Vector3();
  private readonly third = new Vector3();
  private readonly dirs = [new Vector3(), new Vector3()];
  private readonly theirs = [new Vector3(), new Vector3()];
  /** bent: the forearm's turn in the upper arm, of any arm bent as it should be. */
  constructor(
    private readonly chain: Object3D[],
    bent: Quaternion,
  ) {
    const ends = [chain[1].position, chain[2].position];
    this.ends = ends.map((e) => e.clone().normalize());
    this.long = ends.map((e) => e.length());
    this.hinge = this.ends[1].clone().applyQuaternion(bent).cross(this.ends[0]).normalize();
  }
  private inChest() {
    return this.chain[0].parent!.parent!.getWorldQuaternion(this.chest);
  }
  read(to: Bones) {
    this.inChest().invert();
    to.forEach((q, i) => q.copy(this.chest).multiply(this.chain[i].getWorldQuaternion(this.spin)).normalize());
  }
  stop() {
    this.side.stop();
    this.rolls.stop();
    this.going = false;
  }
  /** From the last two pictures, `per` of them a second. */
  start(per: number) {
    const { side, rolls } = this,
      a = new Vector3(),
      b = new Vector3();
    this.apart(this.last, side.off, rolls.off);
    this.apart(this.before, a, b);
    side.speed.subVectors(side.off, a).multiplyScalar(per);
    rolls.speed.subVectors(rolls.off, b).multiplyScalar(per);
    this.going = true;
  }
  /** On from the arm last drawn, at its own speed: the hold it goes to may move, or turn its elbow, without taking it along. */
  step(dt: number, rate: number) {
    this.apart(this.last, this.side.off, this.rolls.off);
    this.side.step(dt, rate);
    this.rolls.step(dt, rate);
  }
  get left() {
    return Math.max(this.side.off.length(), this.rolls.off.length());
  }
  /** Which way the elbow of `arm` stands out, the way its bones point, and how far its hand is. */
  private seen(arm: Bones, out: Vector3, dirs: Vector3[]) {
    const { to, ends, long } = this;
    dirs.forEach((d, i) => d.copy(ends[i]).applyQuaternion(arm[i]));
    const far = to.copy(dirs[0]).multiplyScalar(long[0]).addScaledVector(dirs[1], long[1]).length();
    to.divideScalar(far);
    out.copy(dirs[0]);
    out.addScaledVector(to, -out.dot(to)).normalize();
    if (this.across.crossVectors(dirs[1], dirs[0]).dot(this.third.copy(this.hinge).applyQuaternion(arm[0])) < 0)
      out.negate();
    return far;
  }
  private lastFar() {
    return this.reached
      .copy(this.ends[0])
      .applyQuaternion(this.last[0])
      .multiplyScalar(this.long[0])
      .addScaledVector(this.other.copy(this.ends[1]).applyQuaternion(this.last[1]), this.long[1])
      .length();
  }
  private plane(dir: Vector3, across: Vector3) {
    return this.frame.setFromRotationMatrix(this.basis.makeBasis(dir, across, this.third.crossVectors(dir, across)));
  }
  /** `arm`'s bones laid along others, each rolled in the new plane as it was in its own. */
  private laid(arm: Bones, dirs: Vector3[], side: Vector3) {
    const across = this.across;
    this.seen(arm, this.other, this.theirs);
    across.crossVectors(this.theirs[0], this.other).normalize();
    this.made.forEach((q, i) => q.copy(this.plane(this.theirs[i], across)).invert().multiply(arm[i]));
    across.crossVectors(dirs[0], side).normalize();
    this.made.forEach((q, i) => q.premultiply(this.plane(dirs[i], across)));
  }
  /** How `arm` differs from the one wanted. */
  apart(arm: Bones, side: Vector3, rolls: Vector3) {
    const { out, dirs } = this,
      a = new Vector3();
    this.seen(this.want, a, dirs);
    this.seen(arm, out, dirs);
    side.crossVectors(a, out);
    const s = side.length();
    side.multiplyScalar(s < 1e-9 ? 0 : Math.atan2(s, a.dot(out)) / s);
    this.laid(this.want, dirs, out);
    const [u, f] = this.made.map((q, i) => {
      const r = this.spin.copy(q).invert().premultiply(arm[i]),
        x = 2 * Math.atan2(r.x * dirs[i].x + r.y * dirs[i].y + r.z * dirs[i].z, r.w);
      return x > Math.PI ? x - 2 * Math.PI : x < -Math.PI ? x + 2 * Math.PI : x;
    });
    rolls.set(u, f, 0);
  }
  /** The arm wanted with its hand at `goal`, or as near as a bent elbow lets it, and its elbow and rolls so far off.
   *  The hand is drawn in or let out along the arm no faster than the elbow can turn. */
  solve(goal: Vector3, dt: number) {
    const {
        chain,
        to,
        out,
        dirs,
        made,
        side: { off: side },
        rolls: { off: rolls },
      } = this,
      [a, b] = this.long,
      shoulder = chain[0].getWorldPosition(new Vector3()),
      size = chain[1].getWorldPosition(dirs[0]).distanceTo(shoulder) / a;
    const most = Math.max(0.97 * (a + b), this.seen(this.want, out, dirs)),
      turn = side.length();
    if (turn > 1e-9) out.applyAxisAngle(this.third.copy(side).divideScalar(turn), turn);
    this.inChest();
    to.copy(goal).sub(shoulder).divideScalar(size).applyQuaternion(this.spin.copy(this.chest).invert());
    const bend = (d: number) => Math.acos(Math.max(-1, Math.min(1, (a * a + b * b - d * d) / (2 * a * b)))),
      now = bend(this.lastFar());
    const open = Math.max(
        now - ELBOW * dt,
        Math.min(now + ELBOW * dt, bend(Math.max(0.05 * (a + b), Math.min(most, to.length())))),
      ),
      far = Math.sqrt(a * a + b * b - 2 * a * b * Math.cos(open));
    to.normalize();
    out.addScaledVector(to, -out.dot(to)).normalize();
    const along = (a * a - b * b + far * far) / (2 * far);
    dirs[0]
      .copy(to)
      .multiplyScalar(along)
      .addScaledVector(out, Math.sqrt(Math.max(0, a * a - along * along)));
    dirs[1].copy(to).multiplyScalar(far).sub(dirs[0]).normalize();
    dirs[0].normalize();
    this.laid(this.want, dirs, out);
    made.forEach((q, i) => {
      q.premultiply(this.spin.setFromAxisAngle(dirs[i], i ? rolls.y : rolls.x));
      const bone = chain[i];
      bone.quaternion
        .copy(bone.parent!.getWorldQuaternion(this.spin).invert().multiply(this.chest).multiply(q))
        .normalize();
    });
  }
}

// Which magazine the hand has, by how much of each reload is done: the old one, then the fresh one.
const IN_HAND = [
  [
    [0.225, 0.64],
    [0.107, 0.4],
  ],
  [
    [2, 2],
    [0.142, 0.4],
  ],
];
// When each is in the gun.
const IN_WELL = [0, 0.6];
// Where the well stands open, and from where on a magazine is somewhere else than in the gun.
const OPENED = [
    [0.225, 0.4],
    [0.083, 0.4],
  ],
  LOOSE = [0.107, 0.083];
// A hand let go of a reload is on the gun again this long after, in seconds; halfway, a magazine it has is in the well.
const BREAK = 0.25;
// A magazine let go starts down this much faster than the reload had it, in centimetres a second, and falls for this long:
// out of the picture from every cut, stance and look, up or down.
const DROPPED = 150,
  FALLS = 0.5;
// The rules' reloads of this gun in seconds, with rounds left and empty, and what each magazine makes of them
// (WEAPONS in sim/weapons.ts, ATTACHMENTS in attachments.rs).
const LENGTH = [2, 2.6],
  MAGAZINES: Readonly<Record<string, number>> = { extended: 1.1, quickdraw: 0.7, "extended-quickdraw": 0.75 };
// A reload this far done is over, as far as the gun's way back goes: the hand is on it again.
const WHOLE = 0.9;
// How long the fingers take to close on the gun again.
const FINGERS = 0.3;
// Of the turn a magazine is put in with, what the wrist gives; the well does the rest.
const WRIST = 0.5;
// A share this far back is a reload begun again, with nothing off the gun yet; less is the clock put right.
const AGAIN = 0.08;
// Where in each reload the hand sets off for a front grip, and has it.
const HOMEWARD = [
  [0.66, 0.9],
  [0.8, 0.94],
];
// How far under its hold a hand comes home, in centimetres: a bare gun's, a front grip's, an upright one's. Down and in, then up,
// by these parts of its way: beside the handguard its fingers and its thumb would go through it.
// CLEARS: how far out it goes first, past the receiver. OUTS: how far open a thumb that lies along the handguard stays till then.
const UNDER = [5.5, 7, 9],
  DIP = [0, 0.4, 0.6, 1],
  CLEARS = 5,
  OUTS = 0.8,
  RETURN = [
    [0.7, 0.925],
    [0.8, 0.965],
  ];
/** What is left of an old way after `t` of `span` seconds: of where it was, and of how fast it went. */
const rest = (t: number, span: number) => {
  const u = Math.min(1, Math.max(0, t / span));
  return [1 - u * u * (3 - 2 * u), u * (1 - u) * (1 - u) * span];
};

/** The support hand through a reload. The takes and the hold under them only say where it should be, in the gun's frame.
 *  It is drawn where the last picture had it and eased from there: a reload begun, cut, or begun again moves the goal alone. */
export function reloadHand(
  root: Object3D,
  takes: Record<"part" | "empty" | "quick" | "quickEmpty", AnimationClip>,
  pose: ForegroundHold["l"],
  gun: AnimationClip[],
  body: AnimationClip[],
) {
  const find = (name: string) => {
    const o = root.getObjectByName(name);
    if (!o) throw Error("Missing hand joint " + name);
    return o;
  };
  const carrier = find("ik_hand_gun"),
    chain = ["upperarm_l", "lowerarm_l", "hand_l"].map(find),
    hand = chain[2];
  const joints = Object.keys(pose.joints).map((name) => ({ bone: find(name), name: name + ".quaternion" }));
  const bank = [takes.part, takes.empty, takes.quick, takes.quickEmpty].map((clip) => ({
    seconds: clip.duration,
    at: sampler(clip, "support.position", 3),
    turn: sampler(clip, "support.quaternion", 4),
    arm: chain.slice(0, 2).map((b) => sampler(clip, b.name + ".quaternion", 4)),
    joints: joints.map((j) => sampler(clip, j.name, 4)),
  }));
  const from = { position: new Vector3().fromArray(pose.position), turn: new Quaternion().fromArray(pose.turn) };
  // Where the hand comes to a gun with nothing fitted, and leaves a front grip, as fractions of each reload.
  const near = [
      [0.84, 0.925],
      [0.915, 0.965],
    ],
    leave = [
      [0.01, 0.13, 0.08],
      [0.01, 0.12, 0.07],
    ];
  const held = Object.values(pose.joints).map((j) => new Quaternion().fromArray(j as number[]));
  const goal = new Vector3(),
    now = new Vector3(),
    point = new Vector3(),
    middle = new Vector3(),
    by = new Vector3(),
    world = new Quaternion(),
    turn = new Quaternion(),
    q = new Quaternion();
  // The hand's place and turn are the gun's; the joints above and below it are their own.
  const place = Object.assign(new Eased(), {
      want: new Vector3(),
      wanted: new Vector3(),
      last: new Vector3(),
      before: new Vector3(),
    }),
    wrist = new EasedTurn();
  const bones = [find("clavicle_l"), chain[0], chain[1], ...joints.map((j) => j.bone)].map((bone) => ({
      bone,
      way: new EasedTurn(),
    })),
    turns = [wrist, ...bones.map((b) => b.way)],
    arms = new ArmWay(
      chain,
      new Quaternion().fromArray(bank[0].arm[1].evaluate(bank[0].seconds / 3) as Float32Array).normalize(),
    );
  // The old magazine and the fresh one, `moved` until the gun's own clip has them again; at, lie: where each was last drawn, in the view.
  const mags = ["Magazine", "Magazine_Reserve"].map((name) => ({
    name,
    bone: undefined as Object3D | undefined,
    moved: false,
    position: new Vector3(),
    turn: new Quaternion(),
    clip: gun.map((clip) => ({
      at: sampler(clip, name + ".position", 3),
      turn: sampler(clip, name + ".quaternion", 4),
      seconds: clip.duration,
    })),
    shown: false,
    at: new Vector3(),
    gap: new Vector3(),
    lie: new Quaternion(),
  }));
  const grips = body.map((clip) => ({
    seconds: clip.duration,
    root: sampler(clip, "ik_hand_root.quaternion", 4),
    at: sampler(clip, "ik_hand_gun.position", 3),
    turn: sampler(clip, "ik_hand_gun.quaternion", 4),
  }));
  const move = (x: (typeof mags)[number]) => {
    const b = (x.bone ??= find(x.name));
    if (!x.moved) {
      x.moved = true;
      x.position.copy(b.position);
      x.turn.copy(b.quaternion);
    }
    return b;
  };
  const sit = (x: (typeof mags)[number], share: number) => {
    const c = x.clip[which],
      t = share * c.seconds,
      b = move(x);
    b.position.fromArray(c.at.evaluate(t) as Float32Array);
    b.quaternion.fromArray(c.turn.evaluate(t) as Float32Array).normalize();
    return b;
  };
  const has = (i: number) => progress >= IN_HAND[which][i][0] && progress < IN_HAND[which][i][1];
  // Once a reload is cut. bring: the magazine the hand puts in the well on its way back. drop: the one it lets go of there and then.
  // kept: the fresh one of a gun with rounds left stays in a hand that begins again at once: it has no time to fetch another.
  // home: the hand on its one way back, through the well or not; `from` is the share it set off at where the reload itself times it.
  let rested: Vector3 | undefined;
  // loose: the hand is still on the way a cut sent it on, or on that of the reload begun after it.
  let loose = false,
    upright = false,
    braced = false,
    away = false,
    free = false,
    broken = false,
    kept = false,
    rounds = 0,
    cutAt = 0,
    bring = -1,
    drop = -1;
  let home: { t: number; span: number; via: boolean; from?: number; low?: number; back?: boolean } | undefined;
  // Each magazine in the air is one of its own, as it was last drawn. It falls by its own clock, for as long as it falls, whatever
  // the hand, the gun and the next reload do.
  const falling = new Set<{ node: Object3D; t: number; from: Vector3; speed: Vector3; down: Vector3 }>();
  let carry = 0,
    take = bank[0],
    progress = 0,
    which = 0,
    on = false,
    quick = false,
    slow = 1,
    passed = 0;
  // Counts the goals: a new one is eased to from the picture before it. No picture yet, nothing to ease from.
  // heard, over: the share a reload that waits for the well was last at, and how often one was begun over there.
  let heard = 0,
    over = 0,
    aim = 0,
    was = 0,
    seen = false,
    fresh = false,
    easing = false,
    pictured = 0;
  // A quickdraw magazine has its own way there and back; what the hand carries, by when it does, comes along.
  const carried = [
    [
      [0.22, 0.25, 0.6, 0.64],
      [2, 3, 2, 3],
    ],
    [
      [-1, -0.5, 0.35, 0.4],
      [-1, -0.5, 0.34, 0.38],
    ],
  ];
  const stand = new Quaternion(),
    lie = new Quaternion(),
    elbow = [new Quaternion(), new Quaternion()];
  const putBack = () =>
    mags.forEach((x) => {
      if (x.moved) {
        x.bone!.position.copy(x.position);
        x.bone!.quaternion.copy(x.turn);
        x.moved = false;
      }
    });
  const along = (i: number, share: number) => {
    const [a, b, d, e] = carried[i][which];
    return take === bank[which] ? 0 : ease(share, a, b) * (1 - ease(share, d, e));
  };
  const place3 = new Matrix4(),
    place4 = new Matrix4(),
    one = new Vector3(1, 1, 1);
  /** Where the reload itself has a magazine at `share`, in the view: the gun by its clip, the magazine by the gun's or the hand's. */
  const planned = (i: number, share: number, out: Vector3) => {
    const x = mags[i],
      up = (x.bone ??= find(x.name)).parent!,
      c = x.clip[which],
      g = grips[which],
      w = along(i, share),
      t = share * take.seconds;
    out.fromArray(c.at.evaluate(share * c.seconds) as Float32Array).applyMatrix4(up.matrixWorld);
    carrier.worldToLocal(out);
    if (w) {
      const plain = bank[which];
      q.fromArray(plain.turn.evaluate(t) as Float32Array)
        .normalize()
        .invert();
      turn
        .fromArray(take.turn.evaluate(t) as Float32Array)
        .normalize()
        .multiply(q);
      goal.fromArray(plain.at.evaluate(t) as Float32Array);
      out
        .sub(goal)
        .applyQuaternion(stand.identity().slerp(turn, w))
        .add(goal)
        .add(
          now
            .fromArray(take.at.evaluate(t) as Float32Array)
            .sub(goal)
            .multiplyScalar(w),
        );
    }
    const k = share * g.seconds,
      over = carrier.parent!;
    place3.compose(over.position, q.fromArray(g.root.evaluate(k) as Float32Array).normalize(), one);
    place4.compose(
      now.fromArray(g.at.evaluate(k) as Float32Array),
      q.fromArray(g.turn.evaluate(k) as Float32Array).normalize(),
      one,
    );
    return root.worldToLocal(out.applyMatrix4(place3.multiply(place4)).applyMatrix4(over.parent!.matrixWorld));
  };
  const follow = (time: number) => {
    const plain = bank[which];
    // From the plain way to this one, in the gun's frame.
    q.fromArray(plain.turn.evaluate(time) as Float32Array)
      .normalize()
      .invert();
    turn
      .fromArray(take.turn.evaluate(time) as Float32Array)
      .normalize()
      .multiply(q);
    carrier.getWorldQuaternion(world);
    carrier.updateWorldMatrix(true, false);
    mags.forEach((x, i) => {
      const w = along(i, progress);
      if (!w) return;
      const c = move(x);
      stand.identity().slerp(turn, w);
      const up = c.parent!;
      up.updateWorldMatrix(true, false);
      point.copy(c.position).applyMatrix4(up.matrixWorld);
      carrier.worldToLocal(point);
      goal.fromArray(plain.at.evaluate(time) as Float32Array);
      point.sub(goal).applyQuaternion(stand).add(goal);
      now
        .fromArray(take.at.evaluate(time) as Float32Array)
        .sub(goal)
        .multiplyScalar(w);
      c.position.copy(up.worldToLocal(carrier.localToWorld(point.add(now))));
      up.getWorldQuaternion(lie).invert().multiply(world).multiply(stand).multiply(q.copy(world).invert());
      c.quaternion.premultiply(lie.multiply(up.getWorldQuaternion(q))).normalize();
    });
  };
  /** How far under, `u` of the way home. */
  const under = (u: number) => UNDER[upright ? 2 : +braced] * ease(u, DIP[0], DIP[1]) * (1 - ease(u, DIP[2], DIP[3]));
  /** The hand's place and turn in the gun, and its joints, as they stand. */
  const read = (at: Vector3, to: (w: EasedTurn) => Quaternion) => {
    hand.updateWorldMatrix(true, false);
    carrier.updateWorldMatrix(true, false);
    carrier.worldToLocal(hand.getWorldPosition(at));
    to(wrist)
      .copy(carrier.getWorldQuaternion(turn).invert().multiply(hand.getWorldQuaternion(q)))
      .normalize();
    for (const { bone, way } of bones) to(way).copy(bone.quaternion);
  };
  /** A magazine that has fallen: the renderer lets go of what it kept for this copy. What the copy is made of is the gun's. */
  const gone = (f: { node: Object3D }) => {
    f.node.removeFromParent();
    f.node.traverse((o) => {
      const m = o as SkinnedMesh;
      if (!m.isMesh) return;
      (m as Object3D<Object3DEventMap & { dispose: object }>).dispatchEvent({ type: "dispose" });
      if (m.isSkinnedMesh) m.skeleton.dispose();
    });
  };
  const cut = () => {
    // A swap, the water, a refit: whatever stopped it, only how far it had come counts.
    on = false;
    away = seen;
    aim++;
    heard = 0;
    cutAt = progress;
    broken = seen && progress < WHOLE;
    loose ||= broken;
    const [old, fresh] = mags,
      open = progress >= OPENED[which][0] && progress < OPENED[which][1];
    // With rounds left the old one goes back; an empty gun is given the fresh one. What else the hand had, it drops.
    bring = seen && open ? which : -1;
    drop =
      !seen || progress < LOOSE[which]
        ? -1
        : which
          ? old.shown
            ? 0
            : -1
          : progress < 0.4
            ? fresh.shown
              ? 1
              : -1
            : old.shown && progress < IN_HAND[0][0][1]
              ? 0
              : -1;
    if (kept) {
      drop = 1;
      kept = false;
    }
    for (const x of mags) x.gap.setScalar(NaN);
    home = seen ? { t: 0, span: BREAK, via: bring >= 0 } : undefined;
  };
  const stop = () => {
    place.stop();
    arms.stop();
    turns.forEach((t) => t.stop());
    loose = false;
  };
  const reset = () => {
    putBack();
    away = on = seen = fresh = easing = broken = kept = false;
    home = undefined;
    bring = drop = -1;
    carry = 0;
    stop();
    mags.forEach((x) => {
      x.shown = false;
    });
    falling.forEach(gone);
    falling.clear();
  };
  return {
    from,
    /** Told by the magazine fitted. */
    set magazine(id: string) {
      quick = id.includes("quickdraw");
      slow = MAGAZINES[id] ?? 1;
    },
    /** Told by the grip fitted: one that stands up is let go of before it is left, and taken from the side. */
    set upright(on: boolean) {
      upright = on;
    },
    set braced(on: boolean) {
      braced = on;
    },
    /** The gun is out of sight: the next picture has nothing to come from. */
    reset,
    step(at: number, empty: boolean, dt: number) {
      putBack();
      passed = dt;
      if (on && (at < 0 || at < progress - AGAIN)) {
        cut();
        if (at >= 0 && drop === 1 && !empty) {
          drop = -1;
          kept = true;
        }
      }
      if (kept && (at < 0 || empty)) {
        drop = 1;
        kept = false;
      }
      if (at < 0) return;
      if (away) {
        // Begun again at once, the well is filled first.
        if (bring >= 0) {
          if (at < heard - 1e-6) over++;
          heard = at;
          return;
        }
        away = false;
        home = undefined;
        aim++;
      }
      const way = +empty + (quick ? 2 : 0),
        begun = !on || at < progress - 1e-6 || take !== bank[way],
        length = LENGTH[+empty] * slow,
        since = progress;
      // The clock put back a little leaves a hand on its way home on it.
      const homing = on && home?.from !== undefined && take === bank[way],
        [a, b] = HOMEWARD[+empty];
      if (begun && !homing) {
        aim++;
        home = undefined;
      } else if (at > since) passed = (at - since) * length;
      on = true;
      broken = false;
      progress = at;
      which = +empty;
      take = bank[way];
      // A front grip is come home to the same way, by the reload's own clock from the picture before.
      // Past the end of that way with the hand not on it (a long picture, a view opened late), it is there.
      if (braced && !home && at >= (begun ? b : a)) {
        home = { t: 0, span: Math.max(0.001, (b - since) * length), via: false, from: begun ? at - 0.001 : since };
        aim++;
      }
      // Put back by more than a tick, it sets off for the grip again from where it is.
      if (homing && since - at > 1.5 / 64 / length) {
        home = { t: 0, span: Math.max(0.001, (b - at) * length), via: false, from: at, back: true };
        aim++;
      }
      if (home?.from !== undefined) home.t = Math.max(0, at - home.from) * length;
    },
    /** The rounds in the old magazine, `left` in the gun's: those it was last drawn with once a reload is cut, none seen in the gun. */
    rounds(left: number) {
      if (on) rounds = left;
      return on || bring >= 0 || drop >= 0 ? rounds : 0;
    },
    /** Which goal the gun is on: the hand's, and each reload begun over while the hand is still on its way. */
    get goal() {
      return aim + over;
    },
    /** A reload has the hand. */
    get on() {
      return on || away;
    },
    /** The hand is away from the gun, or coming back to it, and no reload is to be seen through. */
    get broken() {
      return broken;
    },
    /** A view opened part way through a reload has nothing to come from. */
    get opening() {
      return on && !seen;
    },
    /** So has what is left of one. */
    get active() {
      return on || away || easing;
    },
    /** How firmly the hold lies under it: a hand on its way back comes to all of it. */
    support(fit: number) {
      return on || away || easing ? 1 : fit;
    },
    /** The firing hand keeps its hold all through: only the support hand works. */
    carrying(fit: number, dt: number) {
      return (carry =
        on && !seen
          ? 1
          : on || away || easing
            ? Math.min(1, Math.max(fit, carry + 4 * dt))
            : Math.max(fit, carry - 4 * dt));
    },
    /** How much of a front grip's own hold the hand has, and how far out along that grip's way off it is. */
    grip() {
      const t = progress,
        l = leave[which],
        out = t < 0.4;
      if (away || home) return { contact: 1, travel: 0, fingers: 1 };
      return {
        contact: out ? 1 - ease(t, l[0], l[1]) : 0,
        travel: CLEAR * (out ? +!upright * ease(t, 0, l[2]) : 1),
        fingers: out ? +!upright * (1 - Math.min(1, t / 0.05)) : 0,
      };
    },
    /** After the hold has been laid on: that saves these joints and puts them back. */
    apply() {
      if (!on || home) return;
      const time = progress * take.seconds,
        [a0, b0] = OPEN[which],
        fingers =
          (!upright ? progress : progress < 0.4 ? Math.max(progress, a0) : Math.min(progress, b0)) * take.seconds;
      // The gun rises out of the arm's reach three ticks into a reload: off an upright grip the hand opens as wide as it comes back.
      const wide = upright ? 1 - ease(progress, 0.045, 0.1) : 0;
      // On its way to a bare gun the hand is half closed, round what it is to take.
      // Leaving an empty gun it dives under the eye: open fingers would stand in the picture by themselves.
      const round = braced
        ? 0
        : progress < 0.5
          ? which * DIVE[4] * ease(progress, DIVE[0], DIVE[1]) * (1 - ease(progress, DIVE[2], DIVE[3]))
          : HALF * ease(progress, CLOSE[which][0], CLOSE[which][1]);
      if (take !== bank[which]) follow(time);
      // The hold's own arm, aimed or not, is the one it comes home to.
      const mine = ease(progress, near[which][0], near[which][1]);
      chain.slice(0, 2).forEach((b, i) => elbow[i].copy(b.quaternion));
      // The hold may have strained the arm after a gun tipped out of its reach: the fitted elbow comes first.
      take.arm.forEach((a, i) =>
        chain[i].quaternion
          .fromArray(a.evaluate(time) as Float32Array)
          .normalize()
          .slerp(elbow[i], mine),
      );
      hand.updateWorldMatrix(true, false);
      carrier.updateWorldMatrix(true, false);
      goal.fromArray(take.at.evaluate(time) as Float32Array);
      if (upright && progress < 0.4) {
        const [a, b] = SIDE[which];
        goal
          .sub(from.position)
          .multiplyScalar(0.25 + 0.75 * ease(progress, a, b))
          .add(from.position);
      }
      if (!braced) goal.z -= under((progress - RETURN[which][0]) / (RETURN[which][1] - RETURN[which][0]));
      carrier.localToWorld(goal);
      // A gun still coming up from a sprint can be out of reach: the arm stops short of straight, where its elbow would flip.
      const shoulder = chain[0].getWorldPosition(point),
        bend = chain[1].getWorldPosition(middle),
        far = 0.97 * (shoulder.distanceTo(bend) + bend.distanceTo(hand.getWorldPosition(now)));
      if (goal.distanceTo(shoulder) > far) goal.sub(shoulder).setLength(far).add(shoulder);
      reach(chain, goal);
      world
        .fromArray(take.turn.evaluate(time) as Float32Array)
        .normalize()
        .premultiply(carrier.getWorldQuaternion(turn));
      hand.quaternion.copy(hand.parent!.getWorldQuaternion(turn)).invert().multiply(world).normalize();
      joints.forEach(({ bone }, i) => {
        bone.quaternion.fromArray(take.joints[i].evaluate(fingers) as Float32Array).normalize();
        if (wide)
          bone.quaternion.slerp(
            q.fromArray(take.joints[i].evaluate(b0 * take.seconds) as Float32Array).normalize(),
            wide,
          );
        if (round) bone.quaternion.slerp(held[i], round);
      });
    },
    /** Once the arm is as it is drawn: the magazines, `meshes`, with the hand that has them. busy: on a wall or in
     *  the water, it brings none along. */
    hang(dt: number, meshes: Object3D[], camera: Camera, busy: boolean) {
      free = busy || (free && easing);
      if (!on && !away && bring < 0 && !falling.size) return;
      hand.updateWorldMatrix(true, false);
      carrier.updateWorldMatrix(true, false);
      root.updateWorldMatrix(true, false);
      const seat = home?.via ? home.t / (BREAK / 2) : 1;
      mags.forEach((x, i) => {
        const mesh = meshes[i];
        /** In the drawn hand as the clip's own hand has it at `share`. */
        const carried = (of: typeof take, share: number) => {
          const b = move(x),
            up = b.parent!;
          b.updateWorldMatrix(true, false);
          carrier.localToWorld(goal.fromArray(of.at.evaluate(share * of.seconds) as Float32Array));
          q.fromArray(of.turn.evaluate(share * of.seconds) as Float32Array).normalize();
          carrier.getWorldQuaternion(world).multiply(q).invert().premultiply(hand.getWorldQuaternion(turn));
          b.getWorldPosition(now).sub(goal).applyQuaternion(world).add(hand.getWorldPosition(point));
          b.getWorldQuaternion(q).premultiply(world);
          b.position.copy(up.worldToLocal(now));
          b.quaternion.copy(up.getWorldQuaternion(world).invert().multiply(q)).normalize();
        };
        if (i && kept) {
          // Its way in the hand runs back from where the last reload had it to where the next takes it up.
          const a = IN_HAND[0][1][0],
            share = on ? a : cutAt + (a - cutAt) * (bring >= 0 ? ease(seat) : 1);
          if (on && progress >= a) {
            kept = false;
            carried(take, progress);
          } else {
            sit(x, share);
            carried(bank[which], share);
          }
        } else if (on) {
          if (easing && !free && has(i)) carried(take, progress);
        } else if (i === bring) {
          const [a, b] = IN_HAND[which][i],
            share = Math.min(b - 0.001, Math.max(a, cutAt));
          sit(x, share);
          carried(bank[which], share);
          // A hand on a wall or in the water has left it behind: what lies between them is closed on the way.
          if (isNaN(x.gap.x)) {
            if (x.shown)
              x.gap.copy(x.bone!.parent!.worldToLocal(root.localToWorld(now.copy(x.at)))).sub(x.bone!.position);
            else x.gap.setScalar(0);
          }
          x.bone!.position.addScaledVector(x.gap, 1 - ease(seat));
          // The last of the way is the well's.
          const own = ease(seat, 0.6, 1),
            c = x.clip[which];
          x.bone!.position.lerp(now.fromArray(c.at.evaluate(IN_WELL[i] * c.seconds) as Float32Array), own);
          x.bone!.quaternion.slerp(
            q.fromArray(c.turn.evaluate(IN_WELL[i] * c.seconds) as Float32Array).normalize(),
            own,
          );
        } else if (!i) sit(x, 0);
        if (i === drop) {
          // Let go where it was last drawn, as fast as the reload moves it there and not as the pictures fell.
          const up = (x.bone ??= find(x.name)).parent!,
            size = up.getWorldScale(now).x / root.getWorldScale(point).x,
            node = new Object3D(),
            body = clone(mesh);
          // Down is the picture's: with the world's it would hang there, only smaller, before a player looking at his feet.
          const down = new Vector3(0, -1, 0)
            .transformDirection(camera.matrixWorld)
            .transformDirection(place3.copy(root.parent!.matrix).invert());
          const early = Math.max(0, cutAt - 0.01),
            late = cutAt + 0.01,
            speed = planned(i, late, new Vector3())
              .sub(planned(i, early, point))
              .divideScalar((late - early) * LENGTH[which] * slow)
              .clampLength(0, 400 * size);
          // Let go is not thrown up. The old one of an empty gun is falling already.
          speed.addScaledVector(down, (which ? 0 : DROPPED * size) - Math.min(0, speed.dot(down)));
          node.name = "Magazine_Dropped";
          node.quaternion.copy(x.lie);
          node.scale.setScalar(size);
          body.visible = true;
          node.add(body);
          root.add(node);
          falling.add({ node, t: 0, from: x.at.clone(), speed, down: down.multiplyScalar((981 * size) / 2) });
          drop = -1;
        }
        if (bring >= 0) mesh.visible = i === bring;
        if (i && kept) mesh.visible = true;
        x.shown = mesh.visible;
        if (!x.shown) return;
        const b = (x.bone ??= find(x.name));
        b.updateWorldMatrix(true, true);
        root.worldToLocal(b.getWorldPosition(x.at));
        x.lie.copy(root.getWorldQuaternion(q).invert().multiply(b.getWorldQuaternion(world)));
      });
      if (bring >= 0 && seat >= 1) bring = -1;
      for (const f of falling) {
        f.t += dt;
        f.node.position
          .copy(f.from)
          .addScaledVector(f.speed, f.t)
          .addScaledVector(f.down, f.t * f.t);
        if (f.t > FALLS) {
          gone(f);
          falling.delete(f);
        }
      }
    },
    /** Last, once every layer has said where the hand should be. */
    draw(dt: number) {
      read(place.want, (w) => w.want);
      arms.read(arms.want);
      // Under a gun still on its way home the hold strains the arm to its end: the hand and the elbow set off for where they were at rest.
      if (!on && !away && !easing) {
        (rested ??= new Vector3()).copy(place.want);
        arms.rest.forEach((q, i) => q.copy(arms.want[i]));
      } else if (rested && loose && home && home.from === undefined) {
        place.want.lerp(rested, 1 - ease(home.t, 0, home.span));
        arms.want.forEach((q, i) => q.copy(arms.rest[i]));
      }
      if (seen && aim !== was) {
        const per = pictured ? 1 / pictured : 0;
        place.off.subVectors(place.last, place.want);
        place.speed.subVectors(place.last, place.before).multiplyScalar(per);
        for (const t of turns) {
          turned(t.want, t.last, t.off);
          turned(t.before, t.last, t.speed).multiplyScalar(per * (home ? 0.7 : 1));
        }
        if (!arms.going) arms.start(per);
        easing = true;
        fresh = !home;
        if (home) home.low = home.back ? 0 : ease(place.off.length(), 2, 8);
      } else if (fresh && dt > 0) {
        // What is given up moves with the old way's speed less the new one's own, known a picture on.
        fresh = false;
        place.speed.addScaledVector(now.subVectors(place.want, place.wanted), -1 / dt);
        for (const t of turns) t.speed.addScaledVector(turned(t.wanted, t.want, now), -1 / dt);
      }
      was = aim;
      place.wanted.copy(place.want);
      for (const t of turns) t.wanted.copy(t.want);
      if (loose) arms.step(dt, on ? INTO : HOME);
      const add = (t: EasedTurn, off: Vector3, to: Quaternion) => {
        const angle = off.length();
        return to
          .copy(t.want)
          .premultiply(angle > 1e-9 ? q.setFromAxisAngle(now.copy(off).divideScalar(angle), angle) : q.identity());
      };
      const arm = (off: Vector3) => {
        hand.updateWorldMatrix(true, false);
        carrier.localToWorld(goal.copy(place.want).add(off));
        if (loose) arms.solve(goal, dt);
        else reach(chain, goal);
      };
      if (home) {
        // One way from where it was to where it is wanted, through the well if there is a magazine to put in.
        if (home.from === undefined) home.t += dt;
        const { t, span, via, low = 0 } = home,
          half = span / 2,
          [o, s] = via || !low ? rest(t, span) : rest(t, DIP[2] * span),
          late = via ? half : 0,
          [f, g] = rest(t - late, low ? Math.min(FINGERS, DIP[2] * (span - late)) : FINGERS),
          u = (t - late) / (span - late);
        const left = (w: Eased, a: number, b: number, to: Vector3) =>
          to.copy(w.off).multiplyScalar(a).addScaledVector(w.speed, b);
        bones.forEach(({ bone, way }, i) => {
          add(way, left(way, ...((i < 3 ? [o, s] : [f, late ? 0 : g]) as [number, number]), point), bone.quaternion);
          // Beside the handguard the thumb stands off it until the hand is up.
          if (low && braced && !upright && bone.name.startsWith("thumb"))
            bone.quaternion.slerp(
              q.fromArray(take.joints[i - 3].evaluate(OPEN[which][1] * take.seconds) as Float32Array).normalize(),
              low * OUTS * ease(u, 0, DIP[2]) * (1 - ease(u, 0.85, 1)),
            );
        });
        left(place, o, s, by);
        add(wrist, left(wrist, o, s, point), world);
        if (via) {
          const pass = ease(t, 0, half) * (1 - ease(t, half, span)),
            [a, b] = rest(half, span),
            plain = bank[which],
            at = (OPENED[which][which ? 1 : 0] - (which ? 0.001 : 0)) * plain.seconds;
          middle
            .fromArray(plain.at.evaluate(at) as Float32Array)
            .sub(place.want)
            .sub(left(place, a, b, point));
          by.addScaledVector(middle, pass);
          add(wrist, left(wrist, a, b, point), turn);
          turned(turn, lie.fromArray(plain.turn.evaluate(at) as Float32Array).normalize(), point).multiplyScalar(
            pass * WRIST,
          );
          const angle = point.length();
          if (angle > 1e-9) world.premultiply(q.setFromAxisAngle(point.divideScalar(angle), angle));
        }
        if (low) {
          by.z -= low * under(u);
          by.x += low * CLEARS * ease(u, 0.02, 0.25) * (1 - ease(u, 0.4, 0.65));
        }
        lie.copy(world);
        arm(by);
        world.copy(lie).premultiply(carrier.getWorldQuaternion(turn));
        hand.quaternion.copy(hand.parent!.getWorldQuaternion(turn)).invert().multiply(world).normalize();
        if (t >= Math.max(span * 1.28, late + FINGERS)) {
          if (away) {
            home = undefined;
            away = broken = false;
            aim++;
          } else {
            easing = false;
            stop();
          }
        }
      } else if (easing) {
        const rate = on ? INTO : HOME;
        place.step(dt, rate);
        let left = Math.max(place.off.length() / 5, loose ? arms.left : 0);
        for (const t of turns) {
          t.step(dt, rate);
          left = Math.max(left, t.off.length());
        }
        if (left < 0.001) {
          easing = false;
          stop();
        }
        for (const { bone, way } of bones) add(way, way.off, bone.quaternion);
        arm(place.off);
        add(wrist, wrist.off, world).premultiply(carrier.getWorldQuaternion(turn));
        hand.quaternion.copy(hand.parent!.getWorldQuaternion(turn)).invert().multiply(world).normalize();
      }
      // Off an upright grip every finger opens at once, each as fast as a finger may.
      if (on && !home && upright && seen && progress < 0.1)
        for (const { bone, way } of bones.slice(3))
          bone.quaternion.copy(q.copy(way.last).rotateTowards(bone.quaternion, OPENS * dt));
      if (!seen || passed > 0) {
        place.before.copy(place.last);
        for (const t of turns) t.before.copy(t.last);
        arms.before.forEach((q, i) => q.copy(arms.last[i]));
        pictured = passed;
      }
      read(place.last, (w) => w.last);
      arms.read(arms.last);
      if (!seen) {
        place.before.copy(place.last);
        arms.before.forEach((q, i) => q.copy(arms.last[i]));
        for (const t of turns) t.before.copy(t.last);
      }
      seen = true;
    },
  };
}

/** The top cartridges of a magazine, on the bones the pack moves them by: `left` of them, no more than can be seen. */
export function magazineRounds(magazine: Object3D, geometry: BufferGeometry, material: Material, seen = 3) {
  const like = magazine.getObjectByProperty("isMesh", true)!;
  const rounds = Array.from({ length: seen }, () => {
    const m = new Mesh(geometry, material);
    // The name the magazine variants leave alone.
    m.name = "loadedRound";
    m.layers.mask = like.layers.mask;
    m.receiveShadow = like.receiveShadow;
    return m;
  });
  let shown = 0;
  return (left: number) =>
    left !== shown &&
    rounds.forEach((m, i) => {
      shown = left;
      const bone = left > i && magazine.getObjectByName("Bullet_" + String(left - i).padStart(3, "0"));
      if (bone) bone.add(m);
      else m.removeFromParent();
    });
}

const v = new Vector3(),
  TOP = [
    [-0.377, 0.75, 9.39],
    [0.363, 0.75, 8.93],
  ] as [number, number, number][];
const CARRIED = new Matrix4().set(-0.01, 0, 0, 0, 0, 0, 0.01, 0, 0, 0.01, 0, 0, 0, 0, 0, 1);

/** The same cartridges in the gun others carry, whose magazine is one still mesh: the top two of a full one, unseen until
 *  a reload takes it out. Its file is turned half round from the first-person magazine's, and in metres. */
export function carriedRounds(gun: Object3D, round: Object3D) {
  const magazine = gun.getObjectByName("magazine"),
    part = round.getObjectByProperty("isMesh", true) as Mesh | undefined;
  let brass: Material | undefined;
  gun.traverse((o) => {
    const m = (o as Mesh).material as Material | undefined;
    if (m?.name === "MI_TFA_AR_04") brass = m;
  });
  if (!magazine) return;
  if (!part || !brass) throw Error("Missing magazine rounds");
  const source = part.geometry,
    count = source.getAttribute("position").count,
    index = source.getIndex()!;
  const two = source.clone(),
    m = new Matrix4();
  for (const name of ["position", "normal", "uv"]) {
    const a = source.getAttribute(name),
      values = new Float32Array(2 * count * a.itemSize);
    TOP.forEach((at, k) => {
      const copy = a.clone();
      if (name !== "uv")
        copy.applyMatrix4(name === "normal" ? m.copy(CARRIED) : m.makeTranslation(...at).premultiply(CARRIED));
      if (name === "normal")
        for (let i = 0; i < count; i++) {
          v.fromBufferAttribute(copy, i).normalize();
          copy.setXYZ(i, v.x, v.y, v.z);
        }
      values.set(copy.array as Float32Array, k * count * a.itemSize);
    });
    two.setAttribute(name, new BufferAttribute(values, a.itemSize));
  }
  two.setIndex([...index.array, ...Array.from(index.array, (i) => i + count)]);
  two.computeBoundingBox();
  two.computeBoundingSphere();
  const mesh = new Mesh(two, brass);
  mesh.name = "loadedRound";
  mesh.visible = false;
  magazine.add(mesh);
}
