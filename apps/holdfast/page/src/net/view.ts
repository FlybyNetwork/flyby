// What online play draws from the netcode's data, with no drawing: other players between their records at a fixed
// delay, and the local player's correction carried as a visual offset that decays. Neither ever turns the view.
import layout from "../../rules/js/layout.json";
import type { NetClient } from "./client.ts";
import type { Climb, OtherRecord } from "./others.ts";
import { FLAGS, SNAPSHOT_EVERY, STEP_TICKS, TICK_RATE, type Hips } from "./protocol.ts";
import { TRAVERSAL_OVER, VAULT_EXIT_SPEED } from "../sim/numbers.ts";

/** Other players are drawn this many ticks behind the newest snapshot heard: two snapshot gaps (62.5 ms), so one lost
 *  snapshot still leaves a record on each side. */
export const DELAY_TICKS = 2 * SNAPSHOT_EVERY;
/** Past its newest record a player is held where that record has it, never carried on (records that arrive late would
 *  pull it back), and its velocity (which drives its legs) eases to zero over this long (100 ms): a body whose records
 *  stopped comes to rest, not running on the spot. */
export const STOP_TICKS = 0.1 * TICK_RATE;
/** Draw-clock rates, as a share of real time: it slows to MIN_RATE when ahead of its target and speeds to MAX_RATE when
 *  behind, never backwards (0.8 and 1.25: a running player drawn a fifth slower or a quarter faster for a moment). */
export const MIN_RATE = 0.8,
  MAX_RATE = 1.25;
/** The rate added per tick of error before the limits: two ticks behind runs at 1.2. */
const GAIN = 0.1;
/** A gap in arrivals (a stall, a hitch) the draw clock bridges by interpolation, not by a jump: 250 ms. */
export const GAP_TICKS = 0.25 * TICK_RATE;
/** Further behind its target than this the clock jumps forward to it less this: the records it would draw from are gone.
 *  The kept records (others.ts KEPT) reach back DELAY_TICKS + GAP_TICKS + one snapshot gap before the newest. */
export const JUMP_BEHIND = GAP_TICKS;

/** The tick other players are drawn at: runs on real elapsed time toward the newest snapshot heard less DELAY_TICKS (that
 *  target runs on with time for one snapshot gap, then holds until the next arrives). Never moves backwards. */
export class Playout {
  tick = NaN;
  /** The share of each player's velocity (its legs) shown: falls to 0 over STOP_TICKS of real time while the clock is
   *  held at the newest tick heard (a stalled link, where every player's newest record is there), rises back as fast. */
  motion = 1;
  private heardTick = -1;
  private heardAt = 0;
  private last = NaN;
  /** A snapshot of server tick `tick` arrived at `now` ms: only the newest is kept, the clock moves in advance(). */
  heard(tick: number, now: number): void {
    if (tick <= this.heardTick) return;
    this.heardTick = tick;
    this.heardAt = now;
  }
  /** Where the clock is steered at `now` ms; NaN before any snapshot. */
  target(now: number): number {
    if (this.heardTick < 0) return NaN;
    return this.heardTick - DELAY_TICKS + Math.min(SNAPSHOT_EVERY, ((now - this.heardAt) * TICK_RATE) / 1000);
  }
  /** Moves the draw clock to `now` ms; never past the newest tick heard. */
  advance(now: number): number {
    const want = this.target(now);
    if (Number.isNaN(want)) return this.tick;
    if (Number.isNaN(this.tick)) this.tick = want;
    else {
      const real = (Math.max(0, now - this.last) * TICK_RATE) / 1000;
      // Steered by where a real-time clock would be now, so on a steady link it sits on its target, not a frame ahead.
      const off = want - this.tick - real,
        rate = Math.max(MIN_RATE, Math.min(MAX_RATE, 1 + GAIN * off)),
        to = this.tick + real * rate;
      // The real time (ticks) of this frame spent held at the cap.
      const held = Math.min(real, Math.max(0, to - this.heardTick) / rate);
      const m = Math.min(1, this.motion + (real - 2 * held) / STOP_TICKS);
      this.motion = m > 1e-9 ? m : 0;
      this.tick = Math.max(this.tick, Math.min(to, this.heardTick));
      if (want - this.tick > JUMP_BEHIND) this.tick = want - JUMP_BEHIND;
    }
    this.last = now;
    return this.tick;
  }
}

export interface Pose {
  pos: [number, number, number];
  vel: [number, number, number];
  yaw: number;
  pitch: number;
  stance: number;
  flags: number;
  weapon: number;
  /** The gun's fit (protocol FIT_*). */ fit?: number;
  shots: number;
  /** The yaw and pitch the newest pull's shots left along, when not the view's (OtherRecord.shot). */
  shot?: [number, number];
  /** Lean (-1 to 1) and eye height (m), between records as position is. */
  lean: number;
  eye: number;
  /** The swim posture (0 treading to 1 flat) and the flat body's pitch (rad), between records as position is. */
  swim: number;
  swimPitch: number;
  /** The hips and turn step at the moment drawn (hipsAt). */
  hips?: Hips;
  /** The climb or vault drawn (climbAt), its time that of the moment drawn. */
  climb: Climb | null;
  /** Seconds the moment drawn is past where the climb drawn began, or ended once ended (LocomotionInput.late). */
  late?: number;
  /** The tick the latest placing or rescue drawn by now is stepped from, when one is known. */
  placed?: number;
  /** While it reloads (reloadThen): the reload's Reloading, and the seconds it is into it. */
  reloadSince?: number;
  reloadLate?: boolean;
  reloadFor?: number;
}

/** An angle in [-π, π). */
export const wrapAngle = (a: number) => a - 2 * Math.PI * Math.floor((a + Math.PI) / (2 * Math.PI));

/** Puts on a pose drawn at `t` the reload it is in, from its records, oldest first. */
export function reloadThen(pose: Pose, records: readonly OtherRecord[], t: number) {
  if (!(pose.flags & FLAGS.reloading)) return;
  let r = records[0];
  for (const o of records) if (o.tick <= t) r = o;
  if (!r.reload) return;
  pose.reloadSince = r.reload.since;
  pose.reloadLate = r.reload.late;
  pose.reloadFor = Math.max(0, t - r.reload.since - 1) / TICK_RATE;
}

/** A player at fractional tick `t` from its records (any order): between the two around it, yaw the short way; past the
 *  newest held there, its velocity easing out over STOP_TICKS; before the oldest, the oldest. Discrete parts (stance,
 *  flags, weapon) from the record at or before `t`, except across a climb (climbAt) and pushing, from the record whose
 *  move the velocity is. `motion`: the share of velocity shown (Playout.motion). `slip`: the rules' edge slip, taken out of
 *  the velocity. Null with no records. */
export function poseAt(
  records: readonly OtherRecord[],
  t: number,
  motion = 1,
  placed: readonly number[] = NONE,
  slip?: EdgeSlip,
): Pose | null {
  const pose = poseOf(records, t, motion, placed, slip);
  if (!pose) return null;
  // The newest climb held at or before t: a tick with no frame drawn on it leaves its begin or end further back than the
  // start of the tick drawn.
  let c = pose.climb,
    at = -Infinity;
  if (!c)
    for (const r of records)
      if (r.climb && r.tick <= t && r.tick > at) {
        at = r.tick;
        c = r.climb;
      }
  const since = !c ? t - Math.floor(t) : pose.climb ? t - c.begin + 1 : t - c.end + 1;
  pose.late = (since >= 0 ? since : t - Math.floor(t)) / TICK_RATE;
  for (const p of placed) if (p - 1 <= t && !(p <= (pose.placed ?? -Infinity))) pose.placed = p;
  return pose;
}

const NONE: readonly number[] = [];
/** The hips drawn `at` ticks after the record that had `a`, `b` those of the one `span` ticks later or null with none come: the
 *  rules' BodyState::drawn (rules body_state.rs), by which the server judges them. */
function hipsAt(a: Hips, b: Hips | null, span: number, at: number): Hips {
  const run = a.ticks + at,
    quarter = (a.step * Math.PI) / 2,
    ended = a.step !== 0 && run >= STEP_TICKS;
  if (!b)
    return ended ? { facing: wrapAngle(a.facing + quarter), step: 0, ticks: 0 } : { ...a, ticks: a.step ? run : 0 };
  if (at >= span) return { ...b };
  const gone = wrapAngle(b.facing - a.facing),
    turned = a.step !== 0 && a.ticks + span >= STEP_TICKS && gone * a.step > Math.PI / 4 ? quarter : 0;
  const facing = wrapAngle(a.facing + wrapAngle(gone - turned) * (at / span) + (ended ? turned : 0)),
    since = b.ticks - (span - at);
  if (a.step !== 0 && !ended) return { facing, step: a.step, ticks: run };
  return b.step !== 0 && since >= 0 ? { facing, step: b.step, ticks: since } : { facing, step: 0, ticks: 0 };
}
function poseOf(
  records: readonly OtherRecord[],
  t: number,
  motion: number,
  placed: readonly number[],
  slip?: EdgeSlip,
): Pose | null {
  if (!records.length) return null;
  let a: OtherRecord | null = null,
    b: OtherRecord | null = null;
  for (const r of records) {
    if (r.tick <= t) {
      if (!a || r.tick > a.tick) a = r;
    } else if (!b || r.tick < b.tick) b = r;
  }
  // Across a placing the earlier record's run on, as its place is held.
  const h = a?.hips
      ? hipsAt(a.hips, b?.hips && !placedBetween(a, b, placed) ? b.hips : null, b ? b.tick - a.tick : 0, t - a.tick)
      : b?.hips,
    hips = h && { hips: h };
  if (!a) {
    const o = b!;
    return {
      pos: [...o.pos],
      vel: [0, 0, 0],
      yaw: o.yaw,
      pitch: o.pitch,
      lean: o.lean,
      eye: o.eye,
      swim: o.swim,
      swimPitch: o.swimPitch,
      ...discrete(o, climbAt(o, o, null, t)),
      ...hips,
    };
  }
  // Past the newest: the motion from the record before it.
  let from = a,
    to = b,
    k: number;
  if (!to) {
    const prev = before(records, a);
    if (!prev)
      return {
        pos: [...a.pos],
        vel: [0, 0, 0],
        yaw: a.yaw,
        pitch: a.pitch,
        lean: a.lean,
        eye: a.eye,
        swim: a.swim,
        swimPitch: a.swimPitch,
        ...discrete(a, climbAt(a, a, null, a.tick)),
        ...hips,
      };
    from = prev;
    to = a;
    k = 1;
  } else k = (t - a.tick) / (to.tick - a.tick);
  // Dead to alive is a placing, and so is any pair of records a server's Back falls between (a new match sets the
  // living down afresh too): the body is at its new place from the later record's tick on, never carried there. A Back
  // names the first tick played from the new place: the record of the tick before it already shows it.
  const placing = placedBetween(from, to, placed);
  if (placing) k = b ? 0 : 1;
  const span = (to.tick - from.tick) / TICK_RATE,
    moving = placing ? 0 : motion * (b ? 1 : Math.max(0, 1 - (t - a.tick) / STOP_TICKS));
  const pos = [0, 1, 2].map((i) => from.pos[i] + (to.pos[i] - from.pos[i]) * k) as [number, number, number];
  // Past the newest record its climb's clip holds where its position does.
  const d = climbAt(a, a, b, b ? t : a.tick),
    m = Math.min(1, moving);
  // Past a newest record that is the first after a climb, the two records span the climb's own motion: the velocity it
  // left with instead.
  const own = d.vel ?? (!b && !a.climb && from.climb ? exitOf(from.climb) : null);
  const vel = (own ? own.map((v) => m * v) : [0, 1, 2].map((i) => (m * (to.pos[i] - from.pos[i])) / span)) as [
    number,
    number,
    number,
  ];
  const unslipped = slip && !own && !placing ? withoutSlip(from, to, slip) : null;
  if (unslipped) {
    vel[0] = m * unslipped[0];
    vel[2] = m * unslipped[1];
  }
  const shown = discrete(a, d);
  // A velocity from the records is the move into `to`, made with `to`'s input: its pushing is drawn with it, as the
  // owner's body pairs them (a stall keeps the newest's, `to` there).
  if (!own && !placing) shown.flags = (shown.flags & ~FLAGS.pushing) | (to.flags & FLAGS.pushing);
  return {
    pos,
    vel,
    yaw: wrapAngle(from.yaw + wrapAngle(to.yaw - from.yaw) * k),
    pitch: from.pitch + (to.pitch - from.pitch) * k,
    lean: from.lean + (to.lean - from.lean) * k,
    eye: from.eye + (to.eye - from.eye) * k,
    swim: from.swim + (to.swim - from.swim) * k,
    swimPitch: from.swimPitch + (to.swimPitch - from.swimPitch) * k,
    ...shown,
    ...hips,
  };
}

/** Whether the body is set down afresh between records `from` and `to`: dead to alive, or a Back in `placed` between them. */
export function placedBetween(from: OtherRecord, to: OtherRecord, placed: readonly number[]) {
  if ((from.flags & FLAGS.dead) !== 0 && (to.flags & FLAGS.dead) === 0) return true;
  for (const p of placed) if (p - 1 > from.tick && p - 1 <= to.tick) return true;
  return false;
}

/** The newest of `records` before `r`. */
const before = (records: readonly OtherRecord[], r: OtherRecord) => {
  let prev: OtherRecord | null = null;
  for (const o of records) if (o.tick < r.tick && (!prev || o.tick > prev.tick)) prev = o;
  return prev;
};

/** The rules' edge slip (m/s, x and z) on a grounded body in `stance` standing at `pos` after its move, `rest` its
 *  velocity zero: zero where it has footing or a solid stops it, null where nothing in reach could hold it up,
 *  undefined where footing on two sides is a tie that rounding may break either way. */
export type EdgeSlip = (
  pos: readonly number[],
  rest: boolean,
  stance?: number,
) => readonly [number, number] | null | undefined;
// Float32 snapshot positions land within LANDS (m) of where the rules put them; two velocities within SAME (m/s) are one.
// Past SEARCH_TICKS between records the search is not paid for. A body that left the ground on a span's last tick
// walking off has not yet fallen: its height moved less than LEFT (m).
const LANDS = 1e-3,
  SAME = 0.05,
  SEARCH_TICKS = 8,
  LEFT = 1e-3;
/** The body's own horizontal velocity (m/s) from `from` to `to` when the rules' edge slip moved it on the way, which
 *  adds to its position and not its velocity: the one velocity that, held across the span and slipping as the rules do
 *  on each tick the body is on the ground, lands on `to`. Null (the records' own velocity) where none slipped, where no
 *  velocity or more than one lands, where a slip's way is a tie, or where the ticks it was on the ground are not known. */
function withoutSlip(from: OtherRecord, to: OtherRecord, slip: EdgeSlip): [number, number] | null {
  const n = to.tick - from.tick,
    dt = 1 / TICK_RATE,
    ways: (readonly [number, number])[] = [];
  let tied = false;
  const up0 = (from.flags & FLAGS.grounded) !== 0,
    up1 = (to.flags & FLAGS.grounded) !== 0;
  // Off the ground with its height changed: it jumped or fell on some tick inside the span, and no slip came after that.
  if (n > SEARCH_TICKS || (!up0 && !up1) || (up0 && !up1 && Math.abs(to.pos[1] - from.pos[1]) > LEFT)) return null;
  const miss = (v: readonly [number, number]) => {
    let x = from.pos[0],
      z = from.pos[2];
    for (let i = 1; i <= n; i++) {
      x += v[0] * dt;
      z += v[1] * dt;
      // Landed: on the ground from the last tick only. Walked off: on it until the last tick.
      if (!(i < n ? up0 : up1)) continue;
      const r = i < n ? from : to,
        s = slip([x, from.pos[1] + ((to.pos[1] - from.pos[1]) * i) / n, z], v[0] === 0 && v[1] === 0, r.stance);
      if (s === undefined) tied = true;
      // On the ground with nothing in reach under it: not a move the rules made.
      if (!s) return Infinity;
      if (s[0] || s[1]) {
        x += s[0] * dt;
        z += s[1] * dt;
        if (!ways.some((w) => w[0] === s[0] && w[1] === s[1])) ways.push(s);
      }
    }
    return Math.hypot(to.pos[0] - x, to.pos[2] - z);
  };
  const plain: [number, number] = [(to.pos[0] - from.pos[0]) / (n * dt), (to.pos[2] - from.pos[2]) / (n * dt)];
  const landed: [number, number][] = [],
    tryV = (v: [number, number]) => {
      if (miss(v) < LANDS && !landed.some((l) => Math.hypot(l[0] - v[0], l[1] - v[1]) < SAME)) landed.push(v);
    };
  tryV([0, 0]);
  tryV(plain);
  // Each way a slip was met, taken out of the move once for each tick it could have pushed.
  for (const s of ways.slice())
    for (let j = 1; j <= n; j++) tryV([plain[0] - (j * s[0]) / n, plain[1] - (j * s[1]) / n]);
  return !tied && landed.length === 1 && landed[0] !== plain ? landed[0] : null;
}
const discrete = (r: OtherRecord, d: Pick<Pose, "stance" | "flags" | "climb">) => ({
  stance: d.stance,
  flags: d.flags,
  weapon: r.weapon,
  fit: r.fit ?? 0,
  shots: r.shots,
  climb: d.climb,
  ...(r.shot ? { shot: r.shot } : {}),
});

// The climb, stance and flags drawn at `t`. The owner's own body, drawn between two ticks, takes them from the later
// one, n; so here they are tick n's: a climb runs from its begin tick to the tick before its end tick, grounded only on
// its begin tick (a climb from the ground), and its end tick is drawn from the record after it (else as landed). Its
// time is the one of the moment drawn, never before it began. `base`: the record whose stance and flags are drawn
// otherwise; `a` and `b` the records at or before `t` and after it. `vel`: the velocity the rules give the owner where
// the records' positions, which span the climb's own motion, cannot: zero on the climb's ticks; its exit velocity
// (exitOf) on its end tick and after it while the record before is still one of the climb's. Null: from the records.
// Either winds down as the records' would (poseAt's `moving`).
const climbAt = (
  base: OtherRecord,
  a: OtherRecord | null,
  b: OtherRecord | null,
  t: number,
): Pick<Pose, "stance" | "flags" | "climb"> & { vel: [number, number, number] | null } => {
  const n = Math.floor(t) + 1,
    g = FLAGS.grounded;
  const from = b?.climb && b.climb.begin <= n ? b : a?.climb && a.climb.begin <= n && n < a.climb.end ? a : null;
  if (from) {
    const c = from.climb!,
      begun = c.t - (from.tick - c.begin) / TICK_RATE;
    const flags =
      n > c.begin ? from.flags & ~g : from.tick === n ? from.flags : (from.flags & ~g) | ((a ?? from).flags & g);
    return {
      stance: from.stance,
      flags,
      climb: { ...c, t: Math.max(begun, c.t + (t - from.tick) / TICK_RATE) },
      vel: [0, 0, 0],
    };
  }
  if (a?.climb && n >= a.climb.end) {
    const after = b && !(b.climb && b.climb.begin > n) ? b : null;
    const vel = n === a.climb.end || a.tick < a.climb.end ? exitOf(a.climb) : null;
    return after
      ? { stance: after.stance, flags: after.flags, climb: null, vel }
      : { stance: a.stance, flags: a.flags | g, climb: null, vel };
  }
  return { stance: base.stance, flags: base.flags, climb: null, vel: null };
};

/** The velocity the rules leave a climb's owner with on its end tick: a kind that goes over, VAULT_EXIT_SPEED along
 *  its facing (heading as yaw: facing -z at 0); one up onto, none. */
const exitOf = (c: Climb): [number, number, number] => {
  const s = TRAVERSAL_OVER[c.kind] ? VAULT_EXIT_SPEED : 0;
  return [-Math.sin(c.heading) * s, 0, -Math.cos(c.heading) * s];
};

/** How fast the eye height offset is taken out: a critically damped spring of this smooth time (s), the
 *  lean's form: about 90% gone in 100 ms; whatever is left at OFFSET_LIFE (under 0.1%) is dropped. */
const CORRECTION_SMOOTH = 0.05;
/** A correction's offset is gone this long (s) after the correction, whatever the speed: meanwhile the view and the
 *  shots the server takes from the true eye disagree, and the drawn eye can stand in a wall. */
export const OFFSET_LIFE = 0.25;
/** The fastest a correction's offset is taken out, m/s. */
const PULL_MOST = 6;
/** A correction farther than this (1.5 m) cannot be taken out in OFFSET_LIFE without a pull past PULL_MOST: it is
 *  shown at once (a resync after a stall, a respawn, a large misprediction). */
export const CORRECTION_SNAP = PULL_MOST * OFFSET_LIFE;

/** A correction carried as an offset that decays on a critically damped spring: per component (the eye height), so the
 *  aim the player set is never touched. Gone OFFSET_LIFE after the last correction. */
export class Smoother {
  readonly offset: number[];
  private readonly speed: number[];
  private age = 0;
  constructor(n = 3) {
    this.offset = new Array(n).fill(0);
    this.speed = new Array(n).fill(0);
  }
  /** What was shown moved from `before` to `after`: it stays shown where it was. */
  moved(before: ArrayLike<number>, after: ArrayLike<number>): void {
    const n = this.offset.length,
      d = this.offset.map((_, i) => before[i] - after[i]);
    this.age = 0;
    if (Math.hypot(...d.map((v, i) => v + this.offset[i])) > CORRECTION_SNAP) {
      this.offset.fill(0);
      this.speed.fill(0);
      return;
    }
    for (let i = 0; i < n; i++) this.offset[i] += d[i];
  }
  clear(): void {
    this.offset.fill(0);
    this.speed.fill(0);
  }
  update(dt: number): void {
    this.age += dt;
    if (this.age >= OFFSET_LIFE) {
      this.offset.fill(0);
      this.speed.fill(0);
      return;
    }
    const omega = 2 / CORRECTION_SMOOTH,
      k = omega * dt,
      decay = 1 / (1 + k + 0.48 * k * k + 0.235 * k * k * k);
    for (let i = 0; i < this.offset.length; i++) {
      const carry = (this.speed[i] + omega * this.offset[i]) * dt;
      this.speed[i] = (this.speed[i] - omega * carry) * decay;
      this.offset[i] = (this.offset[i] + carry) * decay;
      if (Math.abs(this.offset[i]) < 1e-5 && Math.abs(this.speed[i]) < 1e-4) this.offset[i] = this.speed[i] = 0;
    }
  }
}

/** A small position offset is taken out at no less than this share of the body's own speed plus TAKE_FLOOR m/s (a
 *  running body drawn a quarter slower or faster, a still one drifting half a metre a second), and fast enough to be
 *  gone in OFFSET_LIFE: a larger one at its size over OFFSET_LIFE, up to PULL_MOST. */
export const TAKE_SHARE = 0.25,
  TAKE_FLOOR = 0.5;

/** Rounding, m: a suspect frame's discontinuity at or under this (and the prediction's own change of velocity) is none. */
const MOTION_SLACK = 0.005;

/** The local player as the prediction places it at the drawn moment: position, velocity, eye height, and the
 *  rates the drawn path moves at between the two blocks drawn (position per second, eye height per second). */
interface Shown {
  pos: ArrayLike<number>;
  vel: ArrayLike<number>;
  slope?: ArrayLike<number>;
  eyeRate?: number;
  eye: number;
  ease?: number;
  easeRate?: number;
  swim?: number;
  swimPitch?: number;
  swimRate?: ArrayLike<number>;
}

const EASE = layout.names.split(",").indexOf("mv.step_ease"),
  SWIM = layout.names.split(",").indexOf("mv.swim_flat");
/** The prediction between the blocks `prev` and `now` at `phase`. */
export function shownAt(now: Float64Array, prev: Float64Array | null, phase: number): Shown {
  const p = prev ?? now,
    at = (i: number) => p[i] + (now[i] - p[i]) * phase,
    rate = (i: number) => (now[i] - p[i]) * TICK_RATE;
  return {
    pos: [at(0), at(1), at(2)],
    vel: [at(3), at(4), at(5)],
    slope: [rate(0), rate(1), rate(2)],
    eyeRate: rate(7),
    eye: at(7),
    ease: at(EASE),
    easeRate: rate(EASE),
    swim: at(SWIM),
    swimPitch: at(SWIM + 1),
    swimRate: [rate(SWIM), rate(SWIM + 1)],
  };
}

/** Whether a frame is suspect: the prediction changed other than by stepping since the last frame (NetClient.jumps), or
 *  the moment drawn (`drawn`, a fractional tick) has not yet passed the newest tick such a change altered (touchedTo), so
 *  a change reached frames later while drawing behind the newest tick is still seen. */
export class Suspect {
  private jumps = NaN;
  check(c: Pick<NetClient, "jumps" | "touchedTo">, drawn: number): boolean {
    const s = c.jumps !== this.jumps || drawn <= c.touchedTo;
    this.jumps = c.jumps;
    return s;
  }
}

/** The moment the local player is drawn at: tick - 2 plus the time owed, between the predicted blocks around it (`tick`
 *  the later one's). Behind tick - 2 only after ticks were stepped ahead of the time owed (a snapshot catch-up, a forward
 *  block load), which then run on at real time from where they were drawn. Across ticks no block was predicted for (moved
 *  over by a block load) the next block held is drawn carried back along its own velocity. */
export function drawnAt(
  c: Pick<NetClient, "tick" | "owedTicks" | "phase" | "predicted"> & Partial<Pick<NetClient, "wasRescued">>,
  own: Float64Array,
): { tick: number; now: Float64Array; prev: Float64Array | null; phase: number } {
  const d = drawnBetween(c, own);
  // A rescue puts the body somewhere else between two blocks: it is drawn at the later, never carried there.
  if (d.prev && c.wasRescued?.(d.tick)) d.prev = d.now;
  return d;
}
function drawnBetween(
  c: Pick<NetClient, "tick" | "owedTicks" | "phase" | "predicted">,
  own: Float64Array,
): { tick: number; now: Float64Array; prev: Float64Array | null; phase: number } {
  const top = c.tick - 1,
    owed = c.owedTicks,
    held = c.predicted(top - 1);
  if (!(owed < 0) && held) return { tick: top, now: own, prev: held, phase: c.phase };
  const at = top - 1 + Math.min(owed, 1),
    lo = Math.floor(at),
    a = c.predicted(lo),
    b = lo + 1 === top ? own : c.predicted(lo + 1);
  if (a && b) return { tick: lo + 1, now: b, prev: a, phase: at - lo };
  let hi = lo + 1;
  while (hi < top && !c.predicted(hi)) hi++;
  hi = Math.min(hi, top);
  const now = hi === top ? own : c.predicted(hi)!,
    prev = now.slice();
  for (let i = 0; i < 3; i++) prev[i] -= now[3 + i] / TICK_RATE;
  return { tick: hi, now, prev, phase: 1 - (hi - at) };
}

/** The local player as drawn. The cause says when to look, the result how much: only in a suspect frame (Suspect) is the
 *  drawn state compared with last frame's carried along the drawn path over the real time elapsed, and all of the
 *  difference past the path's own change of rate over that time (|rate now - rate then| x dt / 2) and MOTION_SLACK is
 *  kept as an offset taken out within OFFSET_LIFE, position, eye height and swim posture and pitch alike; a frame that is not suspect keeps
 *  nothing, whatever the motion. */
export class OwnView {
  readonly pos: [number, number, number] = [0, 0, 0];
  eye = 0;
  /** The step ease the camera adds to the eye, as drawn: the true eye and everything that reads it never take it. */
  ease = 0;
  /** The swim posture and the flat body's pitch, as the eye takes them (eyePoint). */
  swim = 0;
  swimPitch = 0;
  readonly offset: [number, number, number] = [0, 0, 0];
  /** Discontinuities absorbed so far (position, eye height, step ease or swim posture). */
  absorbed = 0;
  private rate = 0;
  // Taken out with the position's offset as one: a correction that moves the step a tick moves the feet and the ease
  // oppositely, and the camera sees their sum, which separate rates would carry up and down again.
  private easeOff = 0;
  private readonly look = new Smoother(1);
  private readonly swimLook = new Smoother(2);
  private last: {
    pos: number[];
    slope: number[];
    eye: number;
    eyeRate: number;
    ease: number;
    easeRate: number;
    swim: number[];
    swimRate: number[];
  } | null = null;
  /** Shows the prediction as it is from the next frame, the move to it not taken out over time: a server's rescue. */
  snap(): void {
    this.offset.fill(0);
    this.easeOff = 0;
    this.rate = 0;
    this.look.clear();
    this.swimLook.clear();
    this.last = null;
  }
  /** `dt`: the real time since the last frame, s (the clock the prediction runs on, never a capped frame time). */
  update(dt: number, s: Shown, suspect = false): void {
    const l = this.last,
      o = this.offset,
      slope = s.slope ?? s.vel,
      eyeRate = s.eyeRate ?? 0,
      ease = s.ease ?? 0,
      easeRate = s.easeRate ?? 0;
    const swim = [s.swim ?? 0, s.swimPitch ?? 0],
      swimRate = [s.swimRate?.[0] ?? 0, s.swimRate?.[1] ?? 0];
    if (l && suspect) {
      const d = [0, 1, 2].map((i) => s.pos[i] - (l.pos[i] + ((l.slope[i] + slope[i]) / 2) * dt));
      const k = ease - (l.ease + ((l.easeRate + easeRate) / 2) * dt),
        jumped = (v: number[], turn: number[]) => Math.hypot(...v) > (Math.hypot(...turn) * dt) / 2 + MOTION_SLACK;
      const turn = [0, 1, 2].map((i) => slope[i] - l.slope[i]);
      // The camera stands on the feet plus the ease, whose rates jump oppositely at a step: it is judged as it is seen.
      if (jumped(d, turn) || jumped([d[0], d[1] + k, d[2]], [turn[0], turn[1] + easeRate - l.easeRate, turn[2]])) {
        for (let i = 0; i < 3; i++) o[i] -= d[i];
        this.easeOff -= k;
        const n = Math.hypot(...o, this.easeOff);
        if (n > CORRECTION_SNAP) {
          o.fill(0);
          this.easeOff = 0;
          this.rate = 0;
        } else this.rate = n / OFFSET_LIFE;
        this.absorbed++;
      }
      const e = s.eye - (l.eye + ((l.eyeRate + eyeRate) / 2) * dt);
      if (Math.abs(e) > (Math.abs(eyeRate - l.eyeRate) * dt) / 2 + MOTION_SLACK) {
        this.look.moved([s.eye - e], [s.eye]);
        this.absorbed++;
      }
      const w = swim.map((v, i) => v - (l.swim[i] + ((l.swimRate[i] + swimRate[i]) / 2) * dt));
      if (w.some((v, i) => Math.abs(v) > (Math.abs(swimRate[i] - l.swimRate[i]) * dt) / 2 + MOTION_SLACK)) {
        this.swimLook.moved(
          swim.map((v, i) => v - w[i]),
          swim,
        );
        this.absorbed++;
      }
    }
    const n = Math.hypot(...o, this.easeOff),
      most = Math.max(TAKE_SHARE * Math.hypot(s.vel[0], s.vel[1], s.vel[2]) + TAKE_FLOOR, this.rate) * dt;
    if (n <= most) {
      o.fill(0);
      this.easeOff = 0;
      this.rate = 0;
    } else {
      for (let i = 0; i < 3; i++) o[i] *= (n - most) / n;
      this.easeOff *= (n - most) / n;
    }
    this.look.update(dt);
    this.swimLook.update(dt);
    for (let i = 0; i < 3; i++) this.pos[i] = s.pos[i] + o[i];
    this.eye = s.eye + this.look.offset[0];
    this.ease = ease + this.easeOff;
    this.swim = Math.min(1, Math.max(0, swim[0] + this.swimLook.offset[0]));
    this.swimPitch = swim[1] + this.swimLook.offset[1];
    this.last = {
      pos: [s.pos[0], s.pos[1], s.pos[2]],
      slope: [slope[0], slope[1], slope[2]],
      eye: s.eye,
      eyeRate,
      ease,
      easeRate,
      swim,
      swimRate,
    };
  }
  /** What the view adds to a predicted eye point: the camera and the local shots' tracer and flash both take it, so they
   *  start where the view is (the server's shot leaves the true eye). */
  get shift(): [number, number, number] {
    return [this.offset[0], this.offset[1] + this.look.offset[0], this.offset[2]];
  }
  /** A predicted eye point as drawn. */
  drawn(eye: ArrayLike<number>): [number, number, number] {
    const d = this.shift;
    return [eye[0] + d[0], eye[1] + d[1], eye[2] + d[2]];
  }
}
