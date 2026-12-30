import { ARENAS, titleOf } from "../../../src/arenas.ts";
import { ArmContinuity } from "../anim/armContinuity.ts";
import { TICK_RATE, yawOf } from "../net/protocol.ts";
import { skyClock } from "../render/noise.ts";
import { DEFAULT_BINDS } from "../core/settings.ts";
import { browserStore, keep, kept } from "../core/storage.ts";
import type { Impact } from "../anim/bodyModes.ts";
// Online play: the local player predicted by the NetClient on a wasm instance of its own, other
// players drawn from its records at a fixed delay on bodies posed by the same Locomotion as the player's own.
import * as THREE from "three/webgpu";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { Locomotion, type LocomotionInput } from "../anim/locomotion.ts";
import { hideBones, onBone } from "../anim/boneless.ts";
import type { SimExports } from "../../rules/js/sim-wasm.ts";
import type { Box, Stance, World } from "../sim/types.ts";
import { IDLE, STANCES } from "../sim/input.ts";
import { NetClient, type Ask, type Link, type MatchEvent, type Seen } from "../net/client.ts";
import { workerEvery } from "../net/beat.ts";
import { net } from "../link/chip.ts";
import { contractLink } from "../link/open.ts";
import { edged } from "../link/solid.ts";
import { CLOSE, FLAGS } from "../net/protocol.ts";
import type { OtherPlayer } from "../net/others.ts";
import { TRAVERSAL_CLIPS, eyePoint } from "../sim/numbers.ts";
import { BLENDED_LAND, Feet, onBareLand, type Fall } from "../audio/steps.ts";
import { paved } from "../sim/dock.ts";
import { SEA } from "../sim/island.ts";
import { terrainSlope } from "../sim/terrain.ts";
import {
  DELAY_TICKS,
  drawnAt,
  OwnView,
  Playout,
  poseAt,
  reloadThen,
  shownAt,
  Suspect,
  type EdgeSlip,
  type Pose,
} from "../net/view.ts";
import { playerViews } from "../../rules/js/host.ts";
import { FightView, STALE_MS } from "../net/fight.ts";
import { reloadLength, WEAPONS, type WeaponDef } from "../sim/weapons.ts";
import { judgedBody, type JudgeSim } from "./hitShapes.ts";
import {
  ammoAt,
  BEAT_S,
  deathCamStep,
  sameMag,
  fatalShot,
  heldOf,
  fatalMark,
  inReplay,
  OWN_HISTORY,
  poseSwim,
  OwnHistory,
  replayAim,
  replayMotion,
  replayPose,
  replayTick,
  victimTick,
  type BodyShape,
  type DeathCam,
} from "../net/deathcam.ts";
import { OWN } from "./range.ts";
import { fittedDef, loadChecked } from "./playerSim.ts";
import { headTop, type Mate } from "./mateMarks.ts";
import {
  AWAY_LEFT,
  AWAY_MS,
  CANT_REACH,
  COUNTED_MS,
  KeptOut,
  LINK_LOST,
  retryWait,
  STEADY_MS,
  UNTAKEN_MS,
  whyClosed,
  type Why,
} from "./rejoin.ts";
import { fittedSupport, othersDrawn } from "./fittedSupport.ts";
import { reloadMove, type Armoury, type Fit, type Sockets } from "./armoury.ts";
import { lighten } from "./armouryLighter.ts";
import layout from "../../rules/js/layout.json";

type Clips = Map<string, THREE.AnimationClip>;
/** No server message for this long (snapshots come 32 a second) shows the link as lost until data returns. */
export const SILENT_MS = 3000;
/** The same before the clock starts, when no Pings go. */
const SETTLING_SILENT_MS = 7000;
/** For this long after the link is back, the rejoin key is still taken as a press to join again. */
const BACK_MS = 1000;
/** Whenever frames are not coming (before the first, while hidden, between frames this far apart), advance() runs on a
 *  timer this often, a worker's (net/beat.ts): a hidden page's own timers are slowed by the browser. */
export const ADVANCE_EVERY_MS = 50;
/** The clock starts (the first Pings go) only once frames have come for SETTLE_MS, or the link's own settleMs, with none apart by more than STALL_MS:
 *  a page's first seconds stall for 300 to 800 ms at a time (shaders built on first draw), and inputs made after such a
 *  stall reach the server late. A page that never settles starts SETTLE_CAP_MS after connecting. */
export const SETTLE_MS = 1000,
  STALL_MS = 50,
  SETTLE_CAP_MS = 5000;
/** Newly predicted ticks whose sounds and effects a frame plays: older ones (a hitch or a hidden page caught up) change
 *  only the state the view keeps (a weapon swap, a reload start), their sounds and effects dropped, oldest first. */
export const TICKS_KEPT = 16;
/** Another player's shots played in one frame at most; the rest are dropped silently rather than stacked. */
const SHOTS_PER_FRAME = 2;
/** Ticks of asked stances kept (2 s): past the drawn moment's lag behind the newest tick. */
const ASKED = 128;

/** One tick first predicted: its number, its block, the block before it and the rules' out buffer of its step. */
/** `pushing`: its input held a movement key. */
export interface NewTick {
  tick: number;
  block: Float64Array;
  prev: Float64Array;
  out: Float64Array;
  pushing: boolean;
}

/** Another player as drawn. */
export interface OtherBody {
  impact?(hit: Impact, fatal: boolean): void;
  /** Poses it; gives it the gun of `pose.weapon` when that changes. */
  /** `replay`: drawn from the death cam's history, not the live records. */
  pose(dt: number, pose: Pose, replay?: boolean): void;
  /** Takes it out of the scene until it is next posed, its gun kept that of `pose` for the shots fired meanwhile; dead
   *  when next drawn live, it lies down at once, as a body drawn in a replay does. */
  hide?(pose: Pose, dt?: number): void;
  /** One of its shots, from its muzzle along its aim. */
  /** `view`: the body is the one the camera is in (the death cam's killer): fired from its eye, with no flash or case;
   *  `kill`, the shot that killed `victim`, the player's own body as drawn this frame. */
  /** `view.arrive`: for the kill, seconds its round flies to the victim; `moved`, how far the victim's body goes meanwhile. */
  /** `marks`: as Range.fire's, false for a replayed shot. */
  /** `pose.round`: the round's number, which sizes its kick; the pose's count when left out. */
  shot(
    pose: Pose & { round?: number },
    view?: { victim: OtherBody | null; kill: boolean; arrive?: number; moved?: readonly number[] },
    marks?: boolean,
  ): void;
  /** Its parts as the match server judges them, at the pose drawn. */
  shape?(): BodyShape;
  /** How far a round from `p` along unit `u` runs before it strikes them, Infinity past `max`. */
  meets?(p: readonly number[], u: readonly number[], max: number): number;
  /** The top of its head as drawn this frame (`headTop`), written into `out`; false where the head cannot be read. */
  headTop?(out: number[]): boolean;
  remove(): void;
}

/** What online play needs from the page: playMode fills it, the tests fake it. */
interface Host {
  /** The prediction's instance, its world loaded. */
  sim: SimExports;
  link: Link;
  /** Where the match last played in is kept; the tab's session storage when left out. */
  store?: Storage | null;
  sample(tick: number, takes: boolean): Ask;
  now(): number;
  hidden(): boolean;
  /** Runs `fn` every `ms` until the returned stop is called. */
  every(ms: number, fn: () => void): () => void;
  /** A tick first predicted, oldest first, each once and never again in a replay. `effects`: its shots and sounds are
   *  played; false, only the state it changes is taken. */
  tick(t: NewTick, effects: boolean): void;
  /** A body for another player, first seen in this seat with this join generation. */
  body(seat: number, generation: number): OtherBody;
  /** The rules' edge slip, taken out of the legs' speed. */
  edgeSlip?: EdgeSlip;
  /** The weapon the Welcome's state holds: what the inputs ask for until a gun key asks for another carried one; and the
   *  yaw (radians) it faces, its start's heading, which the view turns to. */
  start(weapon: number, yaw: number): void;

  hurt?(impact: Impact): void;
  /** A Hit of the player's own shot, once, with the newest snapshot tick heard as it was read, death cam or not.
   *  `shape`: the victim's body where it is drawn, for the blood; null for old news, in a replay or with none drawn. */
  hit?(e: Extract<MatchEvent, { kind: "hit" }>, heard: number, shape: BodyShape | null): void;
  /** The player's own predicted life is over: called where each input is made, before it, hidden page or not; and once
   *  more at the next placing, with the heading (radians) the new life faces, once the prediction is alive there.
   *  `facing` is null while dead. */
  died?(facing: number | null): void;
  /** The server's rescue moved its own body, in the same life: what the body was doing is nothing to do with where it
   *  is now. `facing`: the heading (radians) a rescue to a start turns it to, else null. */
  moved?(facing: number | null): void;
  /** The others are drawn on another clock from now (the death cam's replay begins or ends): drop what the old one drew.
   *  `at`: the second it is at; none where play stops. */
  cut?(at?: number): void;
  /** The second the others are drawn at, before they are; `held` while a replay waits on its last moment; the match drawn;
   *  the player's seat, and the second their own body is drawn at. */
  drawn?(at: number, held: boolean, match: number | undefined, own: { seat: number; at: number }): void;
}

interface Frame {
  now: Float64Array;
  prev: Float64Array | null;
  phase: number;
  /** The tick the player is drawn at, fractional: between `prev` and `now`. */
  tick: number;
}

interface Online {
  client: NetClient;
  /** The local player as drawn: updated by each frame before its ticks are played. */
  view: OwnView;
  /** Advances the netcode one frame, then plays the ticks first predicted since the last (Host.tick, after the view is
   *  updated, so their tracers take this frame's shift). Null before play. */
  frame(dt: number): Frame | null;
  /** What the frame on screen was drawn at. */
  seen(): Seen;
  /** How far the ray p + u·s (u a unit vector) runs before it enters a body as drawn, up to max: another player's, or in a
   *  death cam the player's own replayed one, never seat `skip`'s; a negative `skip` is the player's own shot, which in a
   *  replay is the killer's, seen from their eye. */
  bodyCast(p: readonly number[], u: readonly number[], max: number, skip: number): number;
  /** What the match server said about the fight, read and aged by each frame. */
  fight: FightView;
  /** While the death cam runs (deathcam.ts), the killer as drawn this frame, the camera to be put at its eye; else null. */
  killerView(): Pose | null;
  /** Before a death cam's cut: the gun its first moment shows, for its parts to be loaded by then; null for none to come. */
  comingGun(): { weapon: number; fit: number } | null;
  /** Seconds of the death cam's replay still to play this frame, negative once it holds its last frame; NaN with none. */
  replayLeft(): number;
  /** Ends the death cam of the last Kill for good, at once: something else has taken the screen. */
  endReplay(): void;
  /** The player's own body as the replay draws it this frame, for a mark over it; null with no replay. */
  victimMark(): Mate | null;
  /** The killer's rounds in the magazine as drawn this frame while killerView is shown; NaN when not known. */
  killerAmmo(): number;
  /** The kill feed's lines from this death's Kill on are held until the death cam's replay reaches their tick (this
   *  server tick, feedHeld). Infinity when none is held. */
  feedTo(): number;
  /** The net line. */
  line(): string;
  /** Set when the link closed or was refused: shown over the game. */
  failure(): string | null;
  /** Ends the session for good: its timer stops, its link is closed and cut off (a late message or close from it reaches
   *  nothing), the other players' bodies are removed and the ticks kept unplayed are dropped. */
  dispose(): void;
}

/** Where this tab keeps the match it was in across reloads. */
const PAGE = browserStore("sessionStorage");
const NAMES = layout.names.split(","),
  DEAD = NAMES.indexOf("dead"),
  WEAPON = NAMES.indexOf("gun.weapon"),
  YAW = NAMES.indexOf("yaw"),
  RELOADING = NAMES.indexOf("gun.reloading"),
  BREATH_USED = NAMES.indexOf("breath");
const SUPPRESSOR = NAMES.indexOf("gun.suppressor"),
  DOT = NAMES.indexOf("gun.dot"),
  LIFE_SHOTS = NAMES.indexOf("life_shots");
/** The predicted player's gun fittings, death and lifetime shots, from its block. */
export const ownLife = (b: Float64Array | null) =>
  b && { suppressor: b[SUPPRESSOR] === 1, dot: b[DOT] % 2 === 1, dead: b[DEAD] === 1, shots: b[LIFE_SHOTS] ?? 0 };
/** Whether the player is dead by its newest block or by the one drawn, which trails it: the death ends on the frame that
 *  draws the new life, not over the dead body's last blocks. */
const deadAsDrawn = (own: ArrayLike<number>, drawn: () => ArrayLike<number>) => own[DEAD] === 1 || drawn()[DEAD] === 1;
/** Whether one's own body is alive; null with none: the link lost, or joining again. */
export const ownAlive = (o: {
  joining: boolean;
  client: { state: string; own(): Float64Array | null };
}): boolean | null => {
  const life = !o.joining && o.client.state === "playing" ? ownLife(o.client.own()) : null;
  return life && !life.dead;
};
/** The out buffer of a tick the prediction moved over without stepping (a forward block load or resync): only the edges
 *  the blocks either side show, a reload begun; no shots. The swap phase is the last one reported (`phase`), so a swap
 *  under way is not ended and begun again (its sound played twice). */
export function skippedOut(
  prev: ArrayLike<number>,
  block: ArrayLike<number>,
  len: number,
  tick: number,
  last?: ArrayLike<number>,
): Float64Array {
  const out = new Float64Array(len),
    swap = len - 8;
  out[len - 1] = tick;
  out[2] = prev[RELOADING] <= 0 && block[RELOADING] > 0 ? 1 : 0;
  // The out buffer ends hand, phase, progress, coming, shot time, turn x, turn y, tick: the swap is carried; no turn is
  // given; the tick is the skipped one.
  out[swap + 3] = -1;
  if (last) for (const i of [1, 2, 3]) out[swap + i] = last[swap + i];
  return out;
}

export function online(host: Host, deathCamOn: () => boolean = () => true): Online {
  const playout = new Playout();
  const views = playerViews(host.sim);
  const view = new OwnView(),
    suspect = new Suspect(),
    fight = new FightView();
  let framed = false,
    viewedAt = NaN;
  // The stance each tick's input asked for, by tick.
  const askedTick = new Float64Array(ASKED).fill(-1),
    moving = new Uint8Array(ASKED);
  // Hits already told to the host: events stay unread while a death cam holds them.
  const hitsTold = new WeakSet<object>();
  const kept: NewTick[] = [];
  let last: Float64Array | null = null;
  let started = false,
    reported: { tick: number; block: Float64Array; out: Float64Array } | null = null,
    held: Frame | null = null;
  const keep = (t: NewTick) => {
    kept.push(t);
    if (kept.length > TICKS_KEPT) host.tick(kept.shift()!, false);
  };
  // The newest snapshot tick heard, and its `edited`: a death cam waits for one, as the death's tick is the Kill's, not the
  // edit's (a fall after a hit edits nothing).
  let replayEnded = NaN;
  const victimTop = [0, 0, 0],
    victimSpot: Mate = { at: [0, 0, 0], eye: 0, name: "", seat: -1, top: null };
  let heard = -1,
    heardEdit = 0,
    cam: DeathCam | null = null,
    replayLeft = NaN,
    killerPose: Pose | null = null,
    killerAmmo = NaN;
  // The player's own body in the death cam, drawn from its own past: the snapshots leave its seat out.
  const mine = new OwnHistory();
  let mineBody: {
    seat: number;
    body: OtherBody;
    shots: number;
    at?: readonly number[] | null;
    drawn?: readonly number[];
  } | null = null;
  let placedSeen = -1,
    facingDue: number | null = null;
  let rescuesSeen = 0;
  const dropMine = () => {
    mineBody?.body.remove();
    mineBody = null;
  };
  const client: NetClient = new NetClient({
    sim: host.sim,
    link: host.link,
    now: () => host.now(),
    onSnapshot: (s) => {
      if (s.tick > heard) {
        heard = s.tick;
        heardEdit = s.edited;
      }
      playout.heard(s.tick, host.now());
    },
    sample: (t, takes) => {
      const own = client.own();
      if (!started && own) {
        started = true;
        placedSeen = client.placedAt;
        host.start(own[WEAPON], own[YAW]);
      }
      // A new match places the living, so a placing ends a key's gun ask as a death does.
      // The next life's heading waits for the prediction to be alive: a Back heard while it still lies dead (about a round
      // trip before the corrected block) would turn the dead view.
      const dead = !!own && own[DEAD] === 1,
        placed = client.placedAt !== placedSeen;
      if (placed) {
        placedSeen = client.placedAt;
        facingDue = client.placedYaw;
      }
      if (dead || placed || facingDue !== null) {
        host.died?.(dead ? null : facingDue);
        if (!dead) facingDue = null;
      }
      // Hidden, the seat stands still on its last look and stance, acts on nothing whatever the page's keys hold, and is
      // marked idle as a stood-in seat is (a diver floats up to breathe). The one place a hidden input is idled.
      const a = host.hidden()
        ? { ...host.sample(t, takes), buttons: IDLE, forward: 0, right: 0 }
        : host.sample(t, takes);
      askedTick[t % ASKED] = t;
      moving[t % ASKED] = a.forward || a.right ? 1 : 0;
      // The contract lets nobody dive. An idle swimmer's crouch is no dive to the rules.
      return a.stance === "crouch" && own && own[1] < SEA ? { ...a, buttons: a.buttons | IDLE } : a;
    },
    // Read before this frame draws: the frame on screen when the input was made.
    drawn: () => playout.tick,
    onTick: (t) => {
      if (!framed) return;
      const block = client.predicted(t)!,
        before = client.predicted(t - 1);
      // Ticks moved over without stepping: their state edges, from the last block reported to the one this step began from.
      if (reported && before && t - 1 > reported.tick)
        keep({
          tick: t - 1,
          block: before.slice(),
          prev: reported.block,
          out: skippedOut(reported.block, before, reported.out.length, t - 1, reported.out),
          pushing: false,
        });
      const out = views.out().slice();
      keep({
        tick: t,
        block: block.slice(),
        prev: (before ?? block).slice(),
        out,
        pushing: askedTick[t % ASKED] === t && moving[t % ASKED] === 1,
      });
      reported = { tick: t, block: block.slice(), out };
    },
  });

  const matchTime = () => (client.clock.synced ? (client.tick - 1 + client.phase) / TICK_RATE : null);
  const born = host.now();
  let calmSince = born,
    lastFrame = NaN,
    settled = false;
  // The one place that decides who advances the client. Before play the settle gate holds back only the clock's start;
  // once playing, every frame advances it, and the timer does whenever frames are not coming.
  const drive = (now: number, byFrame: boolean) => {
    if (client.state !== "playing" && !(settled || host.hidden() || now - born >= SETTLE_CAP_MS)) return;
    if (byFrame || host.hidden() || !(now - lastFrame < ADVANCE_EVERY_MS)) client.advance(now);
  };
  const stop = host.every(ADVANCE_EVERY_MS, () => {
    if (client.state === "closed") stop();
    else drive(host.now(), false);
  });
  // Keyed by seat and join generation: a seat's next occupant appears while the last one finishes its records.
  /** Of a player killed, the tick it would be back: a body that left dead lies there until then, as any dead body does. */
  const liesTo = new WeakMap<OtherPlayer, number>();
  const others = new Map<
    string,
    {
      shots: number;
      seat: number;
      src: OtherPlayer;
      body: OtherBody;
      ended: boolean;
      at?: [number, number, number] | null;
    }
  >();
  const keyOf = (p: OtherPlayer) => `${p.seat}:${p.generation}`;
  const drop = (key: string) => {
    others.get(key)?.body.remove();
    others.delete(key);
  };
  // The frame's draw clock and step, for drawOne: passed through the closure so no callback is made each frame.
  let drawAt = NaN,
    drawDt = 0,
    drawMotion = 1,
    replaying: OtherPlayer | null = null,
    shotsFor: DeathCam | null = null,
    keepAt = NaN,
    fatal = Infinity,
    fatalCount = NaN,
    fatalShown = false,
    wasClosed = false,
    feedTo = Infinity,
    camEnded: OtherPlayer | null = null;
  // Hits the player's rounds made, each shown on its body once the live draw reaches the tick it was heard at.
  const hits: { tick: number; victim: number; head: boolean }[] = [];
  let matchTold: number | undefined,
    matchAt = NaN,
    matchDrawn: number | undefined;
  let eventsAt = NaN,
    stale = false;
  const join = (p: OtherPlayer, seat: number) => {
    const key = keyOf(p);
    if (!others.has(key))
      others.set(key, { seat, src: p, body: host.body(seat, p.generation), shots: -1, ended: false });
  };
  // `gone`: a replay draws no body there (the killer the camera is in, or one not yet seen): taken away, not posed
  // dead, which plays a fall where the body was last drawn.
  const show = (
    o: { shots: number; src?: OtherPlayer; body: OtherBody },
    pose: Pose,
    dt: number,
    view = false,
    gone = false,
  ) => {
    if (o.shots < 0) {
      o.shots = pose.shots;
      if (view && pose.shots >= fatal) fatalShown = true;
    }
    // Across a gap (a hidden tab) shots are old news, not played as new, but for the fatal one, still to be marked: one at most.
    if (stale) o.shots = Math.max(o.shots, view && !fatalShown ? Math.min(pose.shots, fatal - 1) : pose.shots);
    if (gone && o.body.hide) o.body.hide(pose, dt);
    else o.body.pose(dt, pose, replaying !== null);
    // Their shots as the pose drawn reaches them (DELAY_TICKS behind), one effect each, at most SHOTS_PER_FRAME a frame.
    // A fatal round fired before the first pose drawn is never played: no later round takes its mark.
    // The kill is the shot the Kill names (the first played past it, should a frame's cap pass over it), flying until
    // the death's tick, when it reaches the victim's body as drawn then.
    for (let n = Math.min(stale ? 1 : SHOTS_PER_FRAME, pose.shots - o.shots); n > 0; n--) {
      const kill = view && !fatalShown && pose.shots - n + 1 >= fatal;
      if (kill) fatalShown = true;
      // Its number as served: this client's own count starts when it first saw him.
      o.body.shot(
        { ...pose, round: (pose.shots - n + 1 + (o.src ? o.src.total - o.src.shots : 0)) & 0xffff },
        view ? { victim: mineBody?.body ?? null, kill, ...(kill && landing()) } : undefined,
        replaying === null,
      );
    }
    o.shots = Math.max(o.shots, pose.shots);
  };
  // A player killed who has left since: the body is then the one that left.
  const killed = (seat: number) =>
    client.others.seats.get(seat) ?? [...others.values()].find((o) => o.seat === seat && o.src.left)?.src;
  const landing = () => {
    const at = mineBody?.drawn,
      then = cam && replayPose(cam.own, cam.death, undefined, false, 1)?.pos;
    return {
      arrive: cam ? Math.max(0, (cam.death - fight.killFired) / TICK_RATE) : 0,
      moved: at && then ? [then[0] - at[0], then[1] - at[1], then[2] - at[2]] : undefined,
    };
  };
  // Only the entry being visited is ever deleted, which a Map's forEach allows; nothing is added meanwhile.
  const drawOne = (
    o: {
      shots: number;
      seat: number;
      src: OtherPlayer;
      body: OtherBody;
      ended: boolean;
      at?: [number, number, number] | null;
    },
    key: string,
  ) => {
    const t = drawAt,
      dt = drawDt,
      seat = o.seat;
    if (o.ended) {
      drop(key);
      return;
    }
    const h = replaying && heldOf(cam!, o.src);
    const pose = Number.isNaN(t)
      ? null
      : h
        ? replayPose(h.history, t, h.placed, o.src === replaying, drawMotion, host.edgeSlip)
        : poseAt(o.src.records, t, playout.motion, o.src.placed, host.edgeSlip);
    if (pose) reloadThen(pose, h ? h.history : o.src.history, t);
    let last = -Infinity;
    for (let i = 0, rs = o.src.records; i < rs.length; i++) last = Math.max(last, rs[i].tick);
    // A leaver the replay drew (the killer, one drawn again), its death cam just ended: taken away now if the live draw
    // is past it, not drawn on the live clock for a frame first; nor one that left across a gap (a hidden tab), but for the killer the death cam is in.
    const lies = pose && pose.flags & FLAGS.dead ? Math.max(last, liesTo.get(o.src) ?? last) : last;
    if (
      (camEnded || (stale && o.src !== cam?.src)) &&
      o.src.left &&
      client.others.seats.get(seat) !== o.src &&
      !(t <= lies)
    ) {
      drop(key);
      return;
    }
    // The killer the camera is in aims on a curve through the records (a scope shows each change of turning speed a
    // straight line makes), its shots with it: the round leaves from the crosshair. A non-finite curve is not taken.
    const curve = !pose ? null : o.src === replaying ? replayAim(h!.history, t, h!.placed) : null;
    const aimed = curve && Number.isFinite(curve.yaw) && Number.isFinite(curve.pitch) ? { ...pose!, ...curve } : pose;
    if (o.src === replaying) {
      killerPose = aimed && { ...aimed, flags: aimed.flags & ~FLAGS.dead };
      killerAmmo =
        pose && sameMag(h!.history, t, fight.killFired, fight.killWeapon)
          ? ammoAt(
              fight.killAmmo,
              fatalCount,
              fight.killWeapon,
              pose,
              WEAPONS[pose.weapon] ? fittedDef(host.sim, WEAPONS[pose.weapon], pose.fit ?? 0).mag : 0,
            )
          : NaN;
    }
    const gone = !!h && (o.src === replaying || t < h.history[0].tick),
      dead = !!pose && !!(pose.flags & FLAGS.dead);
    o.at = pose && !dead ? pose.pos : null;
    if (pose) show(o, aimed!, dt, o.src === replaying, gone);
    // Removed the frame after its last record has been drawn.
    // The killer the death cam is in stays to its end: the world runs on past a killer who left.
    if (client.others.seats.get(seat) !== o.src) {
      if (!o.src.left || !pose) drop(key);
      else if (!(keepAt <= lies) && o.src !== cam?.src) o.ended = true;
    }
  };
  const drawOthers = (dt: number) => {
    const now = host.now(),
      live = playout.advance(now);
    const own = client.own(),
      dead = client.state === "playing" && own?.[DEAD] === 1;
    // How late the death is heard is counted on the server's clock: a late one cuts the beat first, then the replay's past.
    const serverNow = playout.target(now) + DELAY_TICKS;
    cam = deathCamStep(
      cam,
      fight.killer,
      fight.killedAt,
      client.others.seats,
      dead && heardEdit > 0 ? fight.killTick : null,
      now,
      mine.records,
      deathCamOn(),
      serverNow,
      fight.killBack,
      BEAT_S,
      client.others.leftRecently(),
    );
    // A lost link ends it for this Kill, as a close does: it is not begun again from a later moment if data returns.
    if (cam?.src && (failure() || replayEnded === fight.killedAt)) cam = { ...cam, src: null };
    // The live clock runs on under the replay, so the coming back is to the present at once.
    const replay = inReplay(cam, now) ? cam : null;
    replayLeft = replay ? (replay.end - replay.from) / TICK_RATE - (now - replay.at) / 1000 : NaN;
    // Held while a death cam for this Kill may come, each line until the replay reaches its death: the replay does not
    // give its end away, nor what came after the death. A match over has no Back to wait for: once the replay is played out,
    // what came after is let go.
    const mine_ = !!cam && cam.killedAt === fight.killedAt;
    const reached = replay && mine_ ? replayTick(replay, now) : null;
    feedTo =
      typeof fight.killer !== "number" ||
      !deathCamOn() ||
      (mine_ && !cam!.src) ||
      (fight.nextMatch !== null && reached !== null && reached >= replay!.end)
        ? Infinity
        : (reached ?? -Infinity);
    camEnded = replaying && replaying !== replay?.src ? replaying : null;
    replaying = replay?.src ?? null;
    killerPose = null;
    killerAmmo = NaN;
    const drawnLast = drawAt;
    drawAt = replay ? replayTick(replay, now) : live;
    drawDt = dt;
    drawMotion = replay ? replayMotion(replay, now) : 1;
    // A leaver is kept by the replay's clock while a death cam waits or runs: the killer leaving after the death is still replayed.
    keepAt = cam?.src ? replayTick(cam, now) : drawAt;
    // Shots are counted afresh where the replay begins and where the live draw comes back: each clock's own shots are
    // shown as it reaches them, none fired on the other one.
    const shotsNow = replay;
    if (shotsNow !== shotsFor) {
      shotsFor = shotsNow;
      host.cut?.(drawAt / TICK_RATE);
      for (const o of others.values()) o.shots = -1;
      const f = replay ? fatalShot(replay, fight.killFired, fight.killShot, fight.killWeapon) : null;
      fatalCount = f?.count ?? NaN;
      fatal = f?.marked ? f.count : Infinity;
      fatalShown = false;
      // A player who left in the replayed past is drawn again up to its leave, its live drawing ended or not.
      if (replay)
        replay.held.forEach((_, p) => {
          if (!p.left) return;
          const o = others.get(keyOf(p));
          if (o) o.ended = false;
          else join(p, p.seat);
        });
    }
    // The next match is drawn from the tick it was heard at, which the draw comes to later.
    const n = client.matchState?.matchNumber;
    if (n !== matchTold) {
      matchTold = n;
      matchAt = heard;
    }
    if (!(drawAt < matchAt)) matchDrawn = n;
    const mineAt = replay || !own ? null : drawnAt(client, own);
    host.drawn?.(drawAt / TICK_RATE, !!replay && drawAt === drawnLast, matchDrawn, {
      seat: client.seat,
      at: (mineAt ? mineAt.tick - 1 + mineAt.phase : replay ? victimTick(replay, now) : drawAt) / TICK_RATE,
    });
    // A player who left stays drawn until the draw clock passes its last record, whose shots are shown.
    for (const p of client.others.takeLeft()) {
      const o = others.get(keyOf(p));
      if (o) o.src = p;
    }
    // The player's own body is drawn before the others: the killer's fatal shot is marked on it as drawn.
    const victim = replay
      ? replayPose(replay.own, victimTick(replay, now), undefined, false, drawMotion, host.edgeSlip)
      : null;
    if (victim && replay) {
      reloadThen(victim, replay.own, victimTick(replay, now));
      if (!mineBody) {
        mineBody = { seat: client.seat, body: host.body(client.seat, 0), shots: -1 };
        // The fall is turned from the killer as the live draw turns another's (the Kill's impact), before its first dead
        // pose: both where they stood at the death.
        const k = replayPose(heldOf(replay, replay.src).history, replay.death),
          v = replayPose(replay.own, replay.death);
        if (k && v)
          mineBody.body.impact?.(
            { head: fight.killHead, from: Math.atan2(v.pos[0] - k.pos[0], v.pos[2] - k.pos[2]) },
            true,
          );
      }
      show(mineBody, victim, dt);
      // The dead have no body to the server: a round after the kill flies on. The fatal one ends at its own mark (fatalMark).
      mineBody.drawn = victim.pos;
      mineBody.at = victim.flags & FLAGS.dead ? null : victim.pos;
      victimSpot.at = victim.pos;
      victimSpot.eye = victim.eye;
      victimSpot.top = mineBody.body.headTop?.(victimTop) ? victimTop : null;
    } else dropMine();
    client.others.seats.forEach(join);
    others.forEach(drawOne);
  };

  const failure = (): string | null => {
    if (client.state !== "closed")
      return client.silentMs <= (client.state === "welcomed" ? SETTLING_SILENT_MS : SILENT_MS)
        ? null
        : client.state === "hello"
          ? "no answer from the match server"
          : "connection lost: no data from the server";
    return `disconnected: close ${client.closeCode}${client.error ? ` (${client.error})` : ""}`;
  };

  return {
    client,
    view,
    frame(dt) {
      const now = host.now();
      skyClock.match = matchTime;
      if (!settled) {
        if (!(now - lastFrame <= STALL_MS)) calmSince = now;
        settled = now - calmSince >= (host.link.settleMs ?? SETTLE_MS) || now - born >= SETTLE_CAP_MS;
      }
      lastFrame = now;
      framed = true;
      drive(now, true);
      const own = client.own();
      // The ticks the others' records reach, each block by now reconciled with the snapshots heard, dead ones too: the
      // death cam draws the body falling as the server had it.
      if (client.state === "playing" && own) {
        for (
          let t = Math.max((mine.records.at(-1)?.tick ?? -Infinity) + 1, heard - OWN_HISTORY + 1);
          t <= heard && t < client.tick;
          t++
        ) {
          const b = client.predicted(t);
          if (b) mine.take(t, b, askedTick[t % ASKED] === t && moving[t % ASKED] === 1);
        }
      }
      // Heard across a gap (a hidden tab), a hit or a hurt is old news: no flinch, no edge. A kill still turns the fall.
      stale = !(now - eventsAt <= STALE_MS);
      eventsAt = now;
      for (const e of client.matchEvents) {
        if (e.kind === "back" && e.seat === client.seat) mine.placed(e.tick);
        // The prediction's block before a rescue's tick is still inside the solid: the history starts at the tick itself.
        if (e.kind === "rescued" && e.seat === client.seat) mine.placed(e.tick + 1);
        if (e.kind === "hit" && !hitsTold.has(e)) {
          hitsTold.add(e);
          const v = client.others.seats.get(e.victim),
            o = v && others.get(keyOf(v));
          host.hit?.(e, heard, !stale && !replaying && o?.at ? (o.body.shape?.() ?? null) : null);
        }
        if (e.kind === "kill") {
          const v = killed(e.victim);
          if (v) liesTo.set(v, e.tick + e.back);
        }
        if (e.kind === "damaged" && !replaying && !stale) host.hurt?.({ head: e.zone === "head", from: yawOf(e.from) });
        if (e.kind === "hit" && !e.killed && !stale)
          hits.push({ tick: heard, victim: e.victim, head: e.zone === "head" });
        if (e.kind !== "kill") continue;
        const victim = killed(e.victim);
        if (!victim) continue;
        const target = others.get(keyOf(victim));
        const source =
          e.killer === client.seat ? mine.records.at(-1)?.pos : client.others.seats.get(e.killer)?.records.at(-1)?.pos;
        // In a replay the body is drawn in the past: the way it falls is taken from where both are now.
        const at = replaying ? victim.records.at(-1)?.pos : target?.at;
        const from = source && at ? Math.atan2(at[0] - source[0], at[2] - source[2]) : undefined;
        target?.body.impact?.({ head: e.head, from }, true);
      }
      // A link closed reads no more events: those held are not played again on every frame.
      if (client.state === "closed") client.matchEvents.length = 0;
      // Dead by the player's own state, not only by a Kill heard: a join in the break and a rejoin are dead with none.
      const marks = fight.marks;
      if (client.state === "closed") fight.end();
      else
        fight.read(
          client,
          now,
          client.state === "playing" && !!own && deadAsDrawn(own, () => drawnAt(client, own).now),
        );
      fight.step(
        dt,
        client.state === "playing" && own
          ? {
              used: own[BREATH_USED],
              dead: own[DEAD] === 1,
              shield: { placed: client.placedAt, left: client.shieldUntil - client.tick, shots: own[LIFE_SHOTS] },
            }
          : null,
      );
      // Nobody is drawn before play: not the player, not the others. After the link closes the player stays drawn where
      // it was and the others are taken away, not left frozen mid-stride.
      const closing = client.state === "closed" && !wasClosed;
      wasClosed = client.state === "closed";
      if (client.state !== "playing" || !own) {
        for (const t of kept.splice(0)) host.tick(t, false);
        // A replay that play stops under ends here: its streaks go with it. So do the live ones at a close: no tick comes
        // to finish them.
        if (shotsFor || closing) {
          shotsFor = null;
          host.cut?.();
          for (const o of others.values()) o.shots = -1;
        }
        if (client.state === "closed") for (const key of [...others.keys()]) drop(key);
        cam = null;
        replayLeft = NaN;
        killerPose = null;
        feedTo = Infinity;
        hits.length = 0;
        dropMine();
        return client.state === "closed" ? held : null;
      }
      drawOthers(dt);
      // A hit marks nothing over the killer's view, the frame that brings it up included.
      if (replaying) fight.marks = marks;
      for (let i = hits.length - 1; i >= 0; i--) {
        const h = hits[i];
        if (replaying || !(drawAt >= h.tick)) continue;
        hits.splice(i, 1);
        const victim = client.others.seats.get(h.victim),
          target = victim && others.get(keyOf(victim)),
          source = mine.records.at(-1)?.pos,
          at = target?.at;
        if (drawAt - h.tick > (STALE_MS * TICK_RATE) / 1000 || !target) continue;
        target.body.impact?.(
          { head: h.head, from: source && at ? Math.atan2(at[0] - source[0], at[2] - source[2]) : undefined },
          false,
        );
      }
      const at = drawnAt(client, own),
        revived = last?.[DEAD] === 1 && at.now[DEAD] !== 1;
      last = at.now.slice();
      // The view compares drawn motion over the real time elapsed, the prediction's clock: `dt` is capped (main.ts), and
      // after a long frame the drawn body has moved further than a capped dt explains.
      const real = Number.isNaN(viewedAt) ? dt : Math.max(0, now - viewedAt) / 1000;
      viewedAt = now;
      if (client.rescues !== rescuesSeen) {
        rescuesSeen = client.rescues;
        view.snap();
        host.moved?.(null);
      } else if (revived) view.snap();
      view.update(real, shownAt(at.now, at.prev, at.phase), suspect.check(client, at.tick - 1 + at.phase));
      for (const t of kept.splice(0)) host.tick(t, true);
      // Copies, not the client's live blocks: kept as the frame held after a close, which a replay on a message that
      // arrived first would otherwise have moved.
      return (held = { now: last, prev: at.prev && at.prev.slice(), phase: at.phase, tick: at.tick - 1 + at.phase });
    },
    seen: () => ({ drawn: playout.tick }),
    bodyCast: (p, u, max, skip, at = NaN) => {
      const not = skip >= 0 ? skip : (replaying?.seat ?? client.seat);
      let best = mineBody ? castBody(mineBody, p, u, max, not) : max;
      others.forEach((o) => {
        // At another tick: the ray moved by where the body was then against where it is drawn, the pose kept.
        const then = Number.isNaN(at) || !o.at ? null : poseAt(o.src.records, at, playout.motion, o.src.placed)?.pos;
        best = castBody(o, then ? p.map((v, i) => v - (then[i] - o.at![i])) : p, u, best, not);
      });
      return best;
    },
    fight,
    killerView: () => killerPose,
    comingGun: () => {
      const first = cam?.src && !replaying ? replayPose(heldOf(cam, cam.src).history, cam.from) : null;
      return first && { weapon: first.weapon, fit: first.fit ?? 0 };
    },
    replayLeft: () => replayLeft,
    endReplay() {
      replayEnded = fight.killedAt;
      if (replaying) killerPose = null;
      replayLeft = NaN;
    },
    victimMark: () => (replaying && killerPose && mineBody ? victimSpot : null),
    killerAmmo: () => (killerPose ? killerAmmo : NaN),
    feedTo: () => feedTo,
    line() {
      const c = client.counters,
        where = ARENAS.find((a) => a.name === net.region),
        corrected = Object.values(c.corrections).reduce((a, b) => a + b, 0);
      const rows: [string, string][] = [
        ["Region", where ? titleOf(where) : "–"],
        ["Delay", `${net.ping ?? c.rttMs.toFixed(0)} ms`],
        ["Shot answered", net.shot === null ? "–" : `${net.shot} ms`],
        ["Ticks ahead", Number.isNaN(c.margin) ? "–" : c.margin.toFixed(1)],
        ["Corrections", String(corrected)],
      ];
      return rows.map(([name, value]) => name.padEnd(NUMBERS_W - value.length) + value).join("\n");
    },
    failure,
    dispose() {
      stop();
      if (skyClock.match === matchTime) skyClock.leave();
      host.link.onmessage = host.link.onclose = null;
      if (client.state !== "closed") {
        client.state = "closed";
        host.link.close(1000);
      }
      for (const key of [...others.keys()]) drop(key);
      dropMine();
      kept.length = 0;
    },
  };
}

/** How many letters a line of the connection's numbers has. */
const NUMBERS_W = 24;

/** The key that joins again once the link is lost, unless the player moved it. */
export const REJOIN_KEY = DEFAULT_BINDS.rejoin;
/** What a game of sessions needs from the page: a session's Host but its link and instance; `instance` makes a new
 *  instance, its world loaded (an instance holds one client's rules for good); `rejoined` runs once a new session
 *  takes over from the last, before it plays, to let go of what the page kept of the last one. */
type GameHost = Omit<Host, "link" | "sim"> & {
  instance(): Promise<SimExports>;
  rejoined(): void;
  /** When the player last pressed a key or moved the mouse, on now()'s clock; left out, they are always there. */ acted?(): number;
  /** 0 to 1, for the waits between joins; Math.random when left out. */ random?(): number;
};

/** What the cover says while the first link, or a new one after a loss, opens. */
export const JOINING = "Joining game…",
  REJOINING = "Reconnecting…";
/** Starts that may fail in a row before the page stops joining by itself. */
const UPDATE_START_TRIES = 3;
/** The page's loading cover (index.html #boot) online: up with a line and, while `leave`, its buttons;
 *  away for null. The first call decides whatever the page left: a session can be playing before the first frame. */
export class Cover {
  private was: string | null | undefined = undefined;
  constructor(
    private readonly el: HTMLElement | null,
    private readonly text: HTMLElement,
    private readonly leave: HTMLElement,
  ) {}
  show(line: string | null, leave: boolean): void {
    this.leave.style.display = leave ? "" : "none";
    if (line === this.was) return;
    if (line !== null) {
      this.text.textContent = line;
      if (this.was == null) this.el?.replaceChildren(this.text, this.leave);
    }
    this.el?.classList.toggle("done", line === null);
    this.was = line;
  }
}
/** Under why the link is down, once nobody has been at the keys for AWAY_MS. */
export const STILL_THERE = "Move the mouse or press a key to join again";
/** Said over play the page joined by itself while the browser has the mouse. */
export const CLICK_BACK = "You are back in the match\nClick to take control";
/** The same to a player who was not in this match before. */
export const CLICK_IN = "You are in the match\nClick to take control";
/** How long the cover waits for the server to place the player's body, just over the wait after a death (3.5 s). */
export const UNPLACED_MS = 5000;
/** What a new link, or the page loaded again, found of the match the player was last in: the same, the same with a death
 *  more, the same joined as somebody new, or another match server's. */
export interface CameBack {
  how: "same" | "died" | "newcomer" | "new";
  match: number | undefined;
}
/** A match the player was in, as the tab keeps it: the server's run, the match's number, their number and deaths in it;
 *  `loaded`: from before the player loaded the page. */
interface LastIn {
  run: string;
  match: number | undefined;
  who: number;
  deaths: number;
  loaded?: true;
}
const LAST_IN = "holdfast.lastIn";
function lastInOf(store: Storage | null): LastIn | null {
  try {
    const l = JSON.parse(kept(LAST_IN, store) ?? "null") as LastIn | null;
    return l && { ...l, loaded: true };
  } catch {
    return null;
  }
}
/** Why the link is down: `said` for the player. */
type Down = Why & { log: string; region?: string };

/** Whether a session's link is open and not silent. */
const heard = (s: Online) => s.client.state !== "closed" && s.failure() === null;

/** Online play as the page holds it: one session at a time, a new one built on a new link once the link is lost, by
 *  itself where that can help or when the player asks. A link only silent keeps its session, which plays on if data
 *  comes back, until the server lets a new one in. Every read goes to the session of the moment. */
export class OnlineGame implements Online {
  core: Online;
  /** Links being opened for the try under way: the page's own, and the player's press for a fresh one beside it. The
   *  first to open is used and starts a new `era`; one that opens in a later era is closed unused. */
  private openings = 0;
  private era = 0;
  /** Sessions on new links, oldest first, the server's answer to their Hello awaited while an older link may still hold
   *  the seat. One gone silent stays: closed after its Hello was taken, it would be the player walking out. */
  private waiting: Online[] = [];
  /** A new link is being opened, and the last session is not playing on. */
  get joining(): boolean {
    return this.openings > 0 && !heard(this.core);
  }
  /** A join is under way: its link being opened, or the server's first answer on it awaited. */
  private trying(): boolean {
    return heard(this.core) ? this.core.client.state === "hello" : this.openings > 0 || this.waiting.some(heard);
  }
  /** Why the last try failed, and when. */
  private lastTry: { down: Down; at: number } | null = null;
  /** The same, until a link opens or the session's own is heard from again. */
  private get failed(): Down | null {
    return this.lastTry && this.core.client.silentMs >= this.host.now() - this.lastTry.at ? this.lastTry.down : null;
  }
  /** The join under way is the page's own: why the link was down, said on until the server answers the new one. */
  private auto: Down | null = null;
  /** The session the page joined by itself, or the first after it loaded itself again. */
  private own: Online | null = null;
  /** The session the page left with nobody at the keys. */
  private leftAway: Online | null = null;
  /** Joins by itself since play last held for STEADY_MS. */
  private tries = 0;
  private readonly dead: Link = { send() {}, close() {}, onmessage: null, onclose: null };

  /** `first`: the first link, or why it could not be opened. */
  constructor(
    private readonly host: GameHost,
    private readonly connect: () => Promise<Link>,
    first: Link | Error,
    sim: SimExports,
  ) {
    this.core = this.session(first, sim);
    this.lastIn = this.before = lastInOf(this.store);
  }
  get client() {
    return this.core.client;
  }
  get view() {
    return this.core.view;
  }
  frame(dt: number) {
    if (this.played !== this.core && this.core.client.state === "playing") {
      this.played = this.core;
      this.playedAt = this.host.now();
    }
    this.settle();
    this.retry();
    this.rejoinKeyed();
    const f = this.core.frame(dt),
      c = this.core.client;
    if (f) this.shown = this.core;
    if (f && !deadAsDrawn(c.own() ?? f.now, () => f.now)) this.stood = this.core;
    // A find still to be told is not counted as known: a link lost again before it is, or a page load, finds it again.
    const found = this.cameBack(),
      known = !found || found.how === "same" || found === this.toldBack;
    if (known && c.state === "playing" && c.matchState && heard(this.core))
      this.wasIn(String(c.runId), c.matchState.matchNumber, c.scoreboard.at(c.seat));
    return f;
  }
  /** The session last drawn from a world state of its own: until the current one is, the page keeps its loading cover up. */
  private shown: Online | null = null;
  /** The session last drawn with the player's body alive. */
  private stood: Online | null = null;
  /** The body waits for its place: until then the session's own state is a dead one somewhere else. */
  private unplaced(): boolean {
    const c = this.core.client;
    return this.stood !== this.core && !c.matchState?.over && this.host.now() - this.playedAt < UNPLACED_MS;
  }
  /** The match the player was last in; `before`: as the session of the moment took over. */
  private lastIn: LastIn | null = null;
  private before: LastIn | null = null;
  private wasIn(run: string, match: number | undefined, me: { who: number; deaths: number } | null): void {
    const l = this.lastIn;
    if (!me || (l && !l.loaded && l.run === run && l.match === match && l.who === me.who && l.deaths === me.deaths))
      return;
    this.lastIn = { run, match, who: me.who, deaths: me.deaths };
    keep(LAST_IN, JSON.stringify(this.lastIn), this.store);
  }
  private came: { session: Online; back: CameBack | null } | null = null;
  /** What the newest link found of the match the player was in on the last, read once from its first board; null for a
   *  first join, once the run's next match is on, or a page opened on another match than the tab's last. */
  cameBack(): CameBack | null {
    const c = this.core.client,
      b = this.before;
    if (this.came?.session === this.core) {
      const b = this.came.back;
      return b?.match === c.matchState?.matchNumber ? b : null;
    }
    const me = c.scoreboard.at(c.seat);
    if (c.state !== "playing" || !c.matchState || !me) return null;
    const how = !b
      ? null
      : b.run !== String(c.runId)
        ? b.loaded
          ? null
          : "new"
        : b.match !== c.matchState.matchNumber
          ? null
          : me.who !== b.who
            ? "newcomer"
            : me.deaths > b.deaths
              ? "died"
              : "same";
    this.came = { session: this.core, back: how && { how, match: c.matchState.matchNumber } };
    return this.came.back;
  }
  private toldBack: CameBack | null = null;
  /** cameBack, read by the line that tells the player of it. */
  tellBack(): CameBack | null {
    return (this.toldBack = this.cameBack());
  }
  /** Whether the loading cover stays over the game: a join, or a session not yet drawn from a world state
   *  of its own with the player's body placed, down or not (its message and the way back to the start page go on the cover). */
  covering(): boolean {
    return (this.trying() && !this.auto) || this.shown !== this.core || this.unplaced();
  }
  seen() {
    return this.core.seen();
  }
  bodyCast(p: readonly number[], u: readonly number[], max: number, skip: number) {
    return this.core.bodyCast(p, u, max, skip);
  }
  get fight() {
    return this.core.fight;
  }
  /** Off, a death shows no replay at all: the world stays live, with who did it and the wait. */
  deathCam = true;
  killerView() {
    return this.core.killerView();
  }
  comingGun() {
    return this.core.comingGun();
  }
  replayLeft() {
    return this.core.replayLeft();
  }
  endReplay() {
    this.core.endReplay();
  }
  victimMark() {
    return this.core.victimMark();
  }
  killerAmmo() {
    return this.core.killerAmmo();
  }
  feedTo() {
    return this.core.feedTo();
  }
  line() {
    return this.core.line();
  }
  failure() {
    return this.down()?.log ?? null;
  }
  /** Set by dispose: online play is over for this page. */
  private left = false;
  private doorLeft = false;
  /** Ends online play: every link is closed now, and one still being opened is closed as it opens (none is opened once
   *  the instance for it is made). */
  dispose(): void {
    this.left = true;
    this.end();
  }
  /** Closes every link and gives up the try under way. */
  private end(): void {
    this.era++;
    this.openings = 0;
    this.lastTry = null;
    for (const s of [this.core, ...this.waiting.splice(0)]) s.dispose();
  }
  /** What the page shows over the game: why the link is down and the key that joins again, or that it is joining. */
  message(rejoinKey = REJOIN_KEY): string | null {
    if (this.left) return null;
    const down = this.down();
    if (!down) return !heard(this.core) ? REJOINING : this.core.client.state !== "playing" ? JOINING : null;
    if (down.cure === "reload" || down.cure === "door") return down.said;
    if (down.cure === "press") return `${down.said}\nPress ${rejoinKey} to reconnect`;
    if (this.away()) return `${down.said}\n${STILL_THERE}`;
    return down.said === JOINING || down.said === REJOINING
      ? down.said
      : `${down.said}\n${this.nextTry()}. Press ${rejoinKey} to try now`;
  }
  /** The wait before the page's next try, or the last before the one under way, is long enough to count down. */
  private counted = false;
  private nextTry(): string {
    if (this.counted && this.retryAt !== null)
      return `Trying again in ${Math.max(1, Math.ceil((this.retryAt - this.host.now()) / 1000))} s`;
    return this.counted && this.trying() ? "Trying again now" : "Trying again by itself";
  }
  /** The button that puts right what message() says: join again, load the page again, or null where neither helps. */
  remedy(): "reconnect" | "reload" | null {
    const cure = this.down()?.cure;
    return !cure ? null : cure === "reload" ? "reload" : "reconnect";
  }
  /** The region that the player picked and that did not let them in. */
  shutOut(): string | undefined {
    return this.down()?.region;
  }
  /** Joined by the page itself, so the browser may hold the mouse back until a click. */
  joinedBack(): boolean {
    return (
      this.own === this.core && this.core.client.state === "playing" && this.failure() === null && !this.covering()
    );
  }
  private wasDown = false;
  private downAt = -Infinity;
  /** Whether the rejoin key is the link's: the link down, joining again, or back for less than BACK_MS. */
  rejoinKeyed(): boolean {
    const now = this.host.now(),
      down = this.failure() !== null || (this.wasDown && (this.trying() || this.core.client.state !== "playing"));
    if (down || this.wasDown) this.downAt = now;
    this.wasDown = down;
    return now - this.downAt < BACK_MS;
  }
  private down(): Down | null {
    if (this.trying()) return this.auto;
    if (heard(this.core)) return null;
    if (this.failed) return this.failed;
    const log = this.leftAway === this.core ? "left the match with nobody at the keys" : this.core.failure();
    return log === null ? null : { log, ...this.why() };
  }
  /** Why the session's link is down in a player's words. */
  private why(): Why {
    if (this.leftAway === this.core) return AWAY_LEFT;
    const c = this.core.client;
    return c.state === "hello"
      ? CANT_REACH
      : c.state !== "closed"
        ? LINK_LOST
        : whyClosed(c.closeCode, c.error !== null);
  }
  /** Nobody at the keys: a body joined now would stand in the match with no one to play it. */
  private away(): boolean {
    return this.host.acted !== undefined && this.host.now() - this.host.acted() > AWAY_MS;
  }
  /** Freed by the server for no input from the player: the page goes back to the start page and does not join again. */
  idled(): boolean {
    const c = this.core.client;
    return !this.trying() && this.failed === null && c.state === "closed" && c.closeCode === CLOSE.IDLE;
  }
  /** Once, the first time it is asked after idled: why the page then leaves for the start page. */
  doorLeave(): "idle" | null {
    if (this.doorLeft || !this.idled()) return null;
    this.doorLeft = true;
    return "idle";
  }
  /** The last session seen playing. */
  private played: Online | null = null;
  private playedAt = 0;
  private get store() {
    return this.host.store === undefined ? PAGE : this.host.store;
  }
  private retryAt: number | null = null;
  /** Failed starts in a row. */
  private startFails = 0;
  /** Joins again by itself, retryWait after each loss that joining again can cure, while someone is at the keys. Run by
   *  frames, so a hidden page waits to be shown. */
  private retry(): void {
    if (this.left || this.trying()) return;
    const now = this.host.now();
    // A silent link is down too: failure() names it once SILENT_MS pass with no answer.
    const down = this.down();
    if (!down && this.core.client.state === "playing" && now - this.playedAt >= STEADY_MS) this.tries = 0;
    if (down?.cure !== "again") {
      this.retryAt = null;
      return;
    }
    if (this.retryAt === null) {
      const wait = retryWait(this.tries++, (this.host.random ?? Math.random)());
      this.retryAt = now + wait;
      this.counted = wait > COUNTED_MS;
    } else if (now >= this.retryAt && !this.away()) this.rejoin(down);
  }
  /** The session is the page's own join: left again once its body has lived UNTAKEN_MS in a running match with nobody at
   *  the keys, on a timer, as the page may be hidden by then. Dead or in the break it is not timed, and is timed afresh
   *  from the next life; nor does a silent link leave. */
  private joinedAlone(): void {
    const core = (this.own = this.core),
      acted = this.host.acted;
    if (!acted) return;
    let played: number | null = null,
      living: number | null = null;
    const stop = this.host.every(ADVANCE_EVERY_MS, () => {
      const c = core.client;
      if (this.own !== core || this.core !== core || c.state === "closed") return stop();
      if (c.state !== "playing") return;
      const now = this.host.now();
      played ??= now;
      if (acted() > played) return stop();
      if (c.own()![DEAD] === 1 || c.matchState?.over) {
        living = null;
        return;
      }
      living ??= now;
      if (now - living < UNTAKEN_MS || !heard(core)) return;
      stop();
      this.end();
      this.leftAway = core;
    });
  }
  /** Joins again on a new link, only once the link is lost: whether it began. `auto`: the page's own try, and what stays
   *  said meanwhile. Asked for by the player while the page's own try is under way, that try becomes the player's, with a
   *  fresh link opened beside one that has not opened yet. */
  rejoin(auto: Down | null = null): boolean {
    if (this.left || this.failure() === null || this.idled()) return false;
    const under = this.trying();
    if (under && auto) return false;
    this.auto = auto;
    if (!auto) this.own = null;
    if (under && !this.openings) return true;
    this.retryAt = null;
    // A closed session is over; its last frame stays held.
    if (this.core.client.state === "closed") this.core.dispose();
    this.openings++;
    const era = this.era,
      wanted = () => !this.left && era === this.era && !heard(this.core);
    const over = (why: Down | null) => {
      if (era !== this.era) return;
      this.openings--;
      if (why) this.fail(why);
    };
    let linking = false;
    // The instance first: a link opened for an instance that then failed would be left open.
    void this.host
      .instance()
      .then(async (sim) => {
        if (!wanted()) return over(null);
        linking = true;
        const link = await this.connect();
        linking = false;
        if (wanted()) this.opened(link, sim);
        else {
          link.close(1000);
          over(null);
        }
      })
      .catch((e: unknown) => over(linking ? this.unreachable(e) : this.startFailed(e)));
    return true;
  }
  /** The try's link is open. Over a session closed for good the new one starts at once; else it waits to be let in. */
  private opened(link: Link, sim: SimExports): void {
    this.era++;
    this.openings = 0;
    this.lastTry = null;
    let s: Online;
    try {
      s = this.session(link, sim);
    } catch (e) {
      link.close();
      this.fail(this.startFailed(e));
      return;
    }
    if (this.core.client.state === "closed" && !this.waiting.length) return this.take(s);
    if (this.waiting.push(s) > 1) return;
    // A hidden page draws no frames.
    const stop = this.host.every(ADVANCE_EVERY_MS, () => {
      this.settle();
      if (!this.waiting.length) stop();
    });
  }
  /** Takes over each waiting session the server has let in; drops one closed. */
  private settle(): void {
    for (const s of [...this.waiting]) {
      const c = s.client;
      if (c.state === "hello" || !this.waiting.includes(s)) continue;
      if (c.state !== "closed") {
        this.take(s);
        continue;
      }
      const why = { log: s.failure()!, ...whyClosed(c.closeCode, c.error !== null) };
      this.waiting.splice(this.waiting.indexOf(s), 1);
      s.dispose();
      this.fail(why);
    }
  }
  /** `s` is the game's session from now on: the last, and each older one still waiting, are ended. */
  private take(s: Online): void {
    for (const old of [this.core, ...this.waiting.splice(0, this.waiting.indexOf(s) + 1)]) if (old !== s) old.dispose();
    try {
      this.host.rejoined();
    } catch (e) {
      s.dispose();
      this.fail(this.startFailed(e));
      return;
    }
    this.core = s;
    this.lastTry = null;
    this.startFails = 0;
    this.before = this.lastIn;
    if (this.auto) this.joinedAlone();
  }
  /** A try failed, with no other under way and no link playing on. */
  private fail(down: Down): void {
    if (!heard(this.core) && !this.trying()) this.lastTry = { down, at: this.host.now() };
  }
  private startFailed(e: unknown): Down {
    return {
      log: `could not start the game: ${e instanceof Error ? e.message : String(e)}`,
      said: "The game couldn't start",
      cure: ++this.startFails < UPDATE_START_TRIES ? "again" : "press",
    };
  }
  private unreachable(e: unknown): Down {
    return {
      log: `cannot reach the match server: ${e instanceof Error ? e.message : String(e)}`,
      ...(e instanceof KeptOut ? { said: e.message, cure: "again", region: e.region } : CANT_REACH),
    };
  }
  private session(link: Link | Error, sim: SimExports): Online {
    const o: Online = online(
      { ...this.host, sim, link: link instanceof Error ? this.dead : link },
      () => this.deathCam,
    );
    if (link instanceof Error) {
      o.client.state = "closed";
      this.lastTry = { down: this.unreachable(link), at: this.host.now() };
    }
    return o;
  }
}

/** An other body whose two halves can also be run apart, to time the arms on their own. */
interface SceneBody extends OtherBody {
  move(dt: number, pose: Pose, replay?: boolean): void;
  arms(pose: Pose): void;
}

/** Other players on clones of `bare`, the player's body before any gun or fitting is attached. `arm` gives a body's
 *  right hand the gun of a weapon and returns it with its muzzle, hold and fore end; `fire` draws and sounds one shot;
 *  `stepped` sounds a foot coming down (Feet), live only: a death cam's replay and a dead body make none. `gait` is the
 *  rules' gait of a pose (hf_gait), for the walk or jog clip and the steps. */
/** What another player's body is drawn with, all from the record: its animation input (its climb clip shown at the
 *  climb's time drawn), its gun, its reload and whether it is there at all. */
/** The rules' swim posture, 0 treading to 1 flat, and the flat body's pitch (rad), as the hit shapes and the drawn stroke take them. */
export type SwimPose = { swimPosture: number; swimPitch: number };
type BodyState = LocomotionInput &
  SwimPose & {
    weapon: number;
    fit: number;
    reloading: boolean;
    /** The reload began on an empty magazine. */ emptyReload: boolean;
    dead: boolean;
  };
/** A body as drawn, for its eyes: a Pose, the own view, or the rules' state. */
type Eyed = Pick<Pose, "pos" | "eye" | "swim" | "swimPitch">;
/** Where the eyes of any body drawn are, among the world's boxes: every eye play draws from is asked here. */
export const eyesAmong = (boxes: readonly Box[]) => (b: Eyed, yaw: number) =>
  eyePoint(b.pos[0], b.pos[1], b.pos[2], b.eye, 0, yaw, b.swim, b.swimPitch, boxes);
// The rules' edge slip (movement.rs slip_way, slip_off_edge): footing is a box top from STEP_UP below the feet up to
// them, met within RADIUS; a body more than FOOT past all of it slips EDGE_SLIP a second away from it, unless that
// would put it SKIN up into a solid it is not already in. Shot-only boxes are no body's (World::near). HEIGHT: the body's by stance (Stance::height).
const RADIUS = 0.3,
  FOOT = 0.1,
  STEP_UP = 0.45,
  EDGE_SLIP = 2,
  SKIN = 1e-6,
  HEIGHT = [1.8, 1.25],
  CELL = 8;
// Float32 snapshot heights round by up to 4e-6 at 37 m, more than the rules' SKIN a top may sit above the feet.
// Footing on two sides as near as this (m) is a tie the rules break by box order, and the rounding either way.
const TOP_SLACK = 1e-4,
  TIE = 1e-3,
  STANDS = [0, 0] as const;
/** The rules' edge slip in `world` (EdgeSlip): a sheer box has no top to stand on, and is a wall to any height. */
export function edgeSlip(world: Pick<World, "boxes" | "sheer" | "ground" | "floor">): EdgeSlip {
  const ground = world.ground ?? (() => world.floor),
    sheer = new Set(world.sheer);
  type Solid = { min: readonly number[]; max: readonly number[]; sheer: boolean };
  const cells = new Map<number, Solid[]>(),
    key = (x: number, z: number) => Math.floor(x / CELL) * 65536 + Math.floor(z / CELL);
  world.boxes.forEach((b, i) => {
    if (b.shot) return;
    const s: Solid = { min: b.min, max: sheer.has(i) ? [b.max[0], Infinity, b.max[2]] : b.max, sheer: sheer.has(i) };
    for (let x = Math.floor((b.min[0] - RADIUS) / CELL); x <= Math.floor((b.max[0] + RADIUS) / CELL); x++)
      for (let z = Math.floor((b.min[2] - RADIUS) / CELL); z <= Math.floor((b.max[2] + RADIUS) / CELL); z++) {
        const k = x * 65536 + z,
          at = cells.get(k);
        if (at) at.push(s);
        else cells.set(k, [s]);
      }
  });
  const near = (x: number, z: number) => cells.get(key(x, z)) ?? [];
  const touches = (b: Solid, x: number, y: number, z: number, h: number) =>
    x + RADIUS > b.min[0] &&
    x - RADIUS < b.max[0] &&
    z + RADIUS > b.min[2] &&
    z - RADIUS < b.max[2] &&
    y + h > b.min[1] &&
    y < b.max[1];
  // Null where the body has footing; undefined where nothing in reach holds it up.
  const way = (x: number, y: number, z: number, balance: boolean): [number, number] | null | undefined | "tie" => {
    let gap = Infinity,
      nearest = [0, 0],
      sx = 0,
      sz = 0,
      count = 0,
      tie = false;
    for (const b of near(x, z)) {
      if (b.sheer || b.max[1] > y + TOP_SLACK || b.max[1] < y - STEP_UP) continue;
      const ox = x - Math.max(b.min[0], Math.min(b.max[0], x)),
        oz = z - Math.max(b.min[2], Math.min(b.max[2], z)),
        d = Math.max(Math.abs(ox), Math.abs(oz));
      if (d >= RADIUS) continue;
      const h = Math.hypot(ox, oz);
      if (d < gap + TIE && d > gap - TIE)
        tie ||= Math.abs(ox * nearest[1] - oz * nearest[0]) > 1e-9 || ox * nearest[0] + oz * nearest[1] < 0;
      else if (d < gap) tie = false;
      if (d < gap) {
        gap = d;
        nearest = [ox, oz];
      }
      if (h > 0) {
        sx += ox / h;
        sz += oz / h;
        count++;
      }
    }
    if (y - ground(x, z) <= STEP_UP || gap <= FOOT) return null;
    if (gap === Infinity) return undefined;
    if (tie && !(balance && count > 1)) return "tie";
    const [ox, oz] = balance && count > 1 ? [sx, sz] : nearest,
      len = Math.hypot(ox, oz);
    return len === 0 ? null : [ox / len, oz / len];
  };
  return ([x, y, z], rest, stance = 0) => {
    const w = way(x, y, z, rest);
    if (w === "tie") return undefined;
    if (!w) return w === null ? STANDS : null;
    const nx = x + (w[0] * EDGE_SLIP) / TICK_RATE,
      nz = z + (w[1] * EDGE_SLIP) / TICK_RATE,
      h = HEIGHT[stance] ?? HEIGHT[0];
    // At rest, held where the next slip would come straight back.
    const back = rest && way(nx, y, nz, true);
    if (Array.isArray(back) && back[0] * w[0] + back[1] * w[1] < 0) return STANDS;
    if (near(nx, nz).some((b) => touches(b, nx, y + SKIN, nz, h) && !touches(b, x, y, z, h))) return STANDS;
    return [w[0] * EDGE_SLIP, w[1] * EDGE_SLIP];
  };
}
export function bodyInput(pose: Pose): BodyState {
  const sin = Math.sin(pose.yaw),
    cos = Math.cos(pose.yaw),
    [vx, vy, vz] = pose.vel;
  const swim = poseSwim(pose),
    afloat = !!swim;
  return {
    swim,
    stance: (STANCES[pose.stance] ?? "stand") as Stance,
    grounded: !!(pose.flags & FLAGS.grounded) || afloat,
    rising: vy > 0.5,
    sprinting: !!(pose.flags & FLAGS.sprinting),
    yaw: pose.yaw,
    hips: pose.hips,
    pitch: pose.pitch,
    ads: !!(pose.flags & FLAGS.ads),
    traverse: pose.climb && { clip: TRAVERSAL_CLIPS[pose.climb.kind], heading: pose.climb.heading, time: pose.climb.t },
    pushing: !!(pose.flags & FLAGS.pushing),
    forward: -sin * vx - cos * vz,
    right: cos * vx - sin * vz,
    late: pose.late,
    weapon: pose.weapon,
    fit: pose.fit ?? 0,
    reloading: !!(pose.flags & FLAGS.reloading),
    emptyReload: !!(pose.flags & FLAGS.empty),
    dead: !!(pose.flags & FLAGS.dead),
    swimPosture: pose.swim,
    swimPitch: pose.swimPitch,
  };
}

/** Range.bodies online: how far a shot runs before a body as judged where drawn, the others' by `cast` (bodyCast); another's shot
 *  stops at the player's own soldier `own`, by `meets`, too while it is posed, in either view: in first person a near shot at the
 *  watcher then lands at once, and the watcher sees it. */
export function rangeBodies(
  cast: (p: readonly number[], u: readonly number[], max: number, skip: number) => number,
  seatOf: (who: string) => number,
  own: THREE.Object3D,
  meets: NonNullable<OtherBody["meets"]>,
) {
  const at = [0, 0, 0];
  return (p: readonly number[], u: readonly number[], max: number, who: string) => {
    const best = cast(p, u, max, who === OWN ? -1 : seatOf(who));
    if (who === OWN || !own.visible || !bodyNear(p, u, own.position.toArray(at), best)) return best;
    return Math.min(best, meets(p, u, best));
  };
}

/** How far the round p + u·s runs before it strikes `o`'s body, or `best` when that is nearer, it passes the body,
 *  or the body is seat `skip`'s: a shooter's own body is never a target of their shot. */
function castBody(
  o: { seat: number; at?: readonly number[] | null; body: Pick<OtherBody, "meets"> },
  p: readonly number[],
  u: readonly number[],
  best: number,
  skip: number,
): number {
  if (!o.at || o.seat === skip || !o.body.meets || !bodyNear(p, u, o.at, best)) return best;
  return Math.min(best, o.body.meets(p, u, best));
}

/** Whether the ray p + u·s passes within BODY_HIT of the middle of a body standing at `at`, short of `best` m: only then is
 *  its shape looked at. */
function bodyNear(p: readonly number[], u: readonly number[], at: readonly number[], best: number): boolean {
  const wx = at[0] - p[0],
    wy = at[1] + BODY_MIDDLE - p[1],
    wz = at[2] - p[2],
    s = wx * u[0] + wy * u[1] + wz * u[2];
  return s >= -BODY_HIT && s - BODY_HIT <= best && wx * wx + wy * wy + wz * wz - s * s <= BODY_HIT * BODY_HIT;
}

/** A body at most this far from the point `BODY_MIDDLE` above its feet, in any stance or lean (metres). */
const BODY_REACH = 3,
  BODY_MIDDLE = 0.9;
/** Every part of a body lies within this of its middle, m: the furthest judged shape reaches 1.71 m off it. */
const BODY_HIT = 1.8;
/** Lets the renderer skip a body's skinned meshes when off screen: each gets a sphere about the body that no pose leaves,
 *  in place of the bind pose's bounds, which a moving skeleton walks out of. */
function cullAsBody(root: THREE.Object3D) {
  root.updateWorldMatrix(true, true);
  const middle = new THREE.Vector3(0, BODY_MIDDLE, 0).applyMatrix4(root.matrixWorld);
  root.traverse((n) => {
    const m = n as THREE.SkinnedMesh;
    if (!m.isSkinnedMesh) return;
    m.boundingSphere = new THREE.Sphere(
      middle.clone().applyMatrix4(m.matrixWorld.clone().invert()),
      BODY_REACH / m.matrixWorld.getMaxScaleOnAxis(),
    );
    m.frustumCulled = true;
  });
}

/** Joins the gun shown in a holder (armoury show or showOther: its visible child) as a carried gun (mergeGun), with
 *  what moves apart from the rest: the magazines in a reload and the fore end. */
export function joinShown(
  holder: THREE.Object3D,
  sockets: { mags: readonly { part: THREE.Object3D }[]; fore: THREE.Object3D | null },
): void {
  const gun = holder.children.find((c) => c.visible)!;
  mergeGun(gun, [...sockets.mags.flatMap((m) => [m.part, m.part.parent]), sockets.fore]);
}

const gunMerges = new Map<string, THREE.BufferGeometry | null>();
/** Draws a carried gun's parts as one mesh per material under each node that moves on its own (`moving`, and `gun`):
 *  a few draws a pass, not one a part. The parts stay in place, left out of every pass, for look-ups by name. Once a gun. */
function mergeGun(gun: THREE.Object3D, moving: readonly (THREE.Object3D | null | undefined)[]): void {
  if (gun.userData.merged) return;
  gun.userData.merged = true;
  gun.updateMatrixWorld(true);
  const anchors = new Set<THREE.Object3D>([gun, ...moving.filter((o): o is THREE.Object3D => !!o)]);
  const groups = new Map<
    string,
    { anchor: THREE.Object3D; source: THREE.Mesh; pieces: THREE.Mesh[]; local: THREE.Matrix4[] }
  >();
  // The parts shown now, less the fittings (`fit:`, armoury fitTo), which are shown, hidden and swapped on their own.
  const visit = (o: THREE.Object3D) => {
    if (o.visible && !o.name.startsWith("fit:")) {
      take(o);
      o.children.forEach(visit);
    }
  };
  const take = (o: THREE.Object3D) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || (m as THREE.SkinnedMesh).isSkinnedMesh || Array.isArray(m.material) || m.morphTargetInfluences)
      return;
    // Within its anchor from local matrices only, so every body's copy of a gun comes to the same numbers.
    const local = m.matrix.clone();
    let anchor: THREE.Object3D = m;
    while (!anchors.has(anchor)) {
      anchor = anchor.parent!;
      if (!anchors.has(anchor)) local.premultiply(anchor.matrix);
    }
    if (anchor === m) local.identity();
    if (local.determinant() <= 0) return;
    const layout = Object.entries(m.geometry.attributes)
      .map(([n, a]) => `${n}:${a.itemSize}:${a.array.constructor.name}:${a.normalized}`)
      .sort();
    const key = [
      anchor.id,
      m.material.uuid,
      m.castShadow,
      m.receiveShadow,
      m.layers.mask,
      m.renderOrder,
      m.frustumCulled,
      !!m.geometry.index,
      ...layout,
    ].join("|");
    const group = groups.get(key) ?? { anchor, source: m, pieces: [], local: [] };
    group.pieces.push(m);
    group.local.push(local);
    groups.set(key, group);
  };
  visit(gun);
  for (const { anchor, source, pieces, local } of groups.values()) {
    if (pieces.length < 2) continue;
    const key = pieces.map((p, i) => `${p.geometry.uuid}:${local[i].elements.join(",")}`).join(";");
    if (!gunMerges.has(key))
      gunMerges.set(key, mergeGeometries(pieces.map((p, i) => p.geometry.clone().applyMatrix4(local[i]))));
    const geometry = gunMerges.get(key);
    if (!geometry) continue;
    const mesh = new THREE.Mesh(geometry, source.material);
    mesh.name = `merged:${(source.material as THREE.Material).name}`;
    mesh.castShadow = source.castShadow;
    mesh.receiveShadow = source.receiveShadow;
    mesh.layers.mask = source.layers.mask;
    mesh.renderOrder = source.renderOrder;
    mesh.frustumCulled = source.frustumCulled;
    anchor.add(mesh);
    for (const p of pieces) p.layers.disableAll();
  }
}

const UP = new THREE.Vector3(0, 1, 0),
  slopeUp = new THREE.Vector3();
/** On bare land a lying body is laid along the slope (`along`, the tilt to ease to) and the land is returned for its
 *  feet (Locomotion.land): null on level ground, which keeps to the flat rules it was tuned on, or off the land. */
export function slopeUnder(
  ground: World["ground"],
  x: number,
  z: number,
  onLand: boolean,
  lying: boolean,
  along: THREE.Quaternion,
): ((x: number, z: number) => number) | null {
  const [slopeX, slopeZ] = onLand && ground ? terrainSlope(ground, x, z) : [0, 0];
  if (onLand && lying) along.setFromUnitVectors(UP, slopeUp.set(-slopeX, 1, -slopeZ).normalize());
  else along.identity();
  return onLand && ground && Math.hypot(slopeX, slopeZ) > 0.02 ? ground : null;
}

/** The land another player's drawn body stands on (null: the flat rules) and the lean it eases to (`along`), as the
 *  player's own body has them; a dead body lies along the land, its legs the death clip's, never stood on it. */
function othersGround(
  ground: World["ground"],
  [x, y, z]: readonly number[],
  input: Pick<BodyState, "grounded" | "traverse" | "dead">,
  along: THREE.Quaternion,
): ((x: number, z: number) => number) | null {
  const onLand = input.grounded && !input.traverse && !paved(x, z) && onBareLand(y, ground?.(x, z), BLENDED_LAND);
  const land = slopeUnder(ground, x, z, onLand, input.dead, along);
  return input.dead ? null : land;
}

const JUMP = 2;
/** How far a drawn body's lean goes toward its target this frame: all the way where it is first drawn or its place
 *  jumps (`from` null, or more than JUMP m off: the death cam handing back, a new match), eased while it moves on. */
function leanEase(from: readonly number[] | null, to: readonly number[], dt: number): number {
  return !from || Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) > JUMP ? 1 : Math.min(1, dt * 8);
}

export interface LifeState {
  died: boolean;
  deadYaw: number | null;
  replayed: boolean;
}
/** A drawn body's life this frame. The dead keep facing the way they fell (the record's yaw still follows the owner's
 *  mouse). A death cam draws a body already down alive again from its history: its fall and facing are kept (`forget`
 *  false), and where the live draw comes back it lies at once (`settle`) rather than falling a second time. */
/** Whether a living body is drawn at a place or moment it did not come to by itself: placed (`placed` the tick it was, `seen` the last
 *  one drawn), or the draw gone to or from a replay, whose clock is another. Its turn step and stride do not carry over. */
export const cutTo = (
  s: Pick<LifeState, "replayed">,
  seen: number | undefined,
  placed: number | undefined,
  replay: boolean,
) => s.replayed !== replay || placed !== seen;
export function lifeStep(
  s: LifeState,
  dead: boolean,
  yaw: number,
  replay: boolean,
): { yaw: number; revived: boolean; forget: boolean; settle: boolean } {
  // Alive on the live draw ends the last death, whether its revive was seen live or inside a replay.
  const revived = s.died && !dead,
    forget = !dead && !replay && s.deadYaw !== null,
    settle = s.replayed && !replay && dead;
  if (forget) s.deadYaw = null;
  if (dead) yaw = s.deadYaw ??= yaw;
  s.died = dead;
  s.replayed = replay;
  return { yaw, revived, forget, settle };
}

/** Another player's reload as drawn: seconds since it was first drawn (`at`, -1 for none) and the share done at
 *  `length`, the gun's as fitted for the reload the record names: the record says one is under way, not how far. */
export function othersReload(
  at: number,
  input: Pick<BodyState, "dead" | "reloading" | "emptyReload">,
  dt: number,
  length: (empty: boolean) => number,
) {
  const t = !input.dead && input.reloading ? Math.max(0, at) + dt : -1;
  return { at: t, share: t < 0 ? -1 : Math.min(1, t / length(input.emptyReload)) };
}

/** Another player's gun as play arms it, for sceneBodies: its weapon's third-person model in a copy of the mounted
 *  pistol, or the full model with the fit drawn on it and its support hand. */
export function othersArm(o: {
  pistol: THREE.Object3D;
  armoury: Armoury;
  modelOf: (id: string | undefined) => { file: string };
  seenOf: (id: string | undefined, file: string) => string;
  fitOf: (id: string | undefined, f: number, again: () => void) => Fit | undefined;
  defOf: (weapon: number, f: number) => WeaponDef;
}): Parameters<typeof sceneBodies>[4] {
  const { pistol, armoury, modelOf, seenOf } = o;
  return (root, weapon, f, again) => {
    const hand = root.getObjectByName("hand_r"),
      grip = hand ? onBone(root, hand) : root;
    let holder = grip.getObjectByName("others:gun");
    if (!holder) {
      holder = pistol.clone(false);
      holder.name = "others:gun";
      grip.add(holder);
    }
    // A gun with a fitting drawn on it: the slimmed models carry none, so it is the full model with them, in a holder of its own.
    const id = WEAPONS[weapon]?.id,
      prepared = o.fitOf(id, f, again),
      braced = prepared?.layers?.support ? prepared : undefined;
    const drawn = othersDrawn(f, prepared);
    let fitted = grip.getObjectByName("others:fitted") ?? null;
    if (drawn && !fitted) {
      fitted = pistol.clone();
      fitted.name = "others:fitted";
      grip.add(fitted);
    }
    const full = !!drawn && !!fitted;
    holder.visible = !full;
    if (fitted) fitted.visible = full;
    const model = modelOf(id),
      sockets = full
        ? armoury.show(fitted!, seenOf(id, model.file), drawn!)
        : armoury.showOther(holder, seenOf(id, model.file));
    if (full) lighten(fitted!);
    joinShown(full ? fitted! : holder, sockets);
    const def = o.defOf(weapon, f),
      tactical = reloadLength(def, false),
      fromEmpty = reloadLength(def, true);
    return {
      gun: full ? fitted! : holder,
      muzzle: sockets.muzzle,
      fore: sockets.fore,
      reloadTime: (empty) => (empty ? fromEmpty : tactical),
      reload: (progress: number, empty: boolean) =>
        reloadMove(sockets, progress, empty) ? sockets.mags[0].part : null,
      support: full && braced ? { sockets, fit: braced } : undefined,
    };
  };
}

export function sceneBodies(
  scene: THREE.Scene,
  bare: THREE.Object3D,
  clips: Clips,
  sim: JudgeSim,
  arm: (
    root: THREE.Object3D,
    weapon: number,
    fit: number,
    again: () => void,
  ) => {
    gun: THREE.Object3D;
    muzzle: THREE.Object3D;
    fore: THREE.Object3D | null;
    reload: ((progress: number, empty: boolean) => THREE.Object3D | null) | null;
    reloadTime: (empty: boolean) => number;
    /** The shown gun and its prepared fit, for a fitted support hand; `again` arms the body anew once a fit still loading
     *  is ready, if it still holds that gun and fit, after any reload under way. */
    support?: { sockets: Sockets; fit: Fit };
  },
  fire: (
    seat: number,
    eye: THREE.Vector3,
    dir: THREE.Vector3,
    muzzle: THREE.Vector3,
    weapon: number,
    fit: number,
    view: { hit: THREE.Vector3 | null; kill: boolean; arrive?: number } | null,
    marks: boolean,
    moving: THREE.Vector3,
    /** The `muzzle` node of the gun on its body (spentCase.ts casePort); null seen from its eye, its body hidden. */
    barrel: THREE.Object3D | null,
  ) => void,
  boxes: readonly Box[],
  gait: (pose: Pose) => number,
  ground?: World["ground"],
  stepped?: (seat: number, at: readonly [number, number, number], loud: number, how: Fall, reach: number) => void,
  /** The clips their hands draw the gun by after a swim (Locomotion.bindShore). */
  shore?: Parameters<Locomotion["bindShore"]>[0],
): (seat: number) => SceneBody {
  return (seat) => {
    const root = SkeletonUtils.clone(bare);
    root.name = `others:${seat}`;
    root.traverse((n) => {
      n.castShadow = n.receiveShadow = true;
    });
    hideBones(root);
    scene.add(root);
    cullAsBody(root);
    const body = new Locomotion(root, clips);
    if (shore) body.bindShore(shore);
    let armDt = 0;
    // Rounds shot() played on this body since its last pose: the count in the pose also moves for rounds never played.
    let played = 0;
    const judged = (root.userData.judged = judgedBody(sim));
    const continuity = new ArmContinuity(root);
    const support = fittedSupport(root);
    let elapsed = 0,
      share = -1,
      emptyReload = false;
    let neck: THREE.Object3D | null = null,
      head: THREE.Object3D | null = null;
    const nv = new THREE.Vector3(),
      hv = new THREE.Vector3(),
      na = [0, 0, 0],
      ha = [0, 0, 0];
    let weapon = -1,
      fit = -1,
      muzzle: THREE.Object3D = root,
      gun: THREE.Object3D | null = null,
      reload: ReturnType<typeof arm>["reload"] = null,
      reloadTime: ReturnType<typeof arm>["reloadTime"] = () => 1,
      reloaded = -1;
    let hit: Impact | undefined, fatal: Impact | undefined;
    const life: LifeState = { died: false, deadYaw: null, replayed: false };
    const along = new THREE.Quaternion();
    const placed = [0, 0, 0];
    let seen = false,
      placedSeen: number | undefined;
    const feet = new Feet();
    // A fit ready for the gun held, owed until no reload is under way; the last gun and fit whose bind threw, said once.
    let rearm = false,
      refused = "";
    const armed = (w: number, f: number, reloading: boolean) => {
      if (w === weapon && f === fit && !(rearm && !reloading)) return;
      rearm = false;
      let fitted;
      body.releaseHeld();
      support.release();
      ({
        gun,
        muzzle,
        fore: body.fore,
        reload,
        reloadTime,
        support: fitted,
      } = arm(root, w, f, () => {
        if (w === weapon && f === fit) rearm = true;
      }));
      try {
        if (fitted) support.bind(fitted.sockets, fitted.fit);
      } catch (e) {
        weapon = fit = -1;
        if (refused !== `${w}:${f}`) {
          refused = `${w}:${f}`;
          queueMicrotask(() => {
            throw e;
          });
        }
        return;
      }
      weapon = w;
      fit = f;
    };
    const move = (dt: number, pose: Pose, replay = false) => {
      const input = { ...bodyInput(pose), gait: gait(pose) };
      elapsed = dt;
      continuity.restore();
      support.restore();
      armed(input.weapon, input.fit, input.reloading);
      support.unpark();
      // Back in sight, or a cut to another time: neither the kick left nor the rounds played before are this moment's.
      if (!root.parent || replay !== life.replayed) {
        body.stopKick();
        played = 0;
        reloaded = -1;
      }
      root.position.set(...pose.pos);
      // The pose drawn, for the hit shapes overlay (hitShapes.ts othersShapes).
      root.userData.pose = pose;
      // Keep the final pose until the placement changes. Only a death
      // witnessed alive has a starting pose. Late joins skip old deaths.
      if (input.dead && !root.userData.drawn) {
        scene.remove(root);
        return;
      }
      const cut = !input.dead && cutTo(life, placedSeen, pose.placed, replay);
      const step = lifeStep(life, input.dead, input.yaw, replay);
      if (step.forget) fatal = hit = undefined;
      if (step.revived) {
        continuity.reset();
        support.reset();
        body.restart();
        judged.reset();
      } else if (cut) body.restart();
      input.yaw = step.yaw;
      input.hit = hit;
      input.fatal = fatal;
      hit = undefined;
      if (!root.parent) {
        scene.add(root);
        body.restart();
        seen = false;
        feet.reset();
        judged.reset();
      }
      // The dead have no judged body: a falling one keeps its last.
      if (!input.dead) judged.step(dt, pose);
      // A placing or a rescue moved the body: no landing from the jump in place.
      if (pose.placed !== placedSeen) {
        placedSeen = pose.placed;
        feet.reset();
      }
      if (replay || input.dead) feet.reset();
      else {
        // The feet follow the record's grounded, as the player's own follow the rules: the drawn input counts a body afloat as grounded.
        const loud = feet.tick(
          {
            y: pose.pos[1],
            vx: pose.vel[0],
            vy: pose.vel[1],
            vz: pose.vel[2],
            stance: input.stance,
            grounded: !!(pose.flags & FLAGS.grounded),
            traverse: input.traverse,
            gait: input.gait,
          },
          dt,
        );
        if (loud > 0) stepped?.(seat, pose.pos, loud, feet.landed ? "land" : "step", feet.reach);
      }
      body.land = othersGround(ground, pose.pos, input, along);
      body.tilt.slerp(along, step.settle ? 1 : leanEase(seen ? placed : null, pose.pos, dt));
      [placed[0], placed[1], placed[2]] = pose.pos;
      seen = true;
      // Its hands join a reload where it is by now, already under way as a replay opens or the body comes back in sight.
      if (reloaded < 0 && pose.reloadFor) reloaded = Math.max(0, pose.reloadFor - dt);
      ({ at: reloaded, share } = othersReload(reloaded, input, dt, reloadTime));
      emptyReload = input.emptyReload;
      body.handTo = reload?.(share, emptyReload) ?? null;
      const firing = played > 0;
      played = 0;
      armDt = body.shoreStep(
        dt,
        !!input.swim,
        !!(input.dead || input.reloading || input.ads || input.traverse || firing),
      );
      const elapsedPose = step.settle ? 30 : dt;
      const clip = body.update(elapsedPose, input);
      root.userData.drawn = {
        clip,
        climbing: !!input.traverse,
        grounded: input.grounded,
        ct: input.traverse?.time ?? null,
        speed: Math.hypot(input.forward, input.right),
      };
    };
    // The arms as the player's own body has them: the gun swung onto the aim, then the support hand put on it.
    const holding = (pose: Pose) => {
      if (!root.parent) return;
      if (gun) body.aimArms(gun, pose.yaw, pose.pitch);
      body.support();
      support.apply(elapsed, share, emptyReload, body.fullBody ? 0 : body.weaponUp);
      continuity.apply(armDt);
    };
    const arms = (pose: Pose) => {
      holding(pose);
      if (root.parent) body.takeKick();
    };
    return {
      impact(event, killed) {
        if (killed) fatal = event;
        else hit = event;
      },
      move,
      arms,
      pose(dt, pose, replay) {
        move(dt, pose, replay);
        arms(pose);
      },
      hide(pose, dt = 0) {
        if (!(pose.flags & FLAGS.dead)) judged.step(dt, pose);
        armed(pose.weapon, pose.fit ?? 0, !!(pose.flags & FLAGS.reloading));
        support.park();
        life.replayed = true;
        scene.remove(root);
        seen = false;
      },
      shot(pose, view, marks = true) {
        // Along the shot itself: a bot's miss turns its shots, not its view.
        const [yaw, pitch] = pose.shot ?? [pose.yaw, pose.pitch];
        const dir = new THREE.Vector3(
          -Math.sin(yaw) * Math.cos(pitch),
          Math.sin(pitch),
          -Math.cos(yaw) * Math.cos(pitch),
        );
        root.updateMatrixWorld(true);
        // The rules' round leaves the eye.
        const eye = new THREE.Vector3(...eyesAmong(boxes)(pose, pose.yaw));
        // Seen from its own eye with no gun drawn, a shot from the hidden muzzle would flash just under the view: no flash,
        // and its streak starts low right of the view, where a held gun's muzzle would be.
        if (view) {
          const shape = view.kill && view.victim?.shape?.();
          const hit = shape ? fatalMark(eye.toArray(), dir.toArray(), shape, view.moved) : null;
          const from = eye
            .clone()
            .addScaledVector(dir, 0.6)
            .add(new THREE.Vector3(Math.cos(pose.yaw) * 0.13, -0.11, -Math.sin(pose.yaw) * 0.13));
          fire(
            seat,
            eye,
            dir,
            from,
            pose.weapon,
            pose.fit ?? 0,
            { hit: hit && new THREE.Vector3(...hit), kill: view.kill, arrive: view.arrive },
            marks,
            new THREE.Vector3(...pose.vel),
            null,
          );
          return;
        }
        body.kick.shot(WEAPONS[pose.weapon]?.id, !!(pose.flags & FLAGS.ads), pose.round ?? pose.shots);
        played++;
        const at = muzzle.getWorldPosition(new THREE.Vector3());
        fire(seat, eye, dir, at, pose.weapon, pose.fit ?? 0, null, marks, new THREE.Vector3(...pose.vel), muzzle);
      },
      shape: () => {
        const rows = judged.rows();
        if (!rows.length)
          return { chains: [], chest: [root.position.x, root.position.y + BODY_MIDDLE, root.position.z] };
        const mid = (k: number) => [0, 1, 2].map((i) => (rows[k][i] + rows[k][i + 3]) / 2),
          [a, b] = [mid(1), mid(2)];
        return {
          chains: rows.map((q) => ({ joints: [q.slice(0, 3), q.slice(3, 6)], r: q[6], zone: q[7] })),
          chest: a.map((x, i) => (x + b[i]) / 2),
        };
      },
      meets: judged.meets,
      headTop: (out) => {
        if (!neck) {
          neck = root.getObjectByName("neck_01") ?? null;
          head = root.getObjectByName("head") ?? null;
        }
        if (!neck || !head) return false;
        headTop(neck.getWorldPosition(nv).toArray(na), head.getWorldPosition(hv).toArray(ha), out);
        return true;
      },
      remove() {
        support.release();
        scene.remove(root);
      },
    };
  };
}

/** The link `open` makes; refused once `quit` has gone, one that opens after closed unused. */
export async function linkUntil(quit: AbortSignal, open: () => Promise<Link>): Promise<Link> {
  if (quit.aborted) throw new Error("the page was left");
  const link = await open();
  if (!quit.aborted) return link;
  link.close(1000);
  throw new Error("the page was left");
}

/** The session `join` makes, or none once `quit` has gone; one joined, or still joining, as it goes is left. */
export function joinUntil<T extends Pick<OnlineGame, "dispose">>(
  quit: AbortSignal,
  join: () => Promise<T>,
): Promise<T> | null {
  if (quit.aborted) return null;
  const starting = join();
  quit.addEventListener(
    "abort",
    () =>
      void starting.then(
        (s) => s.dispose(),
        () => {},
      ),
    { once: true },
  );
  return starting;
}

/** Connects to the match server and starts online play on an instance of its own from `make`. Call once everything
 *  `pieces` reaches exists: its timer samples input from the start. */
export async function startOnline(
  make: () => Promise<SimExports>,
  world: World,
  pieces: Pick<
    GameHost,
    "sample" | "tick" | "body" | "start" | "rejoined" | "acted" | "died" | "cut" | "drawn" | "hurt" | "hit" | "moved"
  >,
  quit: AbortSignal,
): Promise<OnlineGame> {
  const bounded = edged(world);
  const instance = async () => {
    const sim = await make();
    loadChecked(sim, bounded);
    return sim;
  };
  // Chosen again on every rejoin; a session keeps the link it started with.
  const connect = () => linkUntil(quit, () => instance().then(contractLink));
  // The instance first: a link opened for an instance that then failed would be left open.
  const sim = await instance(),
    first = await connect().catch((e: Error) => e);
  return new OnlineGame(
    {
      ...pieces,
      instance,
      edgeSlip: edgeSlip(world),
      now: () => performance.now(),
      hidden: () => document.hidden,
      every: (ms, fn) => workerEvery(ms, fn),
    },
    connect,
    first,
    sim,
  );
}
