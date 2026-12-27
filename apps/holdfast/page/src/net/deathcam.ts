// The death cam: killed by another player, the wait before coming back shows the last moments before the death
// from the killer's eye, everyone drawn from their kept history (others.ts HISTORY). Data only; the page draws it.
import layout from "../../rules/js/layout.json";
import { HISTORY, recordOf, reloadingIn, type OtherPlayer, type OtherRecord } from "./others.ts";
import {
  dotSlot,
  FIT_DOT,
  FLAGS,
  hipsU16,
  NO_WEAPON,
  pitchU16,
  SNAPSHOT_EVERY,
  SWIM_PITCH_MAX,
  TICK_RATE,
  yawU16,
  type Other,
} from "./protocol.ts";
import { LIFE_SHOTS } from "./rules.ts";
import { SEA, treadingSent } from "../sim/island.ts";
import { eyeHeight } from "../sim/numbers.ts";
import type { Swimming } from "../anim/bodyModes.ts";
import { placedBetween, poseAt, STOP_TICKS, wrapAngle, type EdgeSlip, type Pose } from "./view.ts";

const NAMES = layout.names.split(","),
  slot = (n: string) => NAMES.indexOf(n);
const X = slot("mv.x"),
  STANCE = slot("mv.stance"),
  EYE = slot("mv.eye"),
  GROUNDED = slot("mv.grounded"),
  SPRINTING = slot("mv.sprinting"),
  CLIMBING = slot("mv.traverse"),
  KIND = slot("mv.traverse.kind"),
  CLIMB_T = slot("mv.traverse.t"),
  DX = slot("mv.traverse.dx"),
  DZ = slot("mv.traverse.dz"),
  ADS = slot("ads"),
  HEALTH = slot("health"),
  DEAD = slot("dead"),
  YAW = slot("yaw"),
  PITCH = slot("pitch"),
  WEAPON = slot("gun.weapon"),
  DOT = slot("gun.dot"),
  RELOADING = slot("gun.reloading"),
  SWIM = slot("mv.swim_flat"),
  SWIM_PITCH = slot("mv.swim_pitch"),
  AMMO = slot("gun.ammo"),
  HIPS = slot("hips.facing");
/** A reload begun on an empty magazine. */
const emptied = (b: ArrayLike<number>) => b[RELOADING] > 0 && b[AMMO] === 0;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** Rounded half away from zero, as Rust's f64::round. */
const round = (v: number) => Math.sign(v) * Math.round(Math.abs(v));

/** Ticks of the player's own records kept: as long a past as each other player's history. */
export const OWN_HISTORY = HISTORY * SNAPSHOT_EVERY;

/** The local player's own past, one record a tick in the form the snapshots have of every other seat,
 *  for the death cam to draw: no snapshot carries the receiver's own seat. Fed its predicted blocks by tick. */
export class OwnHistory {
  readonly records: OtherRecord[] = [];
  private placedAt = -1;
  private climbT = -1;

  /** Tick `tick`'s block, taken when newer than the newest held; a dead one flagged dead, so the replay draws the body
   *  falling as the server had it. `pushing`: the tick's input moves. */
  take(tick: number, b: ArrayLike<number>, pushing: boolean) {
    const rs = this.records,
      last = rs[rs.length - 1];
    if (last && tick <= last.tick) return;
    if (this.placedAt >= 0 && tick >= this.placedAt - 1) {
      rs.length = 0;
      this.placedAt = -1;
    }
    const climbing = b[CLIMBING] === 1;
    // As the snapshots have it: none climbing, and no pitch with the posture rounded to treading.
    const swim = climbing ? 0 : clamp(round(b[SWIM] * 255), 0, 255),
      swimPitch = swim === 0 ? 0 : clamp(round((b[SWIM_PITCH] / SWIM_PITCH_MAX) * 127), -127, 127);
    const f = [
      [b[GROUNDED], FLAGS.grounded],
      [b[SPRINTING], FLAGS.sprinting],
      [b[ADS] > 0.5, FLAGS.ads],
      [b[RELOADING] > 0, FLAGS.reloading],
      [pushing, FLAGS.pushing],
      [b[DEAD] === 1, FLAGS.dead],
    ] as const;
    const o: Other = {
      seat: 0,
      pos: [Math.fround(b[X]), Math.fround(b[X + 1]), Math.fround(b[X + 2])],
      yaw: yawU16(b[YAW]),
      pitch: pitchU16(b[PITCH]),
      stance: b[STANCE],
      flags: f.reduce((a, [on, bit]) => (on ? a | bit : a), 0),
      weapon: b[WEAPON],
      fit: (b[DOT] % 2 === 1 ? FIT_DOT : 0) | ((b[DOT] - (b[DOT] % 2)) / 2),
      health: clamp(Math.round(b[HEALTH]), 0, 255),
      shots: 0,
      generation: 0,
      climb: climbing ? b[KIND] + 1 : 0,
      climbT: climbing ? clamp(Math.round(b[CLIMB_T] * 128), 0, 255) : 0,
      climbHeading: climbing ? yawU16(Math.atan2(-b[DX], -b[DZ])) : 0,
      climbFrom: 0,
      climbLeft: 1,
      empty: emptied(b),
      lean: 0,
      eye: clamp(Math.round(b[EYE] * 128), 0, 255),
      swim,
      swimPitch,
      hips: hipsU16({
        facing: Math.abs(b[HIPS]) > Math.PI ? b[YAW] : b[HIPS],
        step: Math.sign(b[HIPS + 1]),
        ticks: Math.max(0, Math.abs(b[HIPS + 1]) - 1),
      }),
    };
    const r = recordOf(o, tick);
    r.shots = b[LIFE_SHOTS];
    r.reload = reloadingIn(r, last);
    if (r.climb) {
      // Begun as the server counts it: none the tick before, another kind, or its time not grown.
      const prev = last?.tick === tick - 1 ? last.climb : null,
        same = prev && prev.kind === r.climb.kind && b[CLIMB_T] > this.climbT;
      r.climb.begin = same ? prev.begin : tick;
      // Its end is the first tick taken without it; until then, the tick after the newest with it.
      for (let i = rs.length - 1; same && i >= 0 && rs[i].climb?.begin === prev.begin; i--) rs[i].climb!.end = tick + 1;
    }
    this.climbT = climbing ? b[CLIMB_T] : -1;
    rs.push(r);
    if (rs.length > OWN_HISTORY) rs.shift();
  }

  /** A Back for the player at `tick`, the first tick played from the new place: the records before it are dropped once
   *  one of the new place comes, so no later replay carries the body from the old life to the new. */
  placed(tick: number) {
    this.placedAt = tick;
  }
}

/** Seconds of the killer's past before the death a death cam shows, all through the killer's eyes, and seconds it runs on
 *  past the death; BEAT_S, the least the player sees of their own death first. The
 *  whole of it fits the wait before the Back, which is counted from the death: a death cam begun late shortens its past,
 *  never its run-on. */
export const LEAD_S = 2,
  AFTER_S = 1,
  BEAT_S = 0.5;

/** The player's own view dropping to the ground at a death:
 *  over FALL_S, gathering speed as a fall does, to DEAD_EYE above the body's feet, rolled DEAD_ROLL (rad), looking level. */
export const FALL_S = 0.3,
  DEAD_EYE = 0.3,
  DEAD_ROLL = 0.15;
/** How far through the fall `s` seconds after it began: 0 standing, 1 on the ground. */
export const ownFall = (s: number) => Math.min(1, Math.max(0, s) / FALL_S) ** 2;
/** The own view's fall: when it began (ms), null while up; `died`, lying down; `lived`, the body drawn alive this session. */
export interface OwnFall {
  at: number | null;
  died: boolean;
  lived: boolean;
}
/** Steps `f` (and returns it): the view lies down only for a death seen in this session, a Kill heard for the player while
 *  down or the body drawn alive and later dead. A session begun dead (a join, a reload, a rejoin) stands: the server's
 *  fresh body is no corpse. `alive` null, no body (the link lost, joining again): a death stays down, the life is forgotten. */
export function fallFrom(
  f: OwnFall,
  fight: { readonly down: boolean; readonly killer: number | null | undefined },
  alive: boolean | null,
  now: number,
): OwnFall {
  f.died = (fight.down && fight.killer !== undefined) || (alive === null ? f.died : !alive && f.lived);
  f.lived = alive !== null && (f.lived || alive);
  f.at = f.died ? (f.at ?? now) : null;
  return f;
}
/** The own view `s` seconds into the fall (none for s < 0): from the live eye to DEAD_EYE over the body's feet as the
 *  rules step it (held at the water's top for a swimmer), levelled and rolled. */
export function fallenView(s: number, eyeY: number, pitch: number, roll: number, feetY: number, water = -Infinity) {
  const f = ownFall(s);
  return {
    y: eyeY + (Math.max(feetY, water) + DEAD_EYE - eyeY) * f,
    pitch: pitch * (1 - f),
    roll: roll - DEAD_ROLL * f,
  };
}

/** The own view this frame: the live `eye`, or, through a fall and out of the death cam, laid on the dead `body`'s own
 *  feet as the rules step it, held over the `water` at the body. */
export function ownViewNow(
  fall: OwnFall,
  now: number,
  killerView: boolean,
  eye: { y: number; pitch: number; roll: number },
  body: { readonly x: number; readonly y: number; readonly z: number },
  water: (x: number, z: number) => number,
) {
  return fall.at === null || killerView
    ? eye
    : fallenView((now - fall.at) / 1000, eye.y, eye.pitch, eye.roll, body.y, water(body.x, body.z));
}

export interface DeathCam {
  /** The Kill this is for (FightView.killedAt): a later Kill starts a new one. */
  killedAt: number;
  /** The killer's player as held when the replay began, its history read from; null: no death cam for this Kill. */
  src: OtherPlayer | null;
  /** The player's last living tick; the killer's first record at or after it (the snapshot that counts the fatal
   *  shot); and the first tick replayed. */
  death: number;
  tick: number;
  from: number;
  /** The tick the replay ends and holds on: AFTER_S past the death, or the killer's newest living record held if
   *  earlier (a killer traded in the run-on is not shown standing dead). It grows as the killer's records come in. */
  end: number;
  /** When the replay begins (ms, the reader's clock). */
  at: number;
  /** Each player's history and placings from the replay's start, newer records added as they come (deathCamStep):
   *  the live ones slide past the death while the wait lasts. A player missing here was first heard after it began. */
  held: ReadonlyMap<OtherPlayer, Pick<OtherPlayer, "history" | "placed">>;
  /** The player's own records to the replay's end: living to the death, then dead as the server had the body. */
  own: OtherRecord[];
}

/** What the replay draws `p` from. */
export const heldOf = (cam: DeathCam, p: OtherPlayer): Pick<OtherPlayer, "history" | "placed"> => cam.held.get(p) ?? p;

/** The death cam for this frame: kept while the same Kill stands, begun on a new one, ended when the player is no longer
 *  dead with a killer (`killer` is FightView.killer). `death`: the player's last living tick, null while not yet known;
 *  none is begun before the snapshot counting it is held of the killer. A killer with no record at or before the death
 *  has no death cam for that Kill, decided once. `own`: the player's own records (OwnHistory). `on` false (the setting
 *  off): none at all, and one running ends: no replay, no rewind, the world drawn live. `serverTick`: the server's tick
 *  now as best known, how late after the death this one begins; `back`: ticks from the death to the Back (the Kill's).
 *  Begun too late for the death and its whole run-on before the Back, there is none. `beatS`: the beat.
 *  `gone`: players who left (Others.leftRecently), held too when their records reach the replay's start. */
export function deathCamStep(
  cam: DeathCam | null,
  killer: number | null | undefined,
  killedAt: number,
  seats: ReadonlyMap<number, OtherPlayer>,
  death: number | null,
  now: number,
  own: readonly OtherRecord[] = [],
  on = true,
  serverTick = death ?? 0,
  back = Infinity,
  beatS = BEAT_S,
  gone: readonly OtherPlayer[] = [],
): DeathCam | null {
  if (!on || typeof killer !== "number") return null;
  if (cam && cam.killedAt === killedAt) {
    grow(cam, own);
    return cam;
  }
  if (death === null) return null;
  const src = seats.get(killer) ?? null,
    h = src?.history;
  const oldest = h?.length ? h[0].tick : Infinity;
  // Cut in beatS after the death, or now if that has passed; the replay fits what is left after the cut.
  const since = Math.max(0, serverTick - death),
    beat = Math.max(0, beatS * TICK_RATE - since),
    left = back - since - beat;
  if (!src || !(oldest <= death) || left < AFTER_S * TICK_RATE)
    return { killedAt, src: null, death, tick: death, end: death, from: death, at: now, held: new Map(), own: [] };
  const end = h!.find((r) => r.tick >= death)?.tick;
  if (end === undefined) return null;
  const held = new Map<OtherPlayer, Pick<OtherPlayer, "history" | "placed">>();
  seats.forEach((p) => held.set(p, { history: p.history.slice(), placed: p.placed?.slice() }));
  const from = Math.max(oldest, death - LEAD_S * TICK_RATE, death + AFTER_S * TICK_RATE - left);
  for (const p of gone)
    if (!held.has(p) && (p.history.at(-1)?.tick ?? -Infinity) >= from)
      held.set(p, { history: p.history.slice(), placed: p.placed?.slice() });
  const next: DeathCam = {
    killedAt,
    src,
    death,
    tick: end,
    end,
    from,
    at: now + (beat * 1000) / TICK_RATE,
    held,
    own: own.filter((r) => r.tick <= death),
  };
  grow(next, own);
  return next;
}

/** Stand-ins for the player's dead body where none of its dead records is held yet: replaced when one comes. */
const standIns = new WeakSet<OtherRecord>();

/** Adds each held player's records newer than its newest held, to the first at or past the replay's furthest end, and
 *  moves the end on with the killer's living records. `own`: the player's own records (OwnHistory). */
function grow(cam: DeathCam, own: readonly OtherRecord[] = []) {
  const src = cam.src;
  if (!src) return;
  const stop = cam.death + AFTER_S * TICK_RATE;
  const take = (into: OtherRecord[], from: readonly OtherRecord[], ok = (_: OtherRecord) => true) => {
    let newest = into.at(-1)?.tick ?? -Infinity;
    for (const r of from)
      if (r.tick > newest && newest < stop && ok(r)) {
        into.push(r);
        newest = r.tick;
      }
  };
  const fallen = (r: OtherRecord) => r.tick <= cam.death || !!(r.flags & FLAGS.dead);
  // Every held player, those who left too: a leaver's last records, its LEFT one among them, still come in.
  cam.held.forEach((h, p) => {
    take(h.history, p.history);
    if (p.placed && (p.placed.length !== h.placed?.length || p.placed.at(-1) !== h.placed.at(-1)))
      h.placed = p.placed.slice();
  });
  const mine = cam.own,
    last = mine.at(-1);
  if (last && standIns.has(last) && own.some((r) => r.tick > cam.death && r.flags & FLAGS.dead)) mine.pop();
  take(mine, own, fallen);
  // None of the body's dead records yet: it lies down where it was, on the ground clip, not the one for a death in the air.
  const end = mine.at(-1);
  if (end && !(end.flags & FLAGS.dead)) {
    const dead: OtherRecord = {
      ...end,
      tick: cam.death + 1,
      flags: (end.flags | FLAGS.dead | FLAGS.grounded) & ~(FLAGS.sprinting | FLAGS.pushing),
      climb: null,
    };
    standIns.add(dead);
    mine.push(dead);
  }
  const { history: h, placed = [] } = heldOf(cam, src);
  const dead = h.findIndex((r) => r.tick > cam.tick && !!(r.flags & FLAGS.dead)),
    died = dead >= 0;
  // The aim's curve up to a record reads what its slopes and its span's first's do (replayAim): while more may come, the
  // end waits for each of them, so a record arriving never moves what has been shown.
  const closed = died || (h.at(-1)?.tick ?? -Infinity) >= stop,
    shown = (k: number) => closed || (!around(h, k, placed).short && (k === 0 || !around(h, k - 1, placed).short));
  let k = (died ? dead : h.length) - 1;
  while (k > 0 && !shown(k)) k--;
  let reach = h[Math.max(0, k)]?.tick ?? cam.tick;
  // A killer who left runs on no further, but the world does: the eye stays where it last was.
  if (src.left && !died) reach = stop;
  cam.end = Math.min(stop, reach);
}

/** The Kill's fatal round in the killer's count of shots (others.ts `shots`, which began at 0 when first seen), from its
 *  u16 total `shot`: NaN for no bullet, or a killer whose records begin after `fired` (rejoined in another seat, the count
 *  not that round's). `marked`: the round is replayed, so the shot that reaches the count is marked as the kill; a round
 *  fired before the replay's start marks none. */
export function fatalShot(
  cam: DeathCam & { src: OtherPlayer },
  fired: number,
  shot: number,
  weapon: number,
): { count: number; marked: boolean } {
  const first = heldOf(cam, cam.src).history[0];
  if (!first || first.tick > fired || weapon === NO_WEAPON) return { count: NaN, marked: false };
  return { count: cam.src.shots - ((((cam.src.total - shot) & 0xffff) ^ 0x8000) - 0x8000), marked: cam.from <= fired };
}

/** The killer's rounds in the magazine at a replayed pose: the Kill's count after the fatal round (`ammo`, at shot count
 *  `count`) moved by the shots between, within the magazine `mag`; NaN with another gun drawn or no count. */
export const ammoAt = (
  ammo: number,
  count: number,
  weapon: number,
  pose: Pick<Pose, "weapon" | "shots">,
  mag: number,
) => (pose.weapon !== weapon || !Number.isFinite(count) ? NaN : clamp(ammo + count - pose.shots, 0, mag));

/** Whether the Kill's count carries from tick `a` to `b` (either order): no record between shows a reload or another gun. */
export const sameMag = (history: readonly OtherRecord[], a: number, b: number, weapon: number) => {
  const lo = Math.min(a, b),
    hi = Math.max(a, b);
  return !history.some((r) => r.tick >= lo && r.tick <= hi && (r.flags & FLAGS.reloading || r.weapon !== weapon));
};

/** Whether the killer's view is shown at `now`: a death cam with a killer, begun. */
export const inReplay = (cam: DeathCam | null, now: number): cam is DeathCam & { src: OtherPlayer } =>
  !!cam?.src && now >= cam.at;

type V3 = readonly [number, number, number] | readonly number[];
/** A body as chains of joints (world points), each a tube of radius `r` in hit zone `zone` (its place in ZONES), and its chest. */
export interface BodyShape {
  chains: { joints: V3[]; r: number; zone?: number }[];
  chest: V3;
}
/** Further than this from every part of the body, metres, a line is taken to have missed it. */
const MISS = 0.5;

/** Where the replay marks the fatal shot on the victim's drawn body: the server says the shot killed, not where it
 *  struck. The body's point nearest the shot's line from `eye` along unit `dir`, on its surface; the chest's near side
 *  when the line passes nowhere near it. */
export function fatalMark(eye: V3, dir: V3, body: BodyShape, moved?: V3, miss = MISS): [number, number, number] {
  // The body moved by `moved` (to where it is when the round gets there): the same as the line moved back by it.
  if (moved) {
    const m = fatalMark([eye[0] - moved[0], eye[1] - moved[1], eye[2] - moved[2]], dir, body, undefined, miss);
    return [m[0] + moved[0], m[1] + moved[1], m[2] + moved[2]];
  }
  let best = Infinity,
    q = [0, 0, 0],
    p = [0, 0, 0],
    r = 0;
  for (const c of body.chains) {
    for (let i = 1; i < c.joints.length; i++) {
      const a = c.joints[i - 1],
        b = c.joints[i],
        s = near(eye, dir, a, b);
      if (s.d - c.r < best - r) {
        best = s.d;
        q = s.q;
        p = s.p;
        r = c.r;
      }
    }
  }
  if (best - r > miss) {
    const ch = body.chest,
      to = [eye[0] - ch[0], eye[1] - ch[1], eye[2] - ch[2]],
      l = Math.hypot(...to) || 1,
      R = body.chains[0]?.r ?? 0;
    return [ch[0] + (to[0] / l) * R, ch[1] + (to[1] / l) * R, ch[2] + (to[2] / l) * R];
  }
  // Outside the tube: its surface toward the line. Through it: where the line enters.
  if (best >= r)
    return [q[0] + ((p[0] - q[0]) / best) * r, q[1] + ((p[1] - q[1]) / best) * r, q[2] + ((p[2] - q[2]) / best) * r];
  const back = Math.sqrt(r * r - best * best);
  return [p[0] - dir[0] * back, p[1] - dir[1] * back, p[2] - dir[2] * back];
}

/** Where a hit the server reported on zone `zone` bleeds: on that zone's shapes, nearest the shot's line, however
 *  far the body has moved on since; on its chest while it has no shapes. */
export const hitMark = (eye: V3, dir: V3, body: BodyShape, zone: number) =>
  fatalMark(eye, dir, { ...body, chains: body.chains.filter((c) => c.zone === zone) }, undefined, Number.MAX_VALUE);

/** The nearest points of the ray from `o` along unit `u` (t >= 0) and the segment a–b, and their distance. */
function near(o: V3, u: V3, a: V3, b: V3) {
  const v = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
    w = [o[0] - a[0], o[1] - a[1], o[2] - a[2]];
  const dot = (x: readonly number[], y: readonly number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const vv = dot(v, v) || 1e-9,
    uv = dot(u, v),
    uw = dot(u, w),
    vw = dot(v, w),
    den = vv - uv * uv;
  // The segment's parameter nearest the whole line, then the ray's nearest that point, then the segment's nearest that.
  let s = clamp(den > 1e-9 ? (vw - uv * uw) / den : 0, 0, 1);
  const t = Math.max(0, s * uv - uw);
  s = clamp((t * uv + vw) / vv, 0, 1);
  const p = [o[0] + u[0] * t, o[1] + u[1] * t, o[2] + u[2] * t],
    q = [a[0] + v[0] * s, a[1] + v[1] * s, a[2] + v[2] * s];
  return { p, q, d: Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) };
}

/** The tick the replay shows at `now` ms: from `from` at real speed, held at its end. */
export const replayTick = (cam: Pick<DeathCam, "end" | "from" | "at">, now: number) =>
  Math.min(cam.end, cam.from + (Math.max(0, now - cam.at) * TICK_RATE) / 1000);

/** The tick the player's own body is drawn at: the replay's, held at the death until the world reaches the record
 *  counting the fatal shot, so it never falls before that shot is shown, then run on to the first tick dead when the
 *  replay holds there (a killer traded on it), so the body falls rather than standing through the wait. */
export const victimTick = (cam: Pick<DeathCam, "end" | "from" | "at" | "death" | "tick">, now: number) => {
  const shown = replayTick(cam, now);
  return shown < cam.tick
    ? Math.min(shown, cam.death)
    : Math.max(shown, Math.min(cam.death + 1, cam.from + (Math.max(0, now - cam.at) * TICK_RATE) / 1000));
};

/** The share of each body's velocity shown at `now` ms: 1 through the replay, then easing to 0 over STOP_TICKS once
 *  held, as the live draw does when updates stop, so nobody runs on the spot through the wait. */
export const replayMotion = (cam: Pick<DeathCam, "end" | "from" | "at">, now: number) =>
  clamp(1 - (cam.from + (Math.max(0, now - cam.at) * TICK_RATE) / 1000 - cam.end) / STOP_TICKS, 0, 1);

/** A player as drawn in the replay at `t`, from its history, `motion` its share of velocity (replayMotion). `hidden` (the
 *  killer, whose head the camera is in), or before its first record there (not seen yet): flagged dead, which a body
 *  draws as taken away. Null with no history. */
export function replayPose(
  history: readonly OtherRecord[],
  t: number,
  placed?: readonly number[],
  hidden = false,
  motion = 1,
  slip?: EdgeSlip,
): Pose | null {
  const pose = poseAt(history, t, motion, placed, slip);
  if (pose && (hidden || t < history[0].tick)) pose.flags |= FLAGS.dead;
  return pose;
}

/** One thing a view is made of, read from a record; `turns`, an angle, taken the short way. */
interface Track {
  of(r: OtherRecord): number;
  turns?: true;
}
const AIM: readonly Track[] = [{ of: (r) => r.yaw, turns: true }, { of: (r) => r.pitch }];
const gone = (k: Track, from: OtherRecord, to: OtherRecord) =>
  k.turns ? wrapAngle(k.of(to) - k.of(from)) : k.of(to) - k.of(from);

/** The killer's aim at `t` for the death cam's camera alone: on curveAt's curve. */
export function replayAim(
  history: readonly OtherRecord[],
  t: number,
  placed: readonly number[] = [],
): { yaw: number; pitch: number } | null {
  const c = curveAt(history, t, placed, AIM);
  return c && { yaw: wrapAngle(c[0]), pitch: c[1] };
}

/** Each track's value at `t`: a cubic Hermite through the two records about `t`, where poseAt's straight lines change speed
 *  at each record and a sight magnifies that into a jolt. Each record's slope is its own (slopes), the same from both spans
 *  beside it, so the speed is continuous. A span across a placing holds its first and one with a dead end is straight, as
 *  poseAt draws them; past the newest record it holds. */
function curveAt(
  history: readonly OtherRecord[],
  t: number,
  placed: readonly number[],
  tracks: readonly Track[],
): number[] | null {
  const n = history.length;
  if (!n) return null;
  let i = 0;
  while (i + 1 < n && history[i + 1].tick <= t) i++;
  const a = history[i],
    b = history[i + 1];
  if (!b || t < a.tick || placedBetween(a, b, placed)) return tracks.map((k) => k.of(a));
  const h = b.tick - a.tick,
    s = (t - a.tick) / h,
    s2 = s * s,
    s3 = s2 * s,
    d = tracks.map((k) => gone(k, a, b));
  if ((a.flags | b.flags) & FLAGS.dead) return tracks.map((k, q) => k.of(a) + d[q] * s);
  const m0 = slopes(history, i, placed, tracks),
    m1 = slopes(history, i + 1, placed, tracks);
  return tracks.map(
    (k, q) => k.of(a) + (s3 - 2 * s2 + s) * h * m0[q] + (3 * s2 - 2 * s3) * d[q] + (s3 - s2) * h * m1[q],
  );
}

/** The records slopes reads for record j, lo to hi; `short`, it would read further were more held. */
function around(history: readonly OtherRecord[], j: number, placed: readonly number[]) {
  const joined = (x: OtherRecord, y: OtherRecord) =>
    !placedBetween(x, y, placed) && !((x.flags | y.flags) & FLAGS.dead);
  let lo = j,
    hi = j;
  while (lo > Math.max(0, j - 3) && joined(history[lo - 1], history[lo])) lo--;
  // Further ahead only near the run's start, to five in all: a run's first records are long known when replayed.
  const more = () => hi === j || hi - lo < 4;
  while (more() && hi + 1 < history.length && joined(history[hi], history[hi + 1])) hi++;
  return { lo, hi, short: more() && hi + 1 === history.length };
}

/** Each track's slope (per tick) at record j, from it and the records joined to it, up to three before and one
 *  after (five in all near the run's start): a placing or a death between bends nothing. Read from j's own neighbours
 *  alone, so both spans beside j agree, and past the start from one record ahead, so the replay needs no more than the
 *  next record past the span it draws. */
function slopes(
  history: readonly OtherRecord[],
  j: number,
  placed: readonly number[],
  tracks: readonly Track[],
): number[] {
  const { lo, hi } = around(history, j, placed);
  const rs = history.slice(lo, hi + 1),
    x = rs.map((r) => r.tick);
  return tracks.map((k) => {
    const v = [0];
    for (let q = 1; q < rs.length; q++) v.push(v[q - 1] + gone(k, rs[q - 1], rs[q]));
    return held(x, v, j - lo);
  });
}

/** The slope at x[k] of the polynomial through the five points (x, v) nearest k in place, or all there are, held as
 *  Fritsch and Carlson keep a cubic monotone: none where the spans either side turn, else the spans' way and at most three
 *  times the smaller's slope. Bounded by the spans beside it, however uneven the ticks. */
function held(x: readonly number[], v: readonly number[], k: number) {
  const lo = Math.max(0, Math.min(k - 2, x.length - 5)),
    hi = Math.min(x.length - 1, lo + 4);
  let m = 0;
  for (let j = lo; j <= hi; j++) {
    if (j === k) continue;
    let w = 1 / (x[j] - x[k]);
    for (let q = lo; q <= hi; q++) if (q !== j && q !== k) w *= (x[k] - x[q]) / (x[j] - x[q]);
    m += w * v[j] + v[k] / (x[k] - x[j]);
  }
  const spans = [k - 1, k].filter((j) => j >= 0 && j + 1 < x.length).map((j) => (v[j + 1] - v[j]) / (x[j + 1] - x[j]));
  const way = Math.sign(spans[0]);
  // A run of one record has no span: it holds.
  if (!spans.length || spans.some((d) => Math.sign(d) !== way || !d)) return 0;
  return way * Math.min(Math.max(way * m, 0), 3 * Math.min(...spans.map(Math.abs)));
}

/** The rules' ease into and out of the sights (the wasm's hf_ease_aim): `ads` eased `dt` seconds by this gun. */
export type AimEase = (
  ads: number,
  aiming: number,
  dt: number,
  weapon: number,
  suppressor: number,
  dot: number,
) => number;
/** How long a sprint takes to lower the gun and a stop to raise it, seconds: the rules' raise time is the gun class's
 *  (weapons.rs raise_time), which the client does not hold; this is the rifle's. */
const LOWER_S = 0.25;
const STANCE_NAMES = ["stand", "crouch"] as const;

/** Whether a drawn body swims, and with its eye under the sea or above it: none for one standing or climbing. */
export function poseSwim(pose: Pose): Swimming | undefined {
  if (!treadingSent(pose.pos[1], !!(pose.flags & FLAGS.grounded), !!pose.climb)) return undefined;
  return eyeHeight(pose.pos[1], pose.eye, pose.lean, pose.swim, pose.swimPitch) < SEA ? "Under" : "Surface";
}

/** What the first-person gun is driven by for one frame of the replay (viewmodel.ts ViewmodelInput, and the gun). */
interface KillerGunInput {
  weapon: number;
  fit: number;
  ads: number;
  lowered: number;
  reload: number;
  shots: number;
  speed: number;
  grounded: boolean;
  /** The reload under way began on an empty magazine. */
  empty: boolean;
  stance: (typeof STANCE_NAMES)[number];
  turnX: number;
  turnY: number;
  /** Swimming, the gun put away for both hands' stroke, with the body's rise and whether it is on the bed. */
  swim?: Swimming;
  swimVertical?: number;
  swimFloor?: boolean;
}

/** The killer's first-person gun through a replay, from the poses drawn of it: the records hold whether it aimed,
 *  sprinted and reloaded and its count of shots, not how far each had gone, so aim and lowering ease as the rules do and
 *  a reload is timed from when it was first drawn, at `reloadTime` (the weapon's as fitted, the empty one when the record says so). */
export class KillerGun {
  private last: Pose | null = null;
  private ads = 0;
  private lowered = 0;
  private reloaded = -1;

  step(
    pose: Pose,
    dt: number,
    reloadTime: (weapon: number, fit: number, empty: boolean) => number,
    easeAim: AimEase,
  ): KillerGunInput & { fresh: boolean } {
    const last = this.last,
      f = pose.flags,
      empty = !!(f & FLAGS.empty);
    // The first frame takes the state as it stands: the replay begins in the middle of what the killer was doing.
    if (!last) {
      this.ads = f & FLAGS.ads ? 1 : 0;
      this.lowered = f & FLAGS.sprinting ? 1 : 0;
    } else {
      this.ads = easeAim(this.ads, f & FLAGS.ads ? 1 : 0, dt, pose.weapon, 0, dotSlot(pose.fit ?? 0));
      this.lowered = clamp(this.lowered + (f & FLAGS.sprinting ? dt : -dt) / LOWER_S, 0, 1);
    }
    this.reloaded = f & FLAGS.reloading ? Math.max(0, this.reloaded) + (last ? dt : 0) : -1;
    const shots = last ? Math.max(0, pose.shots - last.shots) : 0;
    // A non-finite aim turns nothing and is not kept: one would sway the gun for good.
    if (!(Number.isFinite(pose.yaw) && Number.isFinite(pose.pitch)))
      pose = { ...pose, yaw: last?.yaw ?? 0, pitch: last?.pitch ?? 0 };
    const turnX = last ? Math.atan2(Math.sin(pose.yaw - last.yaw), Math.cos(pose.yaw - last.yaw)) : 0,
      turnY = last ? pose.pitch - last.pitch : 0;
    this.last = pose;
    const swim = poseSwim(pose),
      grounded = !!(f & FLAGS.grounded);
    return {
      fresh: !last,
      swim,
      swimVertical: swim && pose.vel[1],
      swimFloor: swim && grounded,
      weapon: pose.weapon,
      fit: pose.fit ?? 0,
      ads: this.ads,
      lowered: this.lowered,
      reload: this.reloaded < 0 ? -1 : Math.min(1, this.reloaded / reloadTime(pose.weapon, pose.fit ?? 0, empty)),
      shots,
      empty,
      speed: Math.hypot(pose.vel[0], pose.vel[2]),
      grounded,
      stance: STANCE_NAMES[pose.stance] ?? "stand",
      turnX,
      turnY,
    };
  }
}
