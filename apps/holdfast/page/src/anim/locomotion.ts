import { CrouchPivot } from "./crouchPivot.ts";
import { SwimDraw, shoreArmTime, shoreHidden, type Transfer } from "./swimDraw.ts";
import { EquipMotion } from "./equipMotion.ts";
import { SwimCycle, type SwimDisplay } from "./swimCycle.ts";
import { DressedSupport } from "./dressedSupport.ts";
import { deathClip, swimClip, hitClip, type Impact, type Swimming } from "./bodyModes.ts";
import * as THREE from "three/webgpu";
import { ClimbArm, PushPalm } from "./climbArm.ts";
import { quickChains } from "./chain.ts";
import { SPEED, TICK } from "../sim/numbers.ts";
import { RIFLE_GRIP } from "./rifleGrip.ts";
import { RIFLE_FIT } from "./rifleFit.ts";
import { BodyKick } from "./bodyKick.ts";
import type { Stance } from "../sim/types.ts";

export interface LocomotionInput extends SwimDisplay {
  swim?: Swimming;
  dead?: boolean;
  fatal?: Impact;
  hit?: Impact;
  stance: Stance;
  grounded: boolean;
  /** Moving upward: tells a jump from walking off a ledge. */
  rising: boolean;
  sprinting: boolean;
  /** Where the player aims, radians; 0 looks down -z and it grows turning left. */
  yaw: number;
  /** Looking up is positive, radians. */
  pitch: number;
  /** Aiming down the sights. */
  ads: boolean;
  /** A climb or vault in progress: its clip, the way the body faces through it, and its time at the moment drawn, at
   *  which the clip is shown every frame (not started there and run on), for the player's own body and others' alike. */
  traverse: { clip: string; heading: number; time: number; ledge?: number; palm?: THREE.Vector3 | null } | null;
  /** Seconds the moment drawn is past the tick where the climb drawn began, or where it ended once ended: on the frame
   *  that first draws either, that much of the frame (at most) is drawn in the new state, so its fades start at that tick
   *  and not at whichever frame first saw it. */
  late?: number;
  /** A movement key is held. */
  pushing: boolean;
  /** Velocity in the character's own frame, m/s. */
  forward: number;
  right: number;
  /** Equivalent forward speed on level ground (m/s) from the movement rules, for walk versus jog only. */
  gait?: number;
  /** Another player's hips as the rules turn them, in place of the body's own turning, for the moment drawn (between ticks
   *  too): the way they face, radians as `yaw`; the turn step under way (1 left, -1 right, 0 none); and the ticks it has run. */
  hips?: { facing: number; step: number; ticks: number };
}

const DIRS = ["F", "FR", "R", "BR", "B", "BL", "L", "FL"];
const P = "MM_Common_";
const FADE = 0.12;
// Ground speed each clip's planted foot implies, per direction in DIRS order.
// Sideways and backward steps are shorter than forward ones, so playback is scaled per clip or the feet slide.
const CLIP_SPEED = {
  walk: [2.45, 2.46, 2.11, 2.18, 2.15, 2.16, 2.16, 2.46],
  jog: [4.22, 4.23, 3.46, 3.63, 3.59, 3.53, 3.62, 4.26],
  sprint: [6.38, 6.38, 4.1, 3.6, 3.59, 3.57, 3.13, 6.38],
  crouch: [1.42, 1.43, 1.39, 1.4, 1.38, 1.45, 1.4, 1.43],
  crouchFast: [2.22, 1.91, 2.51, 1.82, 1.96, 1.82, 2.23, 1.84],
};
// The take-off clips hold a whole hop (push, tuck, reach for the ground); they open with a wind-up the game has no time for.
const TAKEOFF_START = 0.14;
const STANCE_NAME: Record<Stance, string> = { stand: "Stand", crouch: "Crouch" };
// The torso is tilted over these bones after the clip is applied.
const LEAN_BONES = ["spine_01", "spine_03", "spine_05"];
// The middle of the soldier's head in the head bone's frame (its skin's bounds).
const HEAD_MIDDLE: readonly [number, number, number] = [8.69, -1.06, 0];
/** The kick in the body: radians of lean for each mm the gun is held back and jolted back, the neck's share given back,
 *  and metres the gun hand rises with each degree of muzzle; radians of lean and of turn for each mm
 *  the shoulder gives. KICK_TURN: the most an arm's joint turns for each mm of push; ARM_TURN: in all, radians a second. */
const KICK_LEAN = 0.002,
  KICK_JOLT = 0.00059,
  KICK_NECK = 0.6,
  KICK_RISE = 0.0008,
  GIVE_LEAN = 0.0009,
  GIVE_TURN = 0.005,
  KICK_TURN = 0.0097,
  ARM_TURN = 14.7,
  DEG = Math.PI / 180;
const _kRight = new THREE.Vector3(),
  _kGoal = new THREE.Vector3(),
  _kTurn = new THREE.Quaternion(),
  _kHand = new THREE.Quaternion(),
  _kWas = new THREE.Vector3(),
  _kFaced = new THREE.Quaternion(),
  _kHold = new THREE.Matrix4();
const NECK_BONES = ["neck_01", "neck_02", "head"];
// Standing still, the feet stay planted and the torso follows the aim; past the limit a 90° turn clip steps the feet round.
// Each clip starts and ends on the idle pose. [turning left, turning right].
const TURN = { clips: ["Stand_Turn_L_90", "Stand_Turn_R_90"], limit: 1.0, scale: 1.8 };
// Aim poses: the body bent to aim 90° up and down, as offsets from the centre pose.
const AIM = { centre: "AO_C_C", up: "AO_C_U", down: "AO_C_D" };
// The gait clips carry a rifle hold; the arms are overridden with the held weapon's own pose for the stance.
const ARM_ROOTS = ["clavicle_l", "clavicle_r"];
// A hold also brings its own back, neck and head, laid over the gait as its difference from the body it was made on, so
// the gait's sway stays.
const HOLD_BODY = ["spine_01", "spine_02", "spine_03", "spine_04", "spine_05", "neck_01", "neck_02", "head"];
const HOLD_BASE = { stand: "Pistol_Hold_Base_Stand", crouch: "Pistol_Hold_Base_Crouch" };
// A gun whose own pack's third-person arms are made, by the gun model the fore point is on: both arms to the
// fingertips as that pack holds its gun, which hangs on the gun hand as the pack hangs it.
const PACK_HOLD: Record<string, Record<"stand" | "crouch", readonly [hip: string, ads: string]>> = {
  infima_rifle: {
    stand: ["Rifle_Hold_Stand_Hip", "Rifle_Hold_Stand_ADS"],
    crouch: ["Rifle_Hold_Crouch_Hip", "Rifle_Hold_Crouch_ADS"],
  },
};
/** The arms of a rifle whose pack brings no hold of its own. */
const RIFLE_POSE: Record<Stance, [hip: string, ads: string]> = {
  stand: ["MM_Rifle_Pose_Hip", "MM_Rifle_Pose_ADS"],
  crouch: ["MM_Rifle_Pose_Crouch_Hip", "MM_Rifle_Pose_Crouch_ADS"],
};
const UP = new THREE.Vector3(0, 1, 0);
// How far the middle of the palm lies under the glove's surface, metres.
const PALM_DEPTH = 0.012;
// Least distance between the centre lines of two legs: thigh to thigh, thigh to shin, shin to shin.
const LEG_GAP = [0.13, 0.12, 0.1];
// Scratch objects run every frame without garbage: each prefix belongs to one function (_n nearest, _u update, _s smooth,
// _f footing, _h reach, _w swing, _p part, _g support, _a face, _b bend) and is never held past it.
const v3 = () => new THREE.Vector3(),
  q4 = () => new THREE.Quaternion();
const NO_EULER = () => {};
const _nD1 = v3(),
  _nD2 = v3(),
  _nR = v3();
const _lFrom = v3(),
  _lAxis = v3();
const _u1 = v3(),
  _u2 = v3(),
  _u3 = v3(),
  _u4 = v3(),
  _uQ1 = q4(),
  _uQ2 = q4(),
  _uQ3 = q4();
const _uWas = [q4(), q4()],
  _uAt = [v3(), v3()],
  _uTurn = [q4(), q4()];
const _sParent = q4(),
  _sQ = q4(),
  _sT = q4(),
  _sP = v3(),
  _sP2 = v3();
const _fT = [v3(), v3()],
  _fP = v3(),
  _feet: { bone: THREE.Object3D; clear: number }[][] = [];
const _hA = v3(),
  _hB = v3(),
  _hC = v3(),
  _hTo = v3(),
  _hPole = v3(),
  _hKnee = v3(),
  _hFrom = v3(),
  _hWas = v3(),
  _hNow = v3();
const _wA = v3(),
  _wB = v3(),
  _wTurn = q4(),
  _wQ1 = q4(),
  _wQ2 = q4();
const _pL = [v3(), v3(), v3(), v3(), v3()],
  _pR = [v3(), v3(), v3(), v3(), v3()],
  _pX = v3(),
  _pY = v3(),
  _pA = v3(),
  _pB = v3();
const _pAway = v3(),
  _pReach = v3(),
  _pAxis = v3(),
  _pTurn = q4(),
  _pQ1 = q4(),
  _pQ2 = q4();
const _climbEuler = new THREE.Euler();
const _gAt = v3(),
  _gOut = v3(),
  _gPalm = v3(),
  _gT = v3(),
  _gShoulder = v3(),
  _gElbow = v3(),
  _gFar = v3(),
  _gNear = v3(),
  _gOn = v3();
const _gQ1 = q4(),
  _gQ2 = q4(),
  _gQ3 = q4();
const _swQ = q4();
/** The turn that swings a barrel toward the line, no further than arms can reasonably swing, and less far down, where
 *  the chest is in the way: past that the pose is left looking natural, a little off the aim. */
function swing(barrel: THREE.Vector3, line: THREE.Vector3, lock: number, out: THREE.Quaternion): THREE.Quaternion {
  // The reach eases between the two over SWING_EASE of height: switched at once, a barrel off to the side jumped as the line crossed it.
  const most = 0.5 + 0.3 * Math.max(0, Math.min(1, (line.y - barrel.y) / SWING_EASE));
  return out
    .identity()
    .slerp(_swQ.setFromUnitVectors(barrel, line), lock * Math.min(1, most / Math.max(1e-3, barrel.angleTo(line))));
}
const SWING_EASE = 0.1;
const _mRoll = q4(),
  _mBarrel = v3(),
  _mLine = v3(),
  _mPivot = v3(),
  _mAt = v3(),
  _mTurn = q4(),
  _mParent = q4(),
  _mSupport = q4(),
  _mQ = q4(),
  _mQ2 = q4();
const _aF = v3(),
  _aQ = q4(),
  _bStep = q4(),
  _bParent = q4(),
  _bT = q4();

/** The closest points of two line segments, written to x and y. */
function nearest(
  p1: THREE.Vector3,
  q1: THREE.Vector3,
  p2: THREE.Vector3,
  q2: THREE.Vector3,
  x: THREE.Vector3,
  y: THREE.Vector3,
): void {
  const d1 = _nD1.subVectors(q1, p1),
    d2 = _nD2.subVectors(q2, p2),
    r = _nR.subVectors(p1, p2);
  const a = d1.dot(d1),
    e = d2.dot(d2),
    f = d2.dot(r),
    c = d1.dot(r),
    b = d1.dot(d2),
    den = a * e - b * b;
  let s = den > 1e-9 ? Math.max(0, Math.min(1, (b * f - c * e) / den)) : 0;
  const t = Math.max(0, Math.min(1, e > 1e-9 ? (b * s + f) / e : 0));
  s = Math.max(0, Math.min(1, a > 1e-9 ? (b * t - c) / a : 0));
  x.copy(p1).addScaledVector(d1, s);
  y.copy(p2).addScaledVector(d2, t);
}
// Each gait clip holds the hips a different distance off the centre line (jog 7.8 cm left, sprint 2.6 cm right), which
// shows as a sidestep when the gait changes. They are all moved to this offset, close to the idle's, in the model's own units.
const HIP_CENTRE = 4;
// How long a pose jump takes to blend out.
const SETTLE = 0.28;
// The most the body may face away from the aim, radians: inside what the chest can twist to make up.
const MAX_TWIST = 1.15;
// How fast hips drawn behind or ahead of those given come round to them, and a turn step to its place, 1/s; and the most
// that adds to the body's own motion, rad/s.
const HIPS_RATE = 4,
  STEP_RATE = 0.3,
  HIPS_MOST = 2;
// How far forward the back leans in a crouch (enough to keep the weight over the feet), and the most it is tipped
// back to get there, radians.
const SQUAT_LEAN = 0.4,
  TIP_MAX = 0.45;
// How much of the torso's tip back the neck takes out again: all of it left the head looking down.
// How far back the squatting body leans to aim straight up, radians.
const LOOK_UP_LEAN = 0.3;
const NECK_BACK = 0.55;
// Radians a rifle holder's face points below the look on a level look, aimed and at the hip (measured on the made holds),
// and the most the neck tips the head back to keep that looking steeply up.
const FACE_BELOW_AIM = 0.16,
  FACE_BELOW_HIP = 0.35,
  NECK_TIP_BACK = 1;
// The soldier's face looks down its head's -y.
const FACE = new THREE.Vector3(0, -1, 0);
// Braced to aim up from the squat: how far the right foot steps back, and the hips move back and down, metres.
const BRACE_STEP = 0.45,
  BRACE_HIPS = 0.14,
  BRACE_DROP = 0.05;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

interface Loop {
  readonly name: string;
  readonly nominal: number;
  readonly start?: number;
}
const AIR: Loop = { name: `${P}Strafe_In_Place_Jump_Air_F_02`, nominal: 0 };
const CROUCH_IDLE: Loop = { name: `${P}Crouch_Idle_1`, nominal: 0 },
  STAND_IDLE: Loop = { name: `${P}Stand_Idle_01`, nominal: 0 };
// Two crouch gaits: the slow walk, and the faster one that matches the game's crouch speed. Back-right exists only as "_Alt".
const GAITS = Object.fromEntries(
  DIRS.map((d, i) => {
    const alt = d === "BR" ? "_Alt" : "";
    return [
      d,
      {
        crouchFast: { name: `${P}Strafe_Crouch_Fast_${d}${alt}`, nominal: CLIP_SPEED.crouchFast[i] },
        crouchWalk: { name: `${P}Strafe_Crouch_Walk_${d}${alt}`, nominal: CLIP_SPEED.crouch[i] },
        sprint: { name: `${P}Strafe_Sprint_${d}`, nominal: CLIP_SPEED.sprint[i] },
        jog: { name: `${P}Strafe_Jog_${d}_01`, nominal: CLIP_SPEED.jog[i] },
        walk: { name: `${P}Strafe_Walk_${d}_01`, nominal: CLIP_SPEED.walk[i] },
      } satisfies Record<string, Loop>,
    ];
  }),
);
const GAIT_STOP = new RegExp(`^${P}Strafe_(Jog|Walk)_(F|FL|FR)_01$`),
  SPRINT_STOP = new RegExp(`^${P}Strafe_Sprint_(F|FL|FR)$`);
const CROUCH_FAST_STOP = new RegExp(`^${P}Strafe_Crouch_Fast_(\\w+)$`),
  CROUCH_WALK_STOP = new RegExp(`^${P}Strafe_Crouch_Walk_(F|FL|FR)$`);
/** A clip played once between two looping states: a stance change, a landing, or a stop. */
type Until = "ground" | "air" | "traverse";
interface Shot {
  name: string;
  scale: number;
  seconds?: number;
  cancelOnMove: boolean;
  start?: number;
  until?: Until;
}

/** Picks the body clip for the movement state: looping gaits, joined by the pack's one-shot transition clips. */
/** The gun's turn onto the aim, renormalised. */
const _mWhole = new THREE.Quaternion();
export class Locomotion {
  private mode: "dead" | "swim" | null = null;
  private reaction = "";
  private impactTime = 0;
  private deltas: { bone: THREE.Object3D; track: THREE.KeyframeTrack; base: THREE.Quaternion }[] = [];
  get fullBody() {
    return this.mode !== null;
  }
  private readonly strokeCycle = new SwimCycle(true);
  private strokeReturn = 0;
  private mixer: THREE.AnimationMixer;
  private current: THREE.AnimationAction | null = null;
  private currentName = "";
  private strideLoop: Loop | null = null;
  private strideRequest: Loop | null = null;
  private brakingSprint = false;
  private strideTime = 0;
  private released = 0;
  private releasePhase = -1;
  private interruptedStride = 0;
  private readonly priorFeet = new THREE.Vector3();
  private footSample = false;
  private stepLift = 0;
  private readonly footSpeed = [v3(), v3()];
  private strideWidth = 0;
  private bootRoom = 0;
  private strideExit = 0;
  private readonly ankleTargets = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly ankleStart = [new THREE.Vector3(), new THREE.Vector3()];
  private anklesKnown = false;
  private readonly ankleOrigin = new THREE.Vector3();
  private readonly ankleFrame = new THREE.Quaternion();
  private readonly ankleDelta = new THREE.Quaternion();
  private resumePhase = -1;
  private dir = "F";
  private prev: LocomotionInput | null = null;
  private airTime = 0;
  private firstDropY?: number;
  /** A climb clip held at the drawn time (LocomotionInput.traverse). */
  private followed: THREE.AnimationAction | null = null;
  private hold: { left: number; cancelOnMove: boolean; until: Until } | null = null;
  private leanBones: THREE.Object3D[];
  private bodyYaw: number | null = null;
  private turn: { dir: number; left: number; ticks: number } | null = null;
  /** Ticks run by a step given that is not shown, begun while getting up or already turned; NaN for none. */
  private unshown = NaN;
  /** How far round from the facing given the hips are shown, radians: what is drawn goes on from what was drawn, and the
   *  difference dies away with time. A turn step's place in its clip does the same. */
  private trail = 0;
  /** The hips came from the input last frame, or a crouch or climb is still coming round from them. */
  private fed = false;
  private chest: THREE.Object3D | null;
  /** The chest bone's own axis that points where the body aims, taken from the standing idle. */
  private chestForward = new THREE.Vector3(0, 0, 1);
  private head: THREE.Object3D | null;
  private headForward = new THREE.Vector3(0, 0, 1);
  private neckBones: THREE.Object3D[];
  private aimUp: [THREE.Object3D, THREE.Quaternion][] = [];
  private aimDown: [THREE.Object3D, THREE.Quaternion][] = [];
  /** How far the arms are in a pack's own hold (PACK_HOLD), eased: it keeps the hands where the pack has them. */
  private packed = 0;
  private arms: { bone: THREE.Object3D; held: THREE.Quaternion; rest: THREE.Quaternion }[] = [];
  private body: { bone: THREE.Object3D; held: THREE.Quaternion }[] = [];
  private bodyLays = new Map<string, Map<string, THREE.Quaternion>>();
  private armNames = new Set<string>();
  private armWeight = 0;
  private sprintRelease = false;
  private climbArm: ClimbArm;
  private plant = new THREE.Vector3();
  private plantPhase = -1;
  private pushPalm?: PushPalm;
  private palmArm: ClimbArm;
  /** How far the support arm is given over to a climb, 0 to 1: the gun hand keeps the weapon. */
  private free = 0;
  private freeing = 0;
  private poses = new Map<string, Map<string, THREE.Quaternion>>();
  // Pose smoothing: the pose shown last frame, and the offsets from the new pose to it that are still being blended out.
  private bones: {
    bone: THREE.Object3D;
    raw: THREE.Quaternion;
    last: THREE.Quaternion;
    offset: THREE.Quaternion;
    leg: boolean;
  }[] = [];
  private contacts: { bone: THREE.Object3D; clear: number }[] = [];
  private gripWeight = 0;
  // The bought rifle poses' grip on a handguard: the support wrist's turn in the gun hand's space, both hands' fingers.
  private rifleTurn = new THREE.Quaternion().fromArray(RIFLE_GRIP.turn);
  private rifleFingers: { bone: THREE.Object3D; q: THREE.Quaternion; gun: boolean }[] = [];
  private knuckles: THREE.Object3D[] = [];
  private fitFor: THREE.Object3D | null | undefined;
  private fitShift = new THREE.Vector3();
  private rifleQ: THREE.Quaternion[] = [];
  // Each rifle finger's fitted turn as held, eased so a change is not a jump, and how far its fit is in.
  private rifleHeld: { q: THREE.Quaternion; w: number; on: boolean }[] = [];
  /** On a long gun, the point on its fore end the support hand takes. */
  fore: THREE.Object3D | null = null;
  private actionDt = 0;
  /** Something the support hand goes to in place of its grip, such as the magazine in a reload. */
  handTo: THREE.Object3D | null = null;
  /** Land that is not level under the body: its height at a point. Null on level ground or a floor. */
  land: ((x: number, z: number) => number) | null = null;
  /** Leans the whole body, as when lying along a slope. */
  readonly tilt = new THREE.Quaternion();
  /** The shots' kick, stepped and drawn by takeKick. */
  readonly kick = new BodyKick();
  private kickYaw = 0;
  private kickPitch = 0;
  /** The kick as last drawn: degrees of muzzle, mm back, radians of the chest's lean and turn. */
  private readonly kickShown = [0, 0, 0, 0];
  private armsWere: { bone: THREE.Object3D; was: THREE.Quaternion }[] = [];
  private braced = 0;
  private neckTip = 0;
  private partWas = new THREE.Vector3(1, 0, 0);
  private readonly pivotFeet = new CrouchPivot();
  private readonly standingAnkles = [new THREE.Vector3(), new THREE.Vector3()];
  private plantSide = -1;
  private plantBase = 0;
  private plantWeight = 0;
  private fold = 0;
  private crouchBase = 0;
  private crouchTravel = 0;
  private squat = 0;
  private tip = 0;
  private legs: { bone: THREE.Object3D; clear: number }[][] = [];
  private hipsRaw = { q: new THREE.Quaternion(), p: new THREE.Vector3() };
  private readonly dressedSupport: DressedSupport;
  private readonly dressedCarry: boolean;
  private hips: THREE.Object3D | null;
  private hipsLast = { q: new THREE.Quaternion(), p: new THREE.Vector3(), known: false };
  private hipsOffset = { q: new THREE.Quaternion(), p: new THREE.Vector3() };
  private settle = 0;
  private jumped = false;
  private centred = new Set<string>();
  private shoulders: { bone: THREE.Object3D; rest: THREE.Vector3 }[] = [];
  private gunHand: THREE.Object3D | undefined;
  /** How much of the hold's back and head is laid over the gait this frame, 0 to 1. */
  holdLay = 0;

  constructor(
    private root: THREE.Object3D,
    private clips: Map<string, THREE.AnimationClip>,
  ) {
    quickChains(root);
    this.mixer = new THREE.AnimationMixer(root);
    // three recomputes a bone's Euler angles from its quaternion on every write (the mixer's and ours), and nothing reads
    // them: the matrices come from the quaternion. A bone's `rotation` is left stale; set its quaternion, never its rotation.
    root.traverse((o) => {
      if ((o as THREE.Bone).isBone) o.quaternion._onChange(NO_EULER);
    });
    this.leanBones = LEAN_BONES.map((n) => root.getObjectByName(n)).filter((b): b is THREE.Object3D => !!b);
    this.chest = root.getObjectByName("spine_05") ?? null;
    this.head = root.getObjectByName("head") ?? null;
    this.neckBones = NECK_BONES.map((n) => root.getObjectByName(n)).filter((b): b is THREE.Object3D => !!b);
    this.dressedSupport = new DressedSupport(root);
    this.dressedCarry = !!root.getObjectByName("ArberrySlim");
    this.hips = root.getObjectByName("pelvis") ?? null;
    for (const [name, q] of Object.entries(RIFLE_GRIP.fingers)) {
      const bone = root.getObjectByName(name);
      if (bone) this.rifleFingers.push({ bone, q: new THREE.Quaternion().fromArray(q), gun: name.endsWith("_r") });
    }
    this.rifleHeld = this.rifleFingers.map((f) => ({ q: f.q.clone(), w: 0, on: false }));
    this.knuckles = ["index_01_l", "pinky_01_l"]
      .map((n) => root.getObjectByName(n))
      .filter((b): b is THREE.Object3D => !!b);
    // Bone centres and how far each must stay above the ground: a knee is thicker than a toe.
    for (const [name, clear] of [
      ["pelvis", 0.11],
      ["spine_01", 0.11],
      ["spine_03", 0.12],
      ["thigh_l", 0.08],
      ["thigh_r", 0.08],
      ["upperarm_l", 0.05],
      ["upperarm_r", 0.05],
      ["calf_l", 0.06],
      ["calf_r", 0.06],
      ["foot_l", 0.05],
      ["foot_r", 0.05],
      ["ball_l", 0.02],
      ["ball_r", 0.02],
      ["hand_l", 0.03],
      ["hand_r", 0.03],
      ["middle_03_l", 0.015],
      ["middle_03_r", 0.015],
      ["lowerarm_l", 0.04],
      ["lowerarm_r", 0.04],
      ["head", 0.1],
    ] as const) {
      const bone = root.getObjectByName(name);
      if (bone) this.contacts.push({ bone, clear });
    }
    // Each limb from its joint at the body outwards.
    this.legs = [
      ["thigh", "calf", "foot", "ball"],
      ["upperarm", "lowerarm", "hand", "middle_03"],
    ].flatMap((limb) =>
      ["l", "r"].map((side) => limb.flatMap((part) => this.contacts.filter((c) => c.bone.name === `${part}_${side}`))),
    );
    this.armsWere = this.legs
      .slice(2)
      .flatMap((limb) => limb.slice(0, 3).map(({ bone }) => ({ bone, was: bone.quaternion.clone() })));
    // Bones only, where the rig has them: a gun holder hung on a hand is turned by what it holds (src/play/armoury.ts).
    let boned = false;
    this.hips?.traverse((o) => {
      boned ||= (o as THREE.Bone).isBone === true;
    });
    this.hips?.traverse((bone) => {
      if (bone !== this.hips && (!boned || (bone as THREE.Bone).isBone))
        this.bones.push({
          bone,
          raw: bone.quaternion.clone(),
          last: bone.quaternion.clone(),
          offset: new THREE.Quaternion(),
          leg: /^(thigh|calf|foot|ball)_/.test(bone.name),
        });
    });
    if (this.hips) {
      this.hipsRaw.q.copy(this.hips.quaternion);
      this.hipsRaw.p.copy(this.hips.position);
    }
    const idle = clips.get(`${P}Stand_Idle_01`);
    if (this.chest && idle) {
      const action = this.mixer.clipAction(idle).play();
      this.mixer.update(0);
      root.updateMatrixWorld(true);
      const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
      this.chestForward = forward
        .clone()
        .applyQuaternion(this.chest.getWorldQuaternion(new THREE.Quaternion()).invert());
      if (this.head)
        this.headForward = forward
          .clone()
          .applyQuaternion(this.head.getWorldQuaternion(new THREE.Quaternion()).invert());
      action.stop();
    }
    const centre = this.pose(AIM.centre);
    for (const [list, name] of [
      [this.aimUp, AIM.up],
      [this.aimDown, AIM.down],
    ] as const) {
      for (const [bone, q] of this.pose(name)) {
        const from = centre.get(bone),
          object = root.getObjectByName(bone);
        if (!from || !object) continue;
        const delta = q.clone().multiply(from.clone().invert());
        if (2 * Math.acos(Math.min(1, Math.abs(delta.w))) > 0.01) list.push([object, delta]);
      }
    }
    for (const name of ARM_ROOTS)
      root.getObjectByName(name)?.traverse((bone) => {
        this.arms.push({ bone, held: bone.quaternion.clone(), rest: bone.quaternion.clone() });
        this.armNames.add(bone.name);
      });
    for (const name of HOLD_BODY) {
      const bone = root.getObjectByName(name);
      if (bone) this.body.push({ bone, held: new THREE.Quaternion() });
    }
    this.shoulders = ARM_ROOTS.map((n) => root.getObjectByName(n))
      .filter((b): b is THREE.Object3D => !!b)
      .map((bone) => ({ bone, rest: bone.position.clone() }));
    const freeArm = this.legs[2].slice(0, 3).map((joint) => joint.bone);
    this.climbArm = new ClimbArm(freeArm);
    this.palmArm = new ClimbArm(freeArm);
    if (freeArm[2]) this.pushPalm = new PushPalm(freeArm[2]);
    this.gunHand = root.getObjectByName("hand_r");
  }

  private readonly shoreClock = new SwimDraw();
  private shoreDraw?: Transfer;
  private shoreArt?: EquipMotion;

  bindShore(clips: Map<string, THREE.AnimationClip>) {
    this.shoreArt = new EquipMotion(clips);
  }

  shoreStep(dt: number, swim: boolean, busy: boolean) {
    this.shoreDraw = this.shoreArt && this.shoreClock.step(dt, undefined, swim, busy);
    return shoreArmTime(dt, this.shoreDraw);
  }

  /** A new life: the next update starts as the first one did, with no clip, easing or memory of the last pose. */
  restart(): void {
    this.stopKick();
    this.shoreClock.reset();
    this.shoreDraw = undefined;
    this.dressedSupport.reset();
    this.strideWidth = this.bootRoom = 0;
    this.strokeCycle.reset();
    this.strokeReturn = 0;
    this.climbArm.reset();
    this.palmArm.reset();
    this.plantPhase = -1;
    this.mode = null;
    this.reaction = "";
    this.deltas = [];
    this.mixer.stopAllAction();
    this.mixer.time = 0;
    this.clearStride();
    this.current = null;
    this.currentName = "";
    this.dir = "F";
    this.prev = null;
    this.hold = null;
    this.turn = null;
    this.unshown = NaN;
    this.trail = 0;
    this.followed = null;
    this.plantSide = -1;
    this.fold = this.crouchBase = this.crouchTravel = 0;
    this.pivotFeet.reset();
    this.bodyYaw = null;
    this.airTime = this.armWeight = this.free = this.freeing = this.gripWeight = 0;
    this.sprintRelease = false;
    this.neckTip = this.braced = this.squat = this.tip = this.settle = 0;
    this.partWas.set(1, 0, 0);
    this.jumped = false;
    this.hipsLast.known = false;
    this.packed = this.rifleGrip = this.triggerFit = 0;
    this.fitFor = undefined;
    for (const [i, f] of this.rifleHeld.entries()) {
      f.w = 0;
      f.on = false;
      f.q.copy(this.rifleFingers[i].q);
    }
    for (const b of this.arms) b.held.copy(b.rest);
    this.hipsOffset.q.identity();
    this.hipsOffset.p.set(0, 0, 0);
    for (const b of this.bones) b.offset.identity();
    for (const b of this.body) b.held.identity();
    this.tilt.identity();
  }

  /** A hold's back, neck and head as turns from its base's, each in its parent's frame. */
  private bodyLay(hold: string, base: string): Map<string, THREE.Quaternion> {
    let lay = this.bodyLays.get(hold);
    if (!lay) {
      lay = new Map();
      const from = this.pose(base),
        to = this.pose(hold);
      for (const name of HOLD_BODY) {
        const a = from.get(name),
          b = to.get(name);
        if (a && b) lay.set(name, b.clone().multiply(a.clone().invert()));
      }
      this.bodyLays.set(hold, lay);
    }
    return lay;
  }

  /** The first frame of a pose clip, as rotations by bone name. */
  private pose(name: string): Map<string, THREE.Quaternion> {
    let pose = this.poses.get(name);
    if (!pose) {
      pose = new Map();
      // Our own remake of a pose, where there is one, stands in for the pack's.
      for (const track of (
        this.clips.get(`${P}HF_${name}`) ??
        this.clips.get(`HF_${name}`) ??
        this.clips.get(P + name) ??
        this.clips.get(name)
      )?.tracks ?? []) {
        if (track.name.endsWith(".quaternion"))
          pose.set(track.name.slice(0, -11), new THREE.Quaternion().fromArray(track.values, 0));
      }
      this.poses.set(name, pose);
    }
    return pose;
  }

  // Counts measured from ankle separation over each complete clip. A
  // fraction of a multi-stride take is not a footfall phase.
  private strideCount(name: string): number {
    return (name.startsWith(P + "Strafe_Crouch_Fast_") && !name.includes("_Stop_")) ||
      name.startsWith(P + "Strafe_Crouch_Walk_BR")
      ? 3
      : 1;
  }

  // The release only bookmarks a footfall. Let every stop play on
  // schedule, even between rapid taps. A short re-press can recover
  // the bookmark once, independently of earlier holds or releases.
  private stride(m: LocomotionInput, dt: number): Loop {
    const priorDir = this.dir;
    const next = this.loop(m);
    // Track the source of a stop through the intervening jog and walk.
    // A walk into a wall can choose the same stop before a mantle. Its
    // outgoing leg never made the long stride that needs this correction.
    if (m.sprinting) this.brakingSprint = true;
    else if (m.pushing || !this.strideWidth) this.brakingSprint = false;
    const prev = this.prev;
    if (!m.grounded || m.traverse || !prev?.grounded || prev.traverse || (this.hold && !this.hold.cancelOnMove)) {
      // Forget cadence immediately. The outgoing foot is still visible
      // while the action replaces the gait, including on a paused tick.
      const leaving = !m.grounded || !!m.traverse;
      if (leaving && !this.strideExit && (this.strideLoop || this.stepLift !== 0)) this.strideExit = SETTLE;
      // A short climb can end while the ankle is still catching
      // up. Clear the gait now and let easeAnkles finish that correction.
      this.clearStride(this.strideExit > 0);
      return next;
    }
    // A paused frame still consumes the input edge in prev. Capture
    // the release and start the stop without advancing either clock.
    this.interruptedStride = Math.max(0, this.interruptedStride - dt);
    this.resumePhase = -1;
    const inStride = this.current && this.centred.has(this.currentName);
    if (prev.pushing && !m.pushing && inStride) {
      this.releasePhase = this.phase();
      this.released = 0;
    }
    if (this.releasePhase >= 0) {
      if (m.pushing && next.nominal > 0) {
        this.interruptedStride = 0.35;
        // A moving gait still has its own phase. Only restore a
        // bookmark when an actual stop displaced that gait.
        if (!this.strideLoop) this.resumePhase = this.releasePhase;
        this.releasePhase = -1;
      } else {
        // Braking can take several frames after key-up. Remember the
        // last moving sample, never the phase of a planted stop.
        if (inStride) this.releasePhase = this.phase();
        this.released += dt;
        if (this.released >= 0.19999999000000002) this.releasePhase = -1;
      }
    }
    if (next.nominal === 0) {
      this.strideLoop = this.strideRequest = null;
      return next;
    }
    const changed = next !== this.strideRequest;
    if (changed && this.strideRequest && m.pushing && (m.stance !== prev.stance || this.dir !== priorDir))
      this.interruptedStride = 0.35;
    if (changed) {
      this.strideRequest = next;
      this.strideTime = 0;
    }
    this.strideTime += dt;
    const gait = GAITS[this.dir];
    if (
      this.interruptedStride > 0 &&
      this.strideLoop === gait.walk &&
      next === gait.jog &&
      priorDir === this.dir &&
      this.strideTime < FADE / 2
    )
      return this.strideLoop;
    this.strideLoop = next;
    return next;
  }

  private clearStride(carry = false): void {
    this.footSample = false;
    if (!carry) {
      this.anklesKnown = false;
      this.strideExit = this.stepLift = 0;
    }
    this.released = 0;
    this.interruptedStride = 0;
    this.strideRequest = this.strideLoop = null;
    this.brakingSprint = false;
    this.strideTime = 0;
    this.resumePhase = this.releasePhase = -1;
  }

  // Measure the clip that actually won the lookup in play(). The
  // reworked forward sprints have shorter steps.
  private plantedSpeed(next: Loop): number {
    if (next === GAITS[this.dir].sprint) {
      const take = this.current?.getClip().name;
      if (take === P + "HF_Strafe_Sprint_F" || take === P + "HF_Strafe_Sprint_FR") return 5.38;
      if (take === P + "HF_Strafe_Sprint_FL") return 5.39;
    }
    return next.nominal;
  }

  private phase(): number {
    return ((this.current!.time * this.strideCount(this.currentName)) / this.current!.getClip().duration) % 1;
  }

  // A crossfade can average the swinging boot down onto the floor.
  // Infer which leg is advancing from the two ankle velocities, without
  // depending on the phase conventions of individual clips. Preserve
  // the planted leg and leave the final limits and sole solve in charge.
  private liftStep(m: LocomotionInput, dt: number): void {
    if (dt <= 0) return;
    if (this.strideExit > 0) {
      const remaining = Math.abs(this.stepLift) - dt * 1.3;
      this.stepLift = remaining > 0 ? Math.sign(this.stepLift) * remaining : 0;
      return;
    }
    if (!this.strideLoop || this.hold || !this.legs[0]?.[2] || !this.legs[1]?.[2]) {
      this.footSample = false;
      // Preserve the authored landing on a reversal. At high refresh
      // spread the last 65 mm over the same 1/60 s instead of dropping
      // the full clearance in a single display tick.
      const remaining = Math.abs(this.stepLift) - dt * 3.9;
      this.stepLift = remaining > 0 && m.grounded && !m.traverse ? Math.sign(this.stepLift) * remaining : 0;
      return;
    }
    const left = this.legs[0][2].bone.getWorldPosition(_uAt[0]);
    const right = this.legs[1][2].bone.getWorldPosition(_uAt[1]);
    // Compare successive gaps in the torso frame. Yaw alone is not a
    // foot swing. The left jog also needs clearance at constant speed:
    // its lead boot skims the ground even outside a crossfade.
    const yaw = (this.bodyYaw ?? m.yaw) + this.trail,
      c = Math.cos(yaw),
      s = Math.sin(yaw);
    const x = left.x - right.x,
      z = left.z - right.z;
    const dx = x * c - z * s,
      dz = x * s + z * c;
    const speed = Math.hypot(m.forward, m.right);
    const assist =
      this.strideLoop === GAITS.L.jog
        ? 1
        : Math.max(this.crouchBase, THREE.MathUtils.smoothstep(this.interruptedStride, 0, 0.15));
    let target = 0;
    if (this.footSample && assist > 0 && speed > 0.3) {
      // Input velocity is relative to the view, which can turn faster
      // than the torso. Project onto the same axes as the ankle gap.
      const angle = m.yaw - yaw,
        cos = Math.cos(angle),
        sin = Math.sin(angle);
      const across = m.right * cos - m.forward * sin;
      const along = m.forward * cos + m.right * sin;
      const swing = ((dx - this.priorFeet.x) * across - (dz - this.priorFeet.z) * along) / (dt * speed);
      const strength = THREE.MathUtils.smoothstep(Math.abs(swing), 0.25, 2.3) * assist;
      const rise = Math.sign(swing) * (left.y - right.y);
      target = Math.sign(swing) * strength * THREE.MathUtils.clamp(0.065 - rise, 0, 0.065);
    }
    // At low cadence a short side step can linger at full reach.
    // Ease the lateral excursion in while keeping ankle height and
    // foot orientation. The usual sole and joint constraints follow.
    if (Math.abs(dx) > 0.68 && this.interruptedStride > 0) {
      const shorten =
        dx *
        0.09 *
        THREE.MathUtils.smoothstep(Math.abs(dx), 0.68, 1) *
        THREE.MathUtils.smoothstep(this.interruptedStride, 0, 0.15);
      for (let side = 0; side < 2; side++) {
        const leg = this.legs[side],
          foot = leg[2].bone,
          at = _uAt[side];
        const rotation = foot.getWorldQuaternion(_uTurn[side]);
        const offset = side ? shorten : -shorten;
        at.x += c * offset;
        at.z -= s * offset;
        this.reach(leg, at);
        foot.quaternion.copy(foot.parent!.getWorldQuaternion(_uQ1).invert().multiply(rotation));
      }
    }
    this.priorFeet.set(dx, 0, dz);
    this.footSample = true;
    this.stepLift += (target - this.stepLift) * (1 - Math.exp(-dt * 27));
  }

  // As crossing shins separate, the closest pair can swap sides in
  // one tick. Ease a large change of ankle target in the moving root
  // frame before the final sole pass. Preserve the clip's foot angle.
  private easeAnkles(m: LocomotionInput, dt: number): void {
    if ((!this.strideExit && (!m.grounded || m.traverse)) || !this.legs[0]?.[2] || !this.legs[1]?.[2]) {
      this.anklesKnown = false;
      return;
    }
    if (dt <= 0 && !this.strideExit) return;
    const travel = (this.strideExit ? 7 : 8) * dt;
    // Carry the previous offsets through the body's turn. Work in metres,
    // retaining the exact clip positions when the facing did not change.
    const origin = this.root.getWorldPosition(this.ankleOrigin);
    const delta = this.root.getWorldQuaternion(this.ankleDelta);
    if (!this.anklesKnown) this.ankleFrame.copy(delta);
    else if (!delta.equals(this.ankleFrame)) {
      delta.multiply(this.ankleFrame.invert());
      // A planted turn already hands its rotation from the clip to
      // the root. The turn should not
      // rotate planted ankle targets when input is still held.
      if (this.strideLoop || this.strideExit) {
        for (const target of this.ankleTargets) target.applyQuaternion(delta);
        for (const speed of this.footSpeed) speed.applyQuaternion(delta);
        this.dressedSupport.turnStride(delta);
      }
      this.root.getWorldQuaternion(this.ankleFrame);
    }
    let caughtUp = true;
    for (let side = 0; side < 2; side++) {
      const leg = this.legs[side],
        foot = leg[2].bone;
      const at = foot.getWorldPosition(_uAt[side]).sub(origin);
      const last = this.ankleTargets[side];
      if (this.strideExit) {
        this.ankleStart[side].copy(this.anklesKnown ? last : at).add(origin);
        this.ankleStart[side].y += Math.max(0, side ? -this.stepLift : this.stepLift);
      }
      // A rapid reversal can satisfy the speed bound on both samples
      // while changing direction by nearly a half-turn in one tick.
      // Brake in the actor frame. Preserve room for the sole pass.
      const speed = this.footSpeed[side];
      let braking = false;
      if (this.anklesKnown && !this.strideExit && this.strideWidth) {
        const target = _u4
          .subVectors(at, last)
          .clampLength(0, travel)
          .multiplyScalar(1 / dt);
        const change = _u3.subVectors(target, speed);
        const limit = 318 * dt;
        if (change.lengthSq() > limit * limit) {
          const next = target.copy(speed).add(change.setLength(limit)).multiplyScalar(dt).add(last);
          at.x = next.x;
          at.z = next.z;
          at.y += Math.max(-1.2 * dt, (next.y - at.y) * 0.57);
          braking = true;
        }
      } else speed.setScalar(0);
      const distance = last.distanceTo(at);
      if (braking || (this.anklesKnown && distance > travel)) {
        caughtUp = false;
        if (distance > travel) at.lerp(last, 1 - travel / distance);
        at.add(origin);
        const rotation = foot.getWorldQuaternion(_uTurn[side]);
        this.reach(leg, at);
        foot.quaternion.copy(foot.parent!.getWorldQuaternion(_uQ1).invert().multiply(rotation));
        foot.getWorldPosition(at).sub(origin);
      }
      if (this.anklesKnown && this.strideWidth && dt > 0) speed.subVectors(at, last).multiplyScalar(1 / dt);
      last.copy(at);
      // The air bypasses the usual boot solve. Apply the
      // remaining clearance once here, relative to the incoming clip.
      if (this.strideExit && (side ? -this.stepLift : this.stepLift) > 0) {
        const rotation = foot.getWorldQuaternion(_uTurn[side]);
        at.add(origin);
        at.y += Math.abs(this.stepLift);
        this.reach(leg, at);
        foot.quaternion.copy(foot.parent!.getWorldQuaternion(_uQ1).invert().multiply(rotation));
      }
    }
    this.anklesKnown = true;
    // A wide strafe can finish closing after the clip blend. Never
    // throw away outstanding travel just because the timer expired.
    if (this.strideExit && (caughtUp || this.strideExit > dt)) this.strideExit = Math.max(0, this.strideExit - dt);
  }

  // The sole correction may already need to raise a boot by several
  // centimetres. Apply swing clearance above that surface on the first
  // IK pass only. Subsequent passes check contact and rotation limits.
  private swingClearance(side: number, pass: number): number {
    // Lifting the raw ankle before the sole solve loses the step when
    // the authored crouch starts with the boot below the ground.
    if (pass || this.strideExit) return 0;
    const pivotLift = this.pivotFeet.lift[side] * THREE.MathUtils.smoothstep(this.squat, 0.1, 1);
    const strideLift = Math.abs(this.stepLift) < 0.001 ? 0 : side === 0 ? this.stepLift : -this.stepLift;
    return Math.max(pivotLift, strideLift);
  }

  private loop(m: LocomotionInput): Loop {
    const speed = Math.hypot(m.forward, m.right);
    if (!m.grounded) return AIR;
    if (speed > 0.3) {
      // A direction is kept until the heading leaves its 45° sector by a margin, so diagonal movement does not flicker.
      const angle = Math.atan2(m.right, m.forward),
        held = DIRS.indexOf(this.dir) * (Math.PI / 4);
      const off = Math.abs(Math.atan2(Math.sin(angle - held), Math.cos(angle - held)));
      if (off > Math.PI / 8 + 0.12) this.dir = DIRS[((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8];
    }
    const g = GAITS[this.dir];
    if (m.stance === "crouch") {
      if (speed <= 0.3) return CROUCH_IDLE;
      return speed > 1.65 ? g.crouchFast : g.crouchWalk;
    }
    if (speed <= 0.3) return STAND_IDLE;
    if (m.sprinting && speed > SPEED.jog) return g.sprint;
    // Keep direction, stride rate and stops tied to the measured displacement.
    const gait = m.gait !== undefined && Number.isFinite(m.gait) && m.gait >= 0 ? m.gait : speed;
    if (gait > (SPEED.walk + SPEED.jog) / 2) return g.jog;
    return g.walk;
  }

  private shot(m: LocomotionInput, prev: LocomotionInput, next: Loop, airTime: number): Shot | null {
    const speed = Math.hypot(m.forward, m.right);
    // A different climb, or one whose time went back, is a new one.
    if (m.traverse)
      return prev.traverse && prev.traverse.clip === m.traverse.clip && m.traverse.time >= prev.traverse.time
        ? null
        : { name: P + m.traverse.clip, scale: 1, cancelOnMove: false, until: "traverse", seconds: m.traverse.time };
    if (prev.grounded && !m.grounded && m.rising) {
      // Two jog take-offs: the one that pushes off the foot already in front is used, so the legs do not swap mid-stride.
      const left = this.legs[0]?.[2]?.bone.getWorldPosition(new THREE.Vector3()),
        right = this.legs[1]?.[2]?.bone.getWorldPosition(new THREE.Vector3());
      const rightAhead =
        !!left && !!right && (right.x - left.x) * -Math.sin(m.yaw) + (right.z - left.z) * -Math.cos(m.yaw) > 0;
      return speed > 2
        ? {
            name: `${P}Strafe_Jog_Jump_Takeoff_F${rightAhead ? "_L" : ""}`,
            scale: 0.95,
            start: TAKEOFF_START,
            cancelOnMove: false,
            until: "air",
          }
        : {
            name: `${P}Strafe_In_Place_Jump_Takeoff_F`,
            scale: 0.8,
            start: TAKEOFF_START,
            cancelOnMove: false,
            until: "air",
          };
    }
    if (prev.stance !== m.stance) {
      // The idle-to-idle clips plant both feet. Moving stance changes
      // already have a matched phase in the destination gait.
      // A simultaneous crouch and re-press can land just above walk
      // onset. Use the saved step before the stance clip consumes it.
      if (next.nominal > 0 && (speed > 0.5 || this.resumePhase >= 0) && m.pushing) return null;
      return {
        name: `${P}Stance_${STANCE_NAME[prev.stance]}_B_${STANCE_NAME[m.stance]}_Trans`,
        scale: 1.7,
        cancelOnMove: true,
      };
    }
    // A short first descent can finish before the ordinary jump timer.
    // Enter the recovery part of the standing landing for a smaller dip.
    // Ignore the small spawn clearance and single-frame relocations.
    if (
      this.firstDropY !== undefined &&
      !prev.grounded &&
      m.grounded &&
      next === STAND_IDLE &&
      !m.pushing &&
      !m.sprinting &&
      !prev.traverse &&
      airTime >= 0.15
    ) {
      const fall = this.firstDropY - this.root.position.y;
      if (fall >= 0.25 && fall <= 0.6)
        return { name: `${P}Strafe_Shuffle_Jump_Land_F`, start: 0.11, scale: 1.3, seconds: 0.2, cancelOnMove: true };
    }
    if (!prev.grounded && m.grounded && airTime > 0.25 && m.stance === "stand" && !prev.traverse) {
      if (m.sprinting) return { name: `${P}Strafe_Sprint_Jump_Land_F`, scale: 1.3, seconds: 0.2, cancelOnMove: false };
      // Moving landings show only the knee bend: the clip's feet are planted, so holding it longer would slide.
      return speed > 1
        ? { name: `${P}Strafe_Jog_Jump_Land_F`, scale: 1.2, seconds: 0.22, cancelOnMove: false }
        : { name: `${P}Strafe_Shuffle_Jump_Land_F`, scale: 1.3, seconds: 0.3, cancelOnMove: true };
    }
    // Stops: the pack's on-the-spot stop clips, whose feet stay planted.
    const from = this.currentName;
    if (next === STAND_IDLE) {
      const gait = GAIT_STOP.exec(from);
      if (gait) return { name: `${P}Strafe_${gait[1]}_Zero_Stop_L_${gait[2]}`, scale: 1.25, cancelOnMove: true };
      const sprint = SPRINT_STOP.exec(from);
      if (sprint) return { name: `${P}Strafe_Sprint_Stop_L_${sprint[1]}`, scale: 1.5, cancelOnMove: true };
    }
    if (next === CROUCH_IDLE) {
      const fast = CROUCH_FAST_STOP.exec(from);
      if (fast) return { name: `${P}Strafe_Crouch_Fast_Stop_${fast[1]}`, scale: 1.3, cancelOnMove: true };
      const walk = CROUCH_WALK_STOP.exec(from);
      if (walk) return { name: `${P}Strafe_Crouch_Walk_Stop_${walk[1]}`, scale: 1.3, cancelOnMove: true };
    }
    return null;
  }

  private play(name: string, opts: { once?: boolean; start?: number; fade?: number; phase?: boolean }): boolean {
    // Our own remake of a pack clip, where there is one, is played in its place under the pack's name.
    // The current name was found when it was played, and the clip map never loses one.
    if (name === this.currentName && !opts.once) return true;
    const clip = this.clips.get(name.replace(P, `${P}HF_`)) ?? this.clips.get(name);
    if (!clip) return false;
    if (opts.phase && !this.centred.has(name)) {
      this.centred.add(name);
      const hips = clip.tracks.find((t) => t.name === "pelvis.position");
      if (hips) {
        let mean = 0;
        for (let i = 0; i < hips.values.length; i += 3) mean += hips.values[i] / (hips.values.length / 3);
        for (let i = 0; i < hips.values.length; i += 3) hips.values[i] -= mean - HIP_CENTRE;
      }
    }
    const next = this.mixer.clipAction(clip);
    this.jumped = true;
    next.reset();
    next.setLoop(opts.once ? THREE.LoopOnce : THREE.LoopRepeat, opts.once ? 1 : Infinity);
    next.clampWhenFinished = !!opts.once;
    next.play();
    if (this.current && this.current !== next) {
      // Keep the stride phase when changing direction or gait, so feet do not jump.
      if (opts.phase) {
        // Preserve the authored start from idle. Changing the timing
        // there also shifts the crouched torso against the arm pose.
        const interrupted = this.resumePhase >= 0 || this.interruptedStride > 0;
        const crouch = P + "Strafe_Crouch_";
        // A brief walk on the way out of idle still carries the start
        // pose. Only a fully blended gait owns a planted footfall.
        const speedChange =
          this.current.getEffectiveWeight() === 1 &&
          this.centred.has(this.currentName) &&
          this.currentName.startsWith(crouch) &&
          name.startsWith(crouch) &&
          this.strideCount(this.currentName) !== this.strideCount(name);
        if (interrupted || speedChange) {
          const phase = this.resumePhase >= 0 ? this.resumePhase : this.phase();
          next.time = (phase * clip.duration) / this.strideCount(name);
        } else {
          next.time = ((this.current.time / this.current.getClip().duration) % 1) * clip.duration;
        }
        this.resumePhase = -1;
      }
      if (opts.start !== undefined) next.time = opts.start * clip.duration;
      next.crossFadeFrom(this.current, opts.fade ?? FADE, false);
    }
    this.current = next;
    this.currentName = name;
    return true;
  }

  private restoreMixer() {
    // The mixer rewrites a bone only when its value changes, so a bone a clip holds still would keep last frame's
    // corrections and gather more each frame. Every bone goes back to what the mixer last wrote before it runs again.
    for (let i = 0, bs = this.bones; i < bs.length; i++) {
      const b = bs[i];
      b.bone.quaternion.copy(b.raw);
    }
    if (this.hips) {
      this.hips.quaternion.copy(this.hipsRaw.q);
      this.hips.position.copy(this.hipsRaw.p);
    }
  }

  private sampleMixer(dt: number) {
    this.mixer.update(dt);
    for (let i = 0, bs = this.bones; i < bs.length; i++) {
      const b = bs[i];
      b.raw.copy(b.bone.quaternion);
    }
    if (this.hips) {
      this.hipsRaw.q.copy(this.hips.quaternion);
      this.hipsRaw.p.copy(this.hips.position);
    }
  }

  // These actions own the whole skeleton. Do not plant the feet of a swimmer,
  // retarget a falling hand or restart a one-shot on each dead snapshot.
  private fullPose(dt: number, m: LocomotionInput) {
    const mode = m.dead ? "dead" : m.swim ? "swim" : null;
    // Posture can lag the waterline. Reveal the prop on the same
    // equip key as the foreground, independent of the remaining leg blend.
    if (mode !== "swim") this.strokeCycle.reset(!mode && shoreHidden(this.shoreDraw));
    // Enter a full-body clip from the pose that actually reached the
    // screen, including the crouch fold, planted boots and raised arms.
    const leavingBase = !!mode && !this.mode && this.squat > 0.001;
    if (leavingBase && this.hips && this.hipsLast.known) {
      for (const joint of this.bones) joint.last.copy(joint.bone.quaternion);
      this.hips.getWorldPosition(this.hipsLast.p).sub(this.root.position);
      this.hips.getWorldQuaternion(this.hipsLast.q);
      this.squat = this.fold = this.tip = this.braced = this.neckTip = 0;
      this.plantSide = -1;
      this.crouchBase = this.crouchTravel = 0;
      this.pivotFeet.reset();
    } else if (
      mode === "swim" &&
      this.mode !== "swim" &&
      Number.isFinite(m.swimPosture) &&
      this.hips &&
      this.hipsLast.known
    ) {
      // Use the last displayed step after the slope and ankle correction.
      for (const joint of this.bones) if (joint.leg) joint.last.copy(joint.bone.quaternion);
      this.hips.getWorldPosition(this.hipsLast.p).sub(this.root.position);
      this.hips.getWorldQuaternion(this.hipsLast.q);
    }
    if (!mode) return false;
    this.dressedSupport.releaseFeet();
    const name =
      mode === "dead"
        ? this.mode === "dead"
          ? this.currentName
          : deathClip(m.stance, !m.grounded && !m.swim, m.fatal, m.yaw)
        : swimClip(m.swim!, m.forward, m.right);
    if (name !== this.currentName && !this.play(name, { once: mode !== "swim", fade: 0.16 })) return false;
    // Reacquire support on shore. Pre-swim stride velocity
    // describes a different surface, even on a single swim tick.
    if (mode === "swim" && this.mode !== "swim") this.dressedSupport.reset();
    this.reaction = "";
    this.mode = mode;
    this.hold = this.turn = this.followed = null;
    this.airTime = this.free = this.freeing = this.armWeight = 0;
    this.prev = null;
    this.bodyYaw = m.yaw;
    this.trail = 0;
    this.root.quaternion.setFromAxisAngle(UP, m.yaw + Math.PI);
    // Carry the slope into the fall even when the legs no longer stand.
    const falling = mode === "dead" && m.grounded && !m.swim;
    if (falling) this.dressedSupport.align(this.root, this.tilt, this.land, dt);
    else if (mode === "dead" && !m.grounded) this.dressedSupport.airborne();
    this.current!.timeScale = 1;
    this.restoreMixer();
    this.sampleMixer(dt);
    const continuing = this.strokeCycle.active;
    if (mode === "swim" && this.strokeCycle.apply(dt, this.root, this.clips, m)) {
      if (continuing) this.jumped = false;
      this.gripWeight = 0;
      this.strokeReturn = 0.24;
    }
    this.smooth(dt);
    if (falling && this.hips)
      this.dressedSupport.fall(
        this.hips,
        this.root,
        this.land,
        THREE.MathUtils.smoothstep(this.current!.time / this.current!.getClip().duration, 0.48, 0.94),
        this.current!.paused && this.settle === 0 ? this.current! : undefined,
      );
    return true;
  }

  // Only the initial recoil of the long full-body pain animations.
  // Use changes relative to frame zero so the feet keep their own stride.
  private react(dt: number, m: LocomotionInput) {
    if (m.hit) {
      const name = hitClip(m.stance, m.hit, m.yaw);
      const clip = this.clips.get(name);
      if (!clip) return;
      this.deltas = [];
      for (const track of clip.tracks) {
        if (!/^(spine|neck|head).*\.quaternion$/.test(track.name)) continue;
        const bone = this.root.getObjectByName(track.name.split(".")[0]);
        if (bone) this.deltas.push({ bone, track, base: new THREE.Quaternion().fromArray(track.values).invert() });
      }
      this.impactTime = 0;
      this.reaction = this.deltas.length ? name : "";
    }
    if (!this.reaction) return;
    const t = (this.impactTime += dt);
    if (t >= 0.46 || m.traverse) {
      this.reaction = "";
      return;
    }
    const w = 0.54 * THREE.MathUtils.smoothstep(t, 0, 0.08) * (1 - THREE.MathUtils.smoothstep(t, 0.16, 0.46));
    for (const { bone, track, base } of this.deltas) {
      const x = Math.min(track.times.length - 1, t / track.times[1]);
      const a = Math.floor(x),
        b = Math.ceil(x);
      const delta = _uQ1
        .fromArray(track.values, 4 * a)
        .slerp(_uQ2.fromArray(track.values, 4 * b), x - a)
        .premultiply(base);
      bone.quaternion.multiply(_uQ2.identity().slerp(delta, w));
    }
  }

  /** No pass over the whole body here: each world transform read (getWorld*, worldToLocal) brings its own chain up to
   *  date from the bones as they are, the same numbers a pass gives, and the renderer's pass brings the rest. */
  update(dt: number, m: LocomotionInput): string {
    this.actionDt = dt;
    if (this.mode === "dead" && !m.dead) this.restart();
    this.strokeReturn = Math.max(0, this.strokeReturn - dt);
    const cut = this.strokeCycle.active && !m.swim;
    if (this.fullPose(dt, m)) {
      this.clearStride();
      return this.currentName;
    }
    this.mode = null;
    const initialDrop = this.dressedSupport.initialDrop(!this.prev, !m.grounded && !m.rising && !m.traverse);
    const speed = Math.hypot(m.forward, m.right);
    const airTime = this.airTime;
    this.airTime = m.grounded ? 0 : this.airTime + dt;
    const next = this.stride(m, dt);
    const still = m.grounded && speed <= 0.3 && !m.traverse;
    const hips = m.hips,
      given = hips && still && m.stance === "stand" ? hips.step : 0;
    // A step given is shown over a landing or a stop, but not one he has just turned by himself as hips begin. The hips
    // ease round as that step ends.
    const taken =
      !this.turn &&
      this.bodyYaw !== null &&
      wrap(this.bodyYaw + this.trail - (hips?.facing ?? 0)) * given > Math.PI / 4;
    this.unshown = given && (taken || hips!.ticks >= this.unshown) ? hips!.ticks : NaN;
    const step = this.unshown >= 0 ? 0 : given;
    // A body first seen mid-climb starts the climb's clip.
    const shot = step
      ? null
      : this.prev
        ? this.shot(m, this.prev, next, airTime)
        : m.traverse
          ? this.shot(m, { ...m, traverse: null }, next, airTime)
          : null;
    // The share of this frame spent climbing or not as now: all of it, except on the frame a climb begins or ends.
    const into =
      this.prev && !this.prev.traverse !== !m.traverse && m.late !== undefined ? Math.max(0, Math.min(dt, m.late)) : dt;
    // Retain the initial height through the impact decision only.
    if (!this.prev) this.firstDropY = initialDrop ? this.root.position.y : undefined;
    else if (!initialDrop) this.firstDropY = undefined;
    const fromStanding = this.prev?.stance === "stand" && this.prev.grounded && !this.prev.traverse;
    const seen = !!this.prev,
      yawWas = this.prev?.yaw ?? m.yaw;
    const squared = m.traverse
      ? !shot
      : m.stance === "crouch" &&
        m.grounded &&
        this.prev?.stance === "crouch" &&
        this.prev.grounded &&
        !this.prev.traverse;
    this.prev = this.prev ? Object.assign(this.prev, m) : { ...m };

    // Body facing: follows the aim at once when moving, stays put when still.
    if (this.bodyYaw === null) this.bodyYaw = m.yaw;
    const priorFacing = this.bodyYaw + this.trail;
    // A step given is another than the last when it goes the other way, or its ticks went back and the hips moved on the
    // quarter turn: either alone is also a late picture, or a fast spin dragging them.
    const another =
      !!hips &&
      !!this.turn &&
      (step !== this.turn.dir ||
        (hips.ticks < this.turn.ticks && wrap(hips.facing - this.bodyYaw) * step > Math.PI / 4));
    // The body moves on by itself from where it is drawn, then what is given is taken up.
    const drawnYaw = (this.bodyYaw +=
      this.trail -
      Math.sign(this.trail) * Math.min(HIPS_MOST * dt, Math.abs(this.trail) * (1 - Math.exp(-dt * HIPS_RATE))));
    this.trail = 0;
    if (this.turn) {
      this.turn.left -= dt;
      if (!still || shot) {
        this.turn = null;
        this.hold = null;
        this.jumped = true;
      } else if (hips ? another : this.turn.left <= 0) {
        // The clip has turned the body itself; hand that rotation to the root and cut to the idle, which is the same pose.
        this.bodyYaw += (this.turn.dir * Math.PI) / 2;
        // What the clip had yet to show of a step given is still to come.
        if (hips && this.current)
          this.bodyYaw -=
            ((this.turn.dir * Math.PI) / 2) * Math.max(0, 1 - this.current.time / this.current.getClip().duration);
        this.turn = null;
        this.hold = null;
        this.current?.stop();
        this.current = null;
        this.currentName = "";
      }
    }
    if (m.traverse) this.bodyYaw = m.traverse.heading;
    else if (m.stance === "crouch" && m.grounded && !this.turn) {
      // Keep the loaded upper body facing the view. A 90 degree pelvis
      // clip swings the head sideways before the feet finish their turn.
      // Remember the two actual footprint positions. Heading alone
      // cannot recover the narrower stagger of the standing clip.
      if (fromStanding && still && this.squat < 0.01 && this.legs[0]?.[2] && this.legs[1]?.[2]) {
        this.plantWeight = 1;
        this.plantSide = wrap(m.yaw - priorFacing) > 0 ? 1 : 0;
        for (let k = 0; k < 2; k++)
          this.legs[k][2].bone.getWorldPosition(this.standingAnkles[k]).sub(this.root.position);
      }
      this.bodyYaw = m.yaw;
    } else if (!still) this.bodyYaw += wrap(m.yaw - this.bodyYaw) * Math.min(1, dt * 18);
    else if (
      m.stance !== "crouch" &&
      !this.turn &&
      ((step && this.hold?.until !== "traverse") || (!this.hold && !shot))
    ) {
      const off = hips ? step * Math.PI : wrap(m.yaw - this.bodyYaw);
      if (Math.abs(off) > TURN.limit && this.play(P + TURN.clips[off > 0 ? 0 : 1], { once: true })) {
        const total = this.current!.getClip().duration / TURN.scale;
        this.current!.timeScale = TURN.scale;
        this.turn = { dir: Math.sign(off), left: total, ticks: 0 };
        this.hold = { left: Infinity, cancelOnMove: true, until: "ground" };
      }
    }
    // A fast spin outruns the turn-in-place steps. The body is dragged round rather than left behind: past this the
    // chest can no longer reach the aim and the head is left to swing about on its own.
    const dragged = (facing: number) => {
      const behind = m.traverse ? 0 : wrap(m.yaw - facing);
      return Math.abs(behind) > MAX_TWIST ? m.yaw - Math.sign(behind) * MAX_TWIST : facing;
    };
    this.bodyYaw = dragged(this.bodyYaw);
    this.fed = !!hips || (this.fed && squared);
    if (this.fed) {
      // A climb's heading and a crouch's view the body takes at once as they begin, under their clip's own blend; from
      // then on they are no motion of its own.
      const own = dragged(squared ? drawnYaw + (m.traverse ? 0 : wrap(m.yaw - yawWas)) : this.bodyYaw);
      if (hips) this.bodyYaw = dragged(hips.facing);
      if (seen) this.trail = wrap(own - this.bodyYaw);
    }
    this.root.quaternion.setFromAxisAngle(UP, this.bodyYaw + this.trail + Math.PI).premultiply(this.tilt);

    const was = this.current;
    if (shot && this.play(shot.name, { once: true, start: shot.start, fade: cut ? 0.001 : undefined })) {
      if (into < dt) this.fadeFrom(was, into - dt);
      const clip = this.current!.getClip();
      // A climb joined partway (caught from the air) starts its clip at the same point.
      if (shot.until === "traverse") this.current!.time = Math.min(shot.seconds ?? 0, clip.duration);
      this.current!.timeScale = shot.scale;
      const length = (clip.duration * (1 - (shot.start ?? 0))) / shot.scale;
      this.hold = {
        left: shot.until === "traverse" ? Infinity : Math.min(shot.seconds ?? Infinity, length - FADE),
        cancelOnMove: shot.cancelOnMove,
        until: shot.until ?? "ground",
      };
    } else if (this.hold) {
      this.hold.left -= dt;
      const h = this.hold;
      const over = h.until === "traverse" ? !m.traverse : h.until === "air" ? m.grounded : !m.grounded;
      if (h.left <= 0 || over || (h.cancelOnMove && (speed > 0.5 || (this.resumePhase >= 0 && next.nominal > 0))))
        this.hold = null;
    }
    if (!this.hold) {
      // A climb ends folded over the ledge. Blend the chest out over
      // the same interval as the hand, even when landing into a run.
      const landing = was?.getClip().name.includes("Mantle_");
      this.play(next.name, {
        start: next.start,
        fade: cut ? 0.001 : landing ? 0.24 : next.nominal > 0 ? FADE : 0.2,
        phase: next.nominal > 0,
      });
      if (into < dt && !m.traverse && this.current !== was) this.fadeFrom(was, into - dt);
      if (this.current)
        this.current.timeScale = next.nominal > 0 ? Math.max(0.4, Math.min(1.4, speed / this.plantedSpeed(next))) : 1;
    }
    this.restoreMixer();
    if (m.traverse && this.hold?.until === "traverse" && this.current) {
      // Paused, the mixer shows the clip at exactly the time set: none of dt is added.
      this.current.paused = true;
      this.current.time = Math.min(m.traverse.time, this.current.getClip().duration);
      this.followed = this.current;
    } else if (this.followed) {
      // Ended, it runs on through its fade-out.
      this.followed.paused = false;
      this.followed = null;
    }
    if (step && this.turn && this.current) {
      // The local turn draws its first tick a tick in, so the step does too; the mixer then adds dt.
      const at = ((hips!.ticks + 1) * TICK - dt) * this.current.timeScale;
      this.current.paused = false;
      this.current.time = this.jumped ? at : at + (this.current.time - at) * Math.exp(-dt * STEP_RATE);
      this.turn.ticks = hips!.ticks;
      this.turn.left = (this.current.getClip().duration - this.current.time) / this.current.timeScale;
    }
    this.sampleMixer(dt);
    const wantArms = m.sprinting ? 0 : 1;
    if (m.sprinting) this.sprintRelease = true;
    else if (this.armWeight >= 0.5) this.sprintRelease = false;
    // Ease the initial wrist return while the sprint is still fading.
    const change = (wantArms - this.armWeight) * Math.min(1, dt * 10);
    this.armWeight += this.sprintRelease ? Math.min(change, dt * 5) : change;
    // Shoulder alignment starts gently when a stroke ends. The
    // previous arm swing still has velocity on that first dry tick.
    if (this.strokeReturn > 0)
      this.armWeight = Math.min(this.armWeight, THREE.MathUtils.smoothstep(0.24 - this.strokeReturn, 0, 0.22));
    // Eased in and out over a quarter second: a hand leaving or coming back at full speed from its first frame is a jolt.
    const wasFree = this.free;
    if (into < dt) this.freeing = Math.max(0, Math.min(1, this.freeing + (m.traverse ? into - dt : dt - into) * 4));
    this.freeing = Math.max(0, Math.min(1, this.freeing + (m.traverse ? into : -into) * 4));
    this.free = this.freeing * this.freeing * (3 - 2 * this.freeing);
    const holdEase = Math.min(1, dt * 14);
    const gun = this.fore?.parent,
      pack = PACK_HOLD[gun?.userData.pack ?? gun?.name ?? ""];
    const packHold = pack?.[m.stance];
    const packMade = packHold ? this.pose(packHold[m.ads ? 1 : 0]) : null;
    this.packed += ((packMade?.size ? 1 : 0) - this.packed) * holdEase;
    // A build without the remade hold keeps the pack's rifle arms, not the gait's.
    const target = packMade?.size ? packMade : this.pose(RIFLE_POSE[m.stance][m.ads ? 1 : 0]);
    for (let i = 0, arms = this.arms; i < arms.length; i++) {
      const arm = arms[i];
      const q = target.get(arm.bone.name);
      if (!q) continue;
      arm.held.slerp(q, holdEase);
      arm.bone.quaternion.slerp(arm.held, arm.bone.name.endsWith("_l") ? this.weaponUp : this.armWeight);
    }
    // With the arms busy (a sprint's swing) the back bends far less to the view: bent right over, they swung through it.
    const lift = Math.max(-1, Math.min(1, m.pitch / (Math.PI / 2))) * (0.3 + 0.7 * this.armWeight) * (1 - this.free);
    // The rifle's pack hold brings the pack's back and head too.
    const layHold = packHold ? packHold[m.ads ? 1 : 0] : null;
    // Fade the rifle's level-only spine offsets together with their
    // counter-bend. Keep the full arm pose for every view direction.
    const crouchLay = m.stance === "crouch" ? 1 - THREE.MathUtils.smoothstep(Math.abs(lift), 0.01, 0.285) : 1;
    const lay = layHold ? this.bodyLay(layHold, HOLD_BASE[m.stance]) : null;
    // The hold's back and head are for a level look; looking steeply the up and down poses bend them, and the two stacked
    // folded the chest onto the support arm and the head past the chest looking down, and rolled a leaning head looking up.
    const steep = Math.max(0, Math.min(1, (Math.abs(lift) - 0.4) / 0.5)),
      layWeight = this.weaponUp * (1 - steep * steep * (3 - 2 * steep));
    // The weight outlives the hold: put away for another weapon, the held turns ease out under it and are not cut.
    this.holdLay = lay ? layWeight * crouchLay : 0;
    for (let i = 0, body = this.body; i < body.length; i++) {
      const b = body[i];
      b.held.slerp(lay?.get(b.bone.name) ?? _uQ2.identity(), holdEase);
      b.bone.quaternion.premultiply(_uQ1.identity().slerp(b.held, layWeight * crouchLay));
    }
    // Both hands stay on the gun through a sprint; only a climb takes the support hand off.
    if (into < dt) this.gripWeight += ((m.traverse ? 1 : 0) - this.gripWeight) * Math.min(1, (dt - into) * 5);
    this.gripWeight += ((m.traverse ? 0 : 1) - this.gripWeight) * Math.min(1, into * 5);
    if (this.fitFor !== this.fore) this.fitGun();
    // Eased by itself the support hand stays partly tied to the
    // weapon even at full extension, which pulls it off the obstacle.
    if (this.free || wasFree) this.gripWeight = 1 - this.free;
    if (this.strokeReturn > 0) this.gripWeight = Math.min(this.gripWeight, this.armWeight);
    // A finger fitted to this gun keeps its fit in a pack's hold too, where the others keep the pack's. Every hold runs
    // it: under a hold that takes no fit the last gun's eases out, and is not left frozen to flash on the next.
    this.triggerFit = 0;
    this.rifleGrip += (1 - this.packed - this.rifleGrip) * holdEase;
    for (let i = 0, fs = this.rifleFingers; i < fs.length; i++) {
      const f = fs[i],
        h = this.rifleHeld[i];
      h.w += ((h.on ? 1 : 0) - h.w) * holdEase;
      h.q.slerp(this.rifleQ[i], holdEase);
      f.bone.quaternion.slerp(h.q, (f.gun ? this.armWeight : this.gripWeight) * Math.max(h.w, this.rifleGrip));
      if (f.bone.name === "index_01_r") this.triggerFit = this.armWeight * h.w;
    }
    // Aim: bend toward the up or down pose by how far the player looks that way. A pack's own hold bends too: aimArms turns
    // at most 46 degrees, short of a full look up or down, and the support hand is placed on the gun after (support).
    for (let i = 0, bend = lift > 0 ? this.aimUp : this.aimDown; i < bend.length; i++) {
      const [bone, delta] = bend[i];
      bone.quaternion.premultiply(_uQ1.identity().slerp(delta, Math.abs(lift)));
    }
    // Then lock the chest onto the aim direction, measured from the pose as it is now, so whatever the feet and hips are doing
    // (planted, mid turn clip, mid stride) the weapon stays on the crosshair.
    // Smoothing comes before the aim locks, so a blend in progress cannot pull the weapon off the crosshair.
    this.smooth(dt);
    // The head is locked the same way after the chest: clips let it lead or trail a turn, which reads as a flick here.
    const aim = Math.atan2(-Math.sin(m.yaw), -Math.cos(m.yaw));
    // Only while the weapon is up: a sprint needs its own shoulder twist, or the arm swing looks too big. A hand is
    // busy on the obstacle during a climb, so the body is eased over to the clip and back.
    this.face(this.chest, this.chestForward, this.leanBones, aim, 1.5 * this.weaponUp);
    this.face(this.head, this.headForward, this.neckBones, aim, 0.9 * this.weaponUp);
    // The lower-body clip can hunch forward, while the fitted upper pose
    // can put the shoulders behind the pelvis. Balance the combined pose.
    this.squat += ((m.stance === "crouch" && m.grounded && !m.traverse ? 1 : 0) - this.squat) * Math.min(1, dt * 8);
    if (this.squat > 0.01 && this.hips && this.chest && this.head) {
      const spine = this.chest.getWorldPosition(_u1).sub(this.hips.getWorldPosition(_u2)).normalize();
      // Eased and capped: the walk clips hunch further than the idle, and taking all of that out at once threw the head
      // back and up on setting off.
      // Looking up, the back comes upright and then leans back, so the arms raise the weapon in front of the face, not
      // over the head.
      const up = Math.max(0, lift),
        ahead = _u3.set(-Math.sin(m.yaw), 0, -Math.cos(m.yaw));
      const leaning = Math.atan2(spine.dot(ahead), spine.y),
        wanted = SQUAT_LEAN * (1 - up) - LOOK_UP_LEAN * up;
      // Match the forward inclination of the balanced compact crouch.
      // Preserve the authored brace for steep looks and the original
      // correction for deep, forward-leaning movement clips.
      const settle = this.dressedCarry ? this.holdLay : 0;
      const forward = THREE.MathUtils.clamp(leaning - 0.2, -0.5, 0) * settle;
      const back = Math.max(0, Math.min(TIP_MAX + up * (SQUAT_LEAN + LOOK_UP_LEAN), leaning - wanted));
      this.tip += (back + forward - this.tip) * Math.min(1, dt * 5);
      const lean = this.tip;
      if (Math.abs(lean) > 0.005) {
        // Bend forward above the pelvis so both feet stay planted. When
        // straightening a hunch the hips still tuck under the torso.
        const pivot = lean < 0 ? this.leanBones[0] : this.hips;
        const axis = _u4.crossVectors(ahead, UP).normalize(),
          angle = lean * this.squat;
        const tip = _uQ1.setFromAxisAngle(axis, angle),
          thighs = lean < 0 ? 0 : Math.min(2, this.legs.length);
        for (let k = 0; k < thighs; k++) this.legs[k][0].bone.getWorldQuaternion(_uWas[k]);
        pivot.quaternion.copy(
          pivot.parent!.getWorldQuaternion(_uQ2).invert().multiply(tip).multiply(pivot.getWorldQuaternion(_uQ3)),
        );
        for (let k = 0; k < thighs; k++) {
          const bone = this.legs[k][0].bone;
          bone.quaternion.copy(bone.parent!.getWorldQuaternion(_uQ2).invert().multiply(_uWas[k]));
        }
        // Keep the head level as the torso rotates.
        this.bend(axis, -angle * NECK_BACK * (1 - up), this.neckBones);
      }
    }
    if (this.squat > 0.01 && this.hips && this.chest && this.leanBones.length) {
      // Read the combined stance after the carry and aim clips. Fold from
      // the lower spine so the loaded shoulders travel with the weapon.
      const ahead = _u3.set(-Math.sin(m.yaw), 0, -Math.cos(m.yaw));
      const spine = this.chest.getWorldPosition(_u1).sub(this.hips.getWorldPosition(_u2));
      const incline = Math.atan2(spine.dot(ahead), spine.y);
      const target =
        THREE.MathUtils.clamp(0.49 - incline, 0, 0.54) * (1 - THREE.MathUtils.smoothstep(Math.abs(lift), 0.08, 0.78));
      this.fold += (target - this.fold) * Math.min(1, dt * 14);
      const axis = _u4.crossVectors(ahead, UP).normalize();
      const angle = -this.fold * this.squat,
        pivot = this.leanBones[0];
      pivot.quaternion.copy(
        pivot
          .parent!.getWorldQuaternion(_uQ2)
          .invert()
          .multiply(_uQ1.setFromAxisAngle(axis, angle))
          .multiply(pivot.getWorldQuaternion(_uQ3)),
      );
      this.bend(axis, -angle * NECK_BACK, this.neckBones);
    } else this.fold = 0;
    if (this.squat > 0.01 && this.head && !m.traverse) {
      const f = _u1.copy(this.headForward).applyQuaternion(this.head.getWorldQuaternion(_uQ1));
      const flat = _u2.set(f.x, 0, f.z);
      if (flat.lengthSq() > 1e-4) {
        // The eyes look up from under the brow, over the sights.
        const off = m.pitch * 0.7 - Math.asin(Math.max(-1, Math.min(1, f.y)));
        this.bend(
          _u3.crossVectors(flat, UP).normalize(),
          Math.max(-0.7, Math.min(0.7, off)) * this.squat * this.armWeight,
          this.neckBones,
        );
      }
    }
    // A rifle's hold puts the face on the stock for a level look, and the up pose and the squat's level head tip it back a
    // fraction of a steep one: looking 65 degrees up the face pointed 5 degrees up, into the receiver. The neck tips it back
    // to the look; looking down it is left, the neck already bent as far as the chin allows.
    // Eased: a change of weapon, aim or stance while looking up moves the head over a few frames, not in one.
    if (this.head) {
      const f = _u1.copy(FACE).applyQuaternion(this.head.getWorldQuaternion(_uQ1)),
        flat = _u2.set(f.x, 0, f.z);
      const on = m.pitch > 0,
        steep = Math.min(1, Math.max(0, m.pitch) / 0.35);
      const off = m.pitch - (m.ads ? FACE_BELOW_AIM : FACE_BELOW_HIP) - Math.asin(Math.max(-1, Math.min(1, f.y)));
      const want =
        on && off > 0 ? Math.min(NECK_TIP_BACK, off) * crouchLay * steep * steep * (3 - 2 * steep) * this.weaponUp : 0;
      this.neckTip += (want - this.neckTip) * Math.min(1, dt * 10);
      if (flat.lengthSq() > 1e-4 && this.neckTip > 1e-3)
        this.bend(_u3.crossVectors(flat, UP).normalize(), this.neckTip, this.neckBones);
    }
    // Aiming steeply up from the squat, one foot steps back and the hips settle between the feet, so the lean back
    // has something under it.
    const brace = Math.max(0, Math.min(1, (lift - 0.35) / 0.45));
    this.braced += (this.squat * brace * brace * (3 - 2 * brace) - this.braced) * Math.min(1, dt * 6);
    // A short stance tap should not throw both feet forward, then
    // straight back. Let the base follow the weight of the pelvis.
    const goal = THREE.MathUtils.smoothstep(this.squat, 0.1, 1);
    const loaded = m.stance === "crouch" && m.grounded && !m.traverse;
    this.crouchBase += (goal - this.crouchBase) * (1 - Math.exp(-dt * (loaded ? 13 : 17)));
    if (this.crouchBase < 0.001 && goal === 0) this.crouchBase = 0;
    const base = Math.min(this.crouchBase, this.squat * 1.6);
    // If a stride or stand interrupts the transfer, ease out the
    // remaining constraint without replaying the step backwards.
    if (this.plantSide !== -1) {
      if (!still || !loaded || this.plantWeight < 1) this.plantWeight = Math.max(0, this.plantWeight - dt * 7);
      else this.plantBase = base;
      if (!this.plantWeight || base > 0.999 || !base) this.plantSide = -1;
    }
    // The strafe clips already spread the legs in flight.
    this.crouchTravel += ((still ? 0 : 1) - this.crouchTravel) * Math.min(1, dt * 8);
    if (base > 0) this.pivotFeet.update(dt, m.yaw, still && m.stance === "crouch");
    else this.pivotFeet.reset();
    if ((this.braced > 0.01 || base > 0) && this.hips && this.legs[0]?.length >= 3 && this.legs[1]?.length >= 3) {
      const back = _u1.set(Math.sin(m.yaw), 0, Math.cos(m.yaw));
      for (let k = 0; k < 2; k++) {
        this.legs[k][2].bone.getWorldPosition(_uAt[k]);
        this.legs[k][2].bone.getWorldQuaternion(_uTurn[k]);
      }
      // A wide stance already supports the upward lean. The narrow
      // clip's full back step would drive the rear knee into the floor.
      const braceStep = this.braced * (1 - 0.78 * base);
      const hip = this.hips.getWorldPosition(_u2).addScaledVector(back, BRACE_HIPS * braceStep);
      // Widen the existing stagger, then solve each knee to its own
      // side. Preserve animated ankle pitch, foot lift and stride timing.
      const open = _u3.set(Math.cos(m.yaw), 0, -Math.sin(m.yaw));
      // The stance clip is authored behind the actor origin. Bring
      // the entire base under the eye before applying planted foot yaw.
      const centre = 0.205 * base;
      hip.addScaledVector(back, 0.035 * base - centre);
      // The fast crouch clip raises the belt by a handspan as soon as
      // it blends in. Compress only that extra rise, retaining the bob
      // and the swing foot path. Leave transitions free to stand up.
      const rise = THREE.MathUtils.clamp(hip.y - this.root.position.y - 0.565, 0, 0.15);
      hip.y -= BRACE_DROP * braceStep + (0.045 + 0.7 * rise * base) * base;
      this.hips.position.copy(this.hips.parent!.worldToLocal(hip));
      _uAt[1].addScaledVector(back, BRACE_STEP * braceStep);
      for (let k = 0; k < 2; k++) {
        const leg = this.legs[k];
        if (base > 0) {
          const side = k ? base : -base;
          _uAt[k].addScaledVector(open, (0.115 - 0.075 * this.crouchTravel) * side).addScaledVector(back, -centre);
          const pivot = this.pivotFeet.offset[k] * base;
          if (pivot) {
            _uAt[k].sub(this.root.position).applyAxisAngle(UP, pivot).add(this.root.position);
            _uTurn[k].premultiply(_uQ1.setFromAxisAngle(UP, pivot));
          }
          if (this.plantSide !== -1) {
            const progress =
              k === this.plantSide
                ? THREE.MathUtils.smoothstep(this.plantBase, 0, 0.63)
                : 1 - THREE.MathUtils.smoothstep(Math.sqrt(1 - this.plantBase), 0, 0.48);
            const at = _uAt[k],
              start = this.standingAnkles[k];
            at.x += (this.root.position.x + start.x - at.x) * (1 - progress) * this.plantWeight;
            at.z += (this.root.position.z + start.z - at.z) * (1 - progress) * this.plantWeight;
            at.y += 0.02 * Math.sin(progress * Math.PI) ** 2 * this.plantWeight;
          }
          const pole = leg[1].bone.getWorldPosition(_u4).sub(leg[0].bone.getWorldPosition(_u2));
          pole.addScaledVector(open, 0.088 * side);
          if (pivot) pole.applyAxisAngle(UP, pivot * 0.65);
          this.reach(leg, _uAt[k], pole);
        } else this.reach(leg, _uAt[k]);
        leg[2].bone.quaternion.copy(leg[2].bone.parent!.getWorldQuaternion(_uQ1).invert().multiply(_uTurn[k]));
      }
    }
    if (this.head && this.leanBones.length && !m.traverse) this.headOverFeet(m.yaw);
    // Return the rear leg before solving against the landing.
    if (this.strokeReturn > 0 && m.grounded && !m.traverse) {
      for (const leg of this.legs)
        if (leg.length >= 3) this.strokeCycle.landStroke(this.root, leg[0].bone, leg[2].bone, 0.24 - this.strokeReturn);
    }
    if (this.land && m.grounded && !m.traverse) this.footing();
    this.part();
    this.clearStrideCloth(m, dt);
    this.liftStep(m, dt);
    const exiting = this.strideExit > 0;
    this.easeAnkles(m, dt);
    this.dressedSupport.syncSkin();
    if (this.hips) this.dressedSupport.stand(this.land, this.tilt);
    this.dressedSupport.stopAt(dt, m.forward, m.right, m.pushing && m.grounded && !m.traverse);
    const descending = !m.grounded && !m.rising && !m.traverse;
    const clearance = this.dressedSupport.landing(descending, dt);
    const floor =
      this.dressedSupport.floorAt(this.root.position.y, !!m.traverse) - (descending && !initialDrop ? clearance : 0);
    if (m.grounded || descending || m.traverse) {
      const surface = m.traverse
        ? this.dressedSupport.climbSurface(floor, this.root.position.y, m.traverse)
        : this.land;
      for (const side of [0, 1] as const) {
        const leg = this.legs[side];
        if (leg.length < 3) continue;
        // Limiting a fast ankle roll changes the toe height. Recheck the
        // sole against the same previous-frame joint limits before saving.
        this.dressedSupport.clearKnee(leg[0].bone, side, this.root.position, m.yaw, m.traverse);
        let residual = 0;
        for (let pass = 0; pass < 3; pass++) {
          const lift = this.dressedSupport.boot(leg[0].bone, side, floor, surface) + this.swingClearance(side, pass);
          if (pass && lift < 0.001) break;
          if (lift > 0) {
            // Preserve the world rotation of the planted foot. Solve
            // below the hips to keep the torso and both wrists unchanged.
            const foot = leg[2].bone,
              at = foot.getWorldPosition(_uAt[side]);
            const rotation = foot.getWorldQuaternion(_uTurn[side]);
            at.y += lift;
            this.reach(leg, at);
            foot.quaternion.copy(foot.parent!.getWorldQuaternion(_uQ1).invert().multiply(rotation));
          }
          if (!this.dressedSupport.constrain(side, leg, dt)) break;
          if (pass === 2) residual = this.dressedSupport.boot(leg[0].bone, side, floor, surface);
        }
        const foot = leg[2].bone;
        const goal = this.dressedSupport.stride(leg[0].bone, foot, side, dt, floor, this.root.position, residual);
        if (goal) {
          const rotation = foot.getWorldQuaternion(_uTurn[side]);
          this.reach(leg, goal);
          foot.quaternion.copy(foot.parent!.getWorldQuaternion(_uQ1).invert().multiply(rotation));
        }
        if (goal) this.dressedSupport.finishStep(side, leg, dt, floor, surface);
      }
      // Shortening a wide step or lifting the advancing foot can move
      // a shin back across the other one after the first separation.
      const check = exiting || this.interruptedStride || this.stepLift || this.strideLoop;
      if (check) this.part(dt, exiting);
      // A fast turn can shorten both steps while the thighs are folded.
      // Keep the suspension phase of the run, easing the pelvis down
      // with the lower boot only near the top of that arc.
      if (m.sprinting && m.grounded && !m.traverse && this.hips && this.strideLoop) {
        let gap = Infinity;
        for (let side = 0; side < 2; side++) {
          const leg = this.legs[side];
          for (let k = 2; k < leg.length; k++) {
            const at = leg[k].bone.getWorldPosition(_pA);
            gap = Math.min(gap, at.y - this.under(at) - leg[k].clear);
          }
        }
        if (gap > 0.068 && Number.isFinite(gap)) {
          const hip = this.hips.getWorldPosition(_pA);
          hip.y -= Math.min(0.038, 0.5 * (gap - 0.068)) * THREE.MathUtils.smoothstep(gap, 0.068, 0.112);
          this.hips.position.copy(this.hips.parent!.worldToLocal(hip));
        }
      }
      // Commit both legs together so next tick starts from the pose shown.
      for (const side of [0, 1] as const) {
        const leg = this.legs[side];
        if (leg.length < 3) continue;
        if (check && this.strideWidth) {
          // The new ankle path can rotate the toe into the ground
          // after the initial sole pass. Recheck before limiting it.
          const lift = this.dressedSupport.boot(leg[0].bone, side, floor, surface);
          if (lift >= 0.004) {
            const at = leg[2].bone.getWorldPosition(_uAt[side]);
            at.y += lift;
            this.reach(leg, at);
          }
        }
        if (check) this.dressedSupport.finishStep(side, leg, dt, floor, surface);
        this.dressedSupport.endStride(leg[2].bone, side, dt, this.root.position);
        this.dressedSupport.remember(side, leg);
      }
    } else if (exiting) {
      // These poses have no standing sole pass. Keep the same joint
      // limits through the handover.
      for (const side of [0, 1] as const) {
        const leg = this.legs[side];
        if (leg.length < 3) continue;
        if (m.grounded) {
          const foot = leg[2].bone;
          const lift = this.dressedSupport.boot(leg[0].bone, side, this.root.position.y, this.land);
          if (lift > 0) {
            const at = foot.getWorldPosition(_uAt[side]);
            const rotation = foot.getWorldQuaternion(_uTurn[side]);
            at.y += lift;
            this.reach(leg, at);
            foot.quaternion.copy(foot.parent!.getWorldQuaternion(_uQ1).invert().multiply(rotation));
          }
          this.dressedSupport.finishStep(side, leg, dt, this.root.position.y, this.land);
        } else this.dressedSupport.constrain(side, leg, dt);
      }
      // Commit a pair only after both ankle targets and both angular
      // limits have been applied, including the final tick of the blend.
      this.part(dt, true);
      for (const side of [0, 1] as const) {
        const leg = this.legs[side];
        if (leg.length >= 3) this.dressedSupport.remember(side, leg);
      }
      this.dressedSupport.resetStride();
    } else {
      this.dressedSupport.releaseFeet();
      this.dressedSupport.resetStride();
    }
    this.react(dt, m);
    return this.reaction || this.currentName;
  }

  /** Blends out any jump in the pose. Whatever chose the new pose (a clip change, a cut, the body snapping round to the aim),
   *  the difference from the pose shown last frame is kept as an offset and faded over SETTLE. The hips are compared in
   *  world space, so handing a turn from the clip to the root, which changes nothing on screen, leaves no offset. */
  private smooth(dt: number): void {
    const hips = this.hips;
    if (!hips) return;
    const parent = hips.parent!.getWorldQuaternion(_sParent);
    // Position is taken relative to the root, which travels with the player.
    const worldQ = hips.getWorldQuaternion(_sQ),
      worldP = hips.getWorldPosition(_sP).sub(this.root.position);
    if (this.jumped && this.hipsLast.known) {
      for (let i = 0, bs = this.bones; i < bs.length; i++) {
        const b = bs[i];
        b.offset.copy(b.last).multiply(_sT.copy(b.bone.quaternion).invert());
      }
      this.hipsOffset.q.copy(this.hipsLast.q).multiply(_sT.copy(worldQ).invert());
      this.hipsOffset.p.copy(this.hipsLast.p).sub(worldP);
      this.settle = SETTLE;
    }
    this.jumped = false;
    if (this.settle > 0) {
      // Repeated steering can change gait every tenth of a second.
      // Let the pose offset decay within one crossfade on those steps.
      const priorBlend = THREE.MathUtils.smoothstep(this.settle, 0, SETTLE);
      const cadence = this.interruptedStride > 0 && this.strideLoop && this.centred.has(this.currentName);
      // The outside foot must travel around the hip on a sideways roll.
      this.settle = Math.max(0, this.settle - dt * (cadence ? SETTLE / FADE : 1));
      const t = this.settle / SETTLE,
        k = t * t * (3 - 2 * t);
      // A moving stop target changes both hip height and knee bend.
      // Consume only the elapsed fraction of the remaining blend. For a
      // stationary target this traces the same smoothstep at any rate.
      // The stop ends with the left foot first. While the sole solve
      // keeps the ankle lanes apart, approach that stop from the last
      // displayed leg. Without that constraint, blending the moving
      // target twice can swap shins on a quick return to the jog.
      const coasting = this.brakingSprint && this.strideWidth > 0 && this.currentName.endsWith("_Zero_Stop_L_F");
      const remaining = coasting ? k / priorBlend : 0;
      for (let i = 0, bs = this.bones; i < bs.length; i++) {
        const b = bs[i];
        if (coasting && b.leg) b.bone.quaternion.slerp(b.last, remaining);
        else b.bone.quaternion.premultiply(_sT.identity().slerp(b.offset, k));
      }
      worldQ.premultiply(_sT.identity().slerp(this.hipsOffset.q, k));
      worldP.addScaledVector(this.hipsOffset.p, k);
      hips.quaternion.copy(parent.invert().multiply(worldQ));
      hips.position.copy(hips.parent!.worldToLocal(_sP2.copy(worldP).add(this.root.position)));
    }
    for (let i = 0, bs = this.bones; i < bs.length; i++) {
      const b = bs[i];
      b.last.copy(b.bone.quaternion);
    }
    this.hipsLast.q.copy(worldQ);
    this.hipsLast.p.copy(worldP);
    this.hipsLast.known = true;
  }

  /** The height of the land under a point, or of the floor the body stands on. */
  private under(at: THREE.Vector3): number {
    return this.land ? this.land(at.x, at.z) : this.root.position.y;
  }

  /** On a slope each foot is moved up or down by what the land under it differs from level, and the hips come down
   *  as far as the lower foot needs, so the uphill foot is not buried and the downhill one does not hang. */
  private footing(): void {
    const hips = this.hips,
      land = this.land;
    if (!hips || !land) return;
    const base = this.root.position.y,
      feet = _feet,
      targets = _fT;
    feet.length = 0;
    for (let i = 0; i < Math.min(2, this.legs.length); i++) if (this.legs[i].length >= 3) feet.push(this.legs[i]);
    // A trailing boot in the water has no dry slope to stand on. Blend
    // the ground target in as the legs come back beneath the hips.
    const load = this.strokeReturn > 0 ? THREE.MathUtils.smoothstep(0.24 - this.strokeReturn, 0.03, 0.24) : 1;
    for (let i = 0; i < feet.length; i++) {
      const at = feet[i][2].bone.getWorldPosition(targets[i]);
      at.setY(at.y + (land(at.x, at.z) - base) * load);
    }
    let low = 0;
    for (let i = 0; i < feet.length; i++) low = Math.min(low, targets[i].y - feet[i][2].bone.getWorldPosition(_fP).y);
    const drop = Math.max(-0.4, low);
    if (drop < -1e-4) {
      const moved = hips.getWorldPosition(_fP);
      moved.y += drop;
      hips.position.copy(hips.parent!.worldToLocal(moved));
    }
    for (let i = 0; i < feet.length; i++) {
      const leg = feet[i];
      this.reach(leg, targets[i]);
      // The toe hangs below the ankle on a foot pointed downhill: the foot comes up by what the toe is under by.
      const toe = leg[3]?.bone.getWorldPosition(_fP);
      const sunk = toe ? land(toe.x, toe.z) + (leg[3].clear ?? 0) - toe.y : 0;
      if (sunk > 0.005) this.reach(leg, targets[i].setY(targets[i].y + sunk));
    }
    feet.length = 0;
  }

  /** Puts a foot at a point in the world by turning the thigh and shin; the knee keeps to the side it was bent to. */
  transferReach(side: "l" | "r", goal: THREE.Vector3, pole: THREE.Vector3) {
    this.reach(this.legs[side === "l" ? 2 : 3], goal, pole);
  }
  private reach(leg: { bone: THREE.Object3D }[], target: THREE.Vector3, toward?: THREE.Vector3): void {
    const [thigh, calf, foot] = leg.map((c) => c.bone);
    const a = thigh.getWorldPosition(_hA),
      b = calf.getWorldPosition(_hB),
      c = foot.getWorldPosition(_hC);
    const l1 = a.distanceTo(b),
      l2 = b.distanceTo(c),
      to = _hTo.copy(target).sub(a);
    const d = Math.max(0.05, Math.min((l1 + l2) * 0.999, to.length()));
    to.normalize();
    const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d),
      out = Math.sqrt(Math.max(0, l1 * l1 - along * along));
    const pole = toward ? _hPole.copy(toward) : _hPole.copy(b).sub(a);
    pole.addScaledVector(to, -pole.dot(to));
    if (pole.lengthSq() < 1e-6) pole.set(0, 0, 1).applyQuaternion(this.root.quaternion).addScaledVector(to, -to.z);
    const knee = _hKnee.copy(a).addScaledVector(to, along).addScaledVector(pole.normalize(), out);
    this.swing(thigh, a, b, knee);
    this.swing(calf, calf.getWorldPosition(_hFrom), foot.getWorldPosition(_hWas), _hNow.copy(a).addScaledVector(to, d));
  }

  /** Turns a bone about its world position so the point `was` comes round to `now`, as seen from `from`. */
  private swing(bone: THREE.Object3D, from: THREE.Vector3, was: THREE.Vector3, now: THREE.Vector3): void {
    const turn = _wTurn.setFromUnitVectors(_wA.copy(was).sub(from).normalize(), _wB.copy(now).sub(from).normalize());
    bone.quaternion.copy(
      bone.parent!.getWorldQuaternion(_wQ1).invert().multiply(turn).multiply(bone.getWorldQuaternion(_wQ2)),
    );
  }

  /** Keep the trouser folds and the full length of the boots apart
   * during a step. Centre-line capsules end at the ankle and miss the
   * crossing on the inside of the knee as the other foot swings past.
   * Work before the ankle limiter and the dressed sole solve. */
  private clearStrideCloth(m: LocomotionInput, dt: number): void {
    if (!this.dressedCarry || !m.grounded || m.traverse || !this.legs[0]?.[3] || !this.legs[1]?.[3]) {
      this.strideWidth = this.bootRoom = 0;
      return;
    }
    const moving =
      this.strideLoop ||
      (m.pushing && (m.forward || m.right)) ||
      (this.brakingSprint && this.settle > 0.105 && this.currentName.endsWith("_Zero_Stop_L_F"));
    const width = (this.strideWidth = moving
      ? Math.min(1, this.strideWidth + dt * 12)
      : Math.max(0, this.strideWidth - dt * 6));
    if (!width) {
      this.bootRoom = 0;
      return;
    }

    const left = _pL,
      right = _pR;
    for (let k = 0; k <= 1; k++) {
      this.legs[0][k].bone.getWorldPosition(left[k]);
      this.legs[1][k].bone.getWorldPosition(right[k]);
    }
    const side = _pAway.subVectors(left[0], right[0]);
    side.y = 0;
    side.normalize();
    // The two widest bands on this outfit are 106 and 150 mm
    // below the hip. Move mostly at the knee, retaining foot pitch.
    const outer = _pA
      .lerpVectors(left[0], left[1], 0.15 / 0.434)
      .distanceTo(_pB.lerpVectors(right[0], right[1], 0.15 / 0.434));
    const inner = _pA.lerpVectors(left[0], left[1], 0.245).distanceTo(_pB.lerpVectors(right[0], right[1], 0.245));
    const shortfall = Math.max(0.227 - outer, 0.9 * (0.223 - inner));
    const knee = width * THREE.MathUtils.clamp((0.5 * shortfall * 1.45) / 0.15, 0.022, 0.128);
    for (let i = 0; i < 2; i++) {
      const leg = this.legs[i],
        foot = leg[2].bone,
        p = i ? right : left;
      const offset = i ? -knee : knee;
      const turn = foot.getWorldQuaternion(_pQ1);
      const pole = _pA.subVectors(p[1], p[0]).addScaledVector(side, 0.434 * offset);
      const goal = foot.getWorldPosition(_pB).addScaledVector(side, 0.176 * offset);
      this.reach(leg, goal, pole);
      foot.quaternion.copy(foot.parent!.getWorldQuaternion(_pQ2).invert().multiply(turn));
      for (let j = 1; j < 3; j++) leg[j].bone.getWorldPosition(p[j]);
      this.bootEnds(i, p);
    }
    let room = 0;
    for (let i = 0; i < 2; i++)
      for (let j = 0; j < 2; j++) {
        nearest(left[i ? 4 : 1], left[2 + i], right[j ? 4 : 1], right[2 + j], _pX, _pY);
        room = Math.max(room, (i || j ? 0.188 : 0.176) - _pX.distanceTo(_pY));
      }
    // Spread in the pelvis frame. The nearest point can jump from
    // heel to toe, so let the separation decay slower than it grows.
    const want = THREE.MathUtils.clamp(room * 0.55, 0.009, 0.062);
    this.bootRoom += THREE.MathUtils.clamp(want - this.bootRoom, -0.48 * dt, 0.96 * dt);
    let spread = width * this.bootRoom;
    // Longitudinally separated boots can still swap sides at the
    // brake. Measure across the direction of travel, independent of the
    // pelvis roll. Keep each ankle half a heel width on its own side.
    if (this.brakingSprint && this.dir === "F" && m.stance === "stand") {
      const yaw = (this.bodyYaw ?? m.yaw) + this.trail,
        c = Math.cos(yaw),
        s = Math.sin(yaw);
      const gap = (right[2].x - left[2].x) * c - (right[2].z - left[2].z) * s;
      const axis = s * side.z - c * side.x;
      spread = Math.max(spread, width * THREE.MathUtils.clamp(((0.072 - gap) * 0.5) / Math.max(0.7, axis), 0, 0.1));
    }
    this.swing(this.legs[0][0].bone, left[0], left[2], _pA.copy(left[2]).addScaledVector(side, spread));
    this.swing(this.legs[1][0].bone, right[0], right[2], _pB.copy(right[2]).addScaledVector(side, -spread));
  }

  // Extend the ankle-to-ball line to the toe cap and heel.
  private bootEnds(side: number, p: THREE.Vector3[]): void {
    this.legs[side][3].bone.getWorldPosition(p[3]);
    p[4].lerpVectors(p[2], p[3], -0.41);
    p[4].y = p[2].y - 0.061;
    p[3].lerp(p[2], -0.49);
  }

  /** Keeps the legs out of each other. Where the thigh or shin of one comes closer to the other's than their thickness
   *  allows, both legs are swung apart at the hip by half the overlap each. A blend between two poses, or a clip played
   *  on a body it was not made for, will otherwise pass one leg through the other. */
  private part(dt?: number, transition = false): void {
    const [l, r] = this.legs;
    if (!l || !r || l.length < 3 || r.length < 3) return;
    const L = _pL,
      R = _pR,
      a = _pA,
      b = _pB;
    // Alternate separation with the existing rotation limit. If one
    // thigh reaches its limit the other can finish making space.
    const recheck = dt !== undefined;
    let limited = false;
    // A bent knee can still move after the ankle reaches its speed
    // limit. Iterate both constraints only on those exit poses and
    // leave the last two passes for separation and joint limits.
    const travelPasses = transition ? 12 : 0;
    for (let pass = 0; pass < (transition ? travelPasses + 2 : limited ? 5 : 2); pass++) {
      for (let k = 0; k < 3; k++) {
        l[k].bone.getWorldPosition(L[k]);
        r[k].bone.getWorldPosition(R[k]);
      }
      let worst = 0;
      a.copy(L[0]);
      b.copy(R[0]);
      for (let i = 0; i < 2; i++)
        for (let j = 0; j < 2; j++) {
          nearest(L[i], L[i + 1], R[j], R[j + 1], _pX, _pY);
          const over = LEG_GAP[i + j] - _pX.distanceTo(_pY);
          if (over > worst) {
            worst = over;
            a.copy(_pX);
            b.copy(_pY);
          }
        }
      if (recheck && this.strideWidth && l[3] && r[3]) {
        // On a direction change the shortened swing can miss the
        // original clearance corridor. Test only the inner spans.
        this.bootEnds(0, L);
        this.bootEnds(1, R);
        _pX.lerpVectors(L[0], L[1], 0.3);
        _pY.lerpVectors(R[0], R[1], 0.3);
        const pinch = 0.201 - _pX.distanceTo(_pY);
        if (pinch > worst) {
          worst = pinch;
          a.copy(_pX);
          b.copy(_pY);
        }
        for (let i = 0; i < 2; i++)
          for (let j = 0; j < 2; j++) {
            nearest(L[i ? 4 : 1], L[2 + i], R[j ? 4 : 1], R[2 + j], _pX, _pY);
            const over = 0.15 - _pX.distanceTo(_pY);
            if (over > worst) {
              worst = over;
              a.copy(_pX);
              b.copy(_pY);
            }
          }
      }
      // The first pass already solved contact. Reopen only a real loss
      // of separation after the ankle solve, not rounding at the boundary.
      if (worst <= 0 || (recheck && worst < (pass ? 0.00001 : 0.001))) return;
      const away = _pAway.copy(a).sub(b);
      // Centre lines that meet give no direction to part along: the last one used stands in.
      if (away.length() < 0.01) away.copy(this.partWas);
      else this.partWas.copy(away.normalize());
      for (let side = 0; side < 2; side++) {
        const leg = side ? r : l,
          joint = side ? R[0] : L[0],
          at = side ? b : a,
          dir = side ? -1 : 1;
        const reach = _pReach.copy(at).sub(joint);
        if (reach.length() < 0.08) continue;
        const axis = _pAxis.crossVectors(reach, away).multiplyScalar(dir);
        if (axis.lengthSq() < 1e-8) continue;
        const turn = _pTurn.setFromAxisAngle(axis.normalize(), Math.asin(Math.min(1, worst / 2 / reach.length())));
        const thigh = leg[0].bone;
        thigh.quaternion.copy(
          thigh.parent!.getWorldQuaternion(_pQ1).invert().multiply(turn).multiply(thigh.getWorldQuaternion(_pQ2)),
        );
        if (dt && pass < travelPasses) {
          // Resolve knee contact around the previous ankle. The same
          // travel bound must survive the separation pass, especially
          // at high refresh when it is smaller than the knee overlap.
          const foot = leg[2].bone,
            start = this.ankleStart[side];
          const goal = foot.getWorldPosition(_uAt[side]).sub(start);
          if (goal.lengthSq() > (7 * dt) ** 2) {
            const rotation = foot.getWorldQuaternion(_uTurn[side]);
            this.reach(leg, goal.setLength(7 * dt).add(start));
            foot.quaternion.copy(foot.parent!.getWorldQuaternion(_uQ1).invert().multiply(rotation));
          }
        }
        if (recheck && this.dressedSupport.constrain(side ? 1 : 0, leg, dt)) limited = true;
        if (transition) {
          const last = leg[2].bone.getWorldPosition(this.ankleTargets[side]).sub(this.ankleOrigin);
          last.y -= Math.max(0, side ? -this.stepLift : this.stepLift);
        }
      }
    }
  }

  /** Same release and recovery for the camera arms and the world body. */
  get climbWeight(): number {
    return this.free;
  }

  get climbProgress(): number {
    return this.prev?.traverse && this.current
      ? Math.min(1, this.prev.traverse.time / this.current.getClip().duration)
      : 1;
  }

  /** 1 when the weapon is held up on the aim, 0 when the arms belong to the movement (sprint, climb). */
  get weaponUp(): number {
    return this.armWeight * (1 - this.free);
  }

  /** The crossfade begun this frame from `from` to the current clip is put `by` seconds further in (less far if negative). */
  private fadeFrom(from: THREE.AnimationAction | null, by: number): void {
    for (const a of [from, this.current] as unknown as ({ _weightInterpolant: THREE.Interpolant | null } | null)[]) {
      const p = a?._weightInterpolant?.parameterPositions;
      if (p) {
        p[0] -= by;
        p[1] -= by;
      }
    }
  }
  /** The gun hand alone: 1 while it holds the weapon up, which it keeps doing through a climb. */
  get gunUp(): number {
    return this.armWeight;
  }
  /** How far the trigger finger's pose is one fitted to the held gun and takes no further turn. */
  get ownTrigger(): number {
    return this.triggerFit;
  }
  private triggerFit = 0;
  /** How far the rifle grip's own fingers are on: eased, so drawing a rifle with no pack hold is not a cut. */
  private rifleGrip = 0;
  /** The rifle grip as fitted to the gun model the fore-end point is on, or the bought poses' own where it has no fit. */
  private fitGun(): void {
    const first = this.fitFor === undefined;
    this.fitFor = this.fore;
    const fit = this.fore?.parent ? RIFLE_FIT[this.fore.parent.name] : undefined;
    this.fitShift.fromArray(fit?.shift ?? [0, 0, 0]);
    this.rifleQ = this.rifleFingers.map((f) => {
      const q = fit?.fingers[f.bone.name];
      return q ? new THREE.Quaternion().fromArray(q) : f.q;
    });
    this.rifleFingers.forEach((f, i) => {
      const h = this.rifleHeld[i];
      h.on = !!fit?.fingers[f.bone.name];
      if (first) {
        h.q.copy(this.rifleQ[i]);
        h.w = h.on ? 1 : 0;
      }
    });
  }

  /** Brings the support hand back onto the weapon, after the arms have been aimed: called last in the frame. */
  support(): THREE.Object3D | undefined {
    if (this.fullBody) return;
    this.supportHold(this.handTo);
    if (this.shoreDraw && this.shoreArt && this.fore?.parent && this.gripWeight > 0.01) {
      const motion = this.shoreArt;
      motion.pose(
        this.shoreDraw,
        this.fore.parent,
        this.legs[2][2].bone,
        this.legs[3][2].bone,
        this.gripWeight,
        (side, goal, pole) => this.transferReach(side, goal, pole),
      );
    }
    this.climbArm.apply(this.actionDt, this.free);
    const tr = this.prev?.traverse;
    if (tr?.ledge !== undefined && tr.clip.includes("Climb_")) this.plantPalm(tr.ledge, tr.heading);
    else if (tr?.palm && tr.clip === "Mantle_Step_32_Over") this.pushWall(tr.palm, tr.heading);
    else this.plantPhase = -1;
    this.palmArm.apply(this.actionDt, this.plantPhase >= 0 ? 1 : 0, true);
  }

  // The shoulder rises above arm's reach by mid-vault. Press on
  // the approach, then let the hand peel off as the knee comes over.
  private pushWall(point: THREE.Vector3, heading: number) {
    const phase = this.climbProgress,
      smooth = THREE.MathUtils.smoothstep;
    const weight = smooth(phase, 0, 0.25) * (1 - smooth(phase, 0.31, 0.75));
    const arm = this.legs[2],
      hand = arm[2]?.bone;
    this.plantPhase = -1;
    if (!weight || !hand || !this.pushPalm || hand.getWorldScale(_gNear).x < 0.001) return;
    this.plantPhase = phase;
    const wrist = hand.getWorldPosition(_gAt);
    const facing = _gQ1.setFromAxisAngle(UP, heading).multiply(this.pushPalm.down);
    const orientation = hand.getWorldQuaternion(_gQ2).slerp(facing, weight);
    this.reach(arm, wrist.lerp(point, weight));
    hand.quaternion.copy(hand.parent!.getWorldQuaternion(_gQ3).invert().multiply(orientation));
    this.pushPalm.open(weight);
  }

  // The clip was made for a fixed ledge. For a different height settle
  // the palm at the measured surface and turn the fingers along it. Keep
  // the elbow plane from the clip and ease off before the hand recovers.
  private plantPalm(ledge: number, heading: number) {
    const phase = this.climbProgress,
      smooth = THREE.MathUtils.smoothstep;
    const weight = smooth(phase, 0.07, 0.45) * (1 - smooth(phase, 0.63, 0.97));
    const arm = this.legs[2];
    if (!weight || !arm[3]) {
      this.plantPhase = -1;
      return;
    }
    const hand = arm[2].bone,
      wrist = hand.getWorldPosition(_gAt);
    const scale = hand.getWorldScale(_gNear).x;
    if (scale < 0.001) return; // The player's hidden upper body.
    const along = arm[3].bone.getWorldPosition(_gFar).sub(wrist).normalize();
    const flat = _gOn.copy(along).setY(0).normalize();
    const correction = _gQ1.setFromUnitVectors(along, flat);
    const orientation = _gQ2.identity().slerp(correction, weight).multiply(hand.getWorldQuaternion(_gQ3));
    // Acquire the spot during the reach, then keep it in world space
    // while the shoulder travels past it.
    if (this.plantPhase < 0.31 || phase < this.plantPhase) {
      const ahead = _gT.set(-Math.sin(heading), 0, -Math.cos(heading));
      this.plant.copy(wrist).addScaledVector(ahead, 0.167);
      this.plant.y = ledge + 0.041;
    }
    this.plantPhase = phase;
    this.reach(arm, wrist.lerp(this.plant, weight));
    hand.quaternion.copy(hand.parent!.getWorldQuaternion(_gQ3).invert().multiply(orientation));
  }

  private supportHold(handTo: THREE.Object3D | null): void {
    const gunHand = this.legs[3]?.[2]?.bone,
      arm = this.legs[2];
    if (!gunHand || !arm || arm.length < 3 || this.gripWeight < 0.01) return;
    // No pass over the whole body: each world transform read brings its own chain up to date, the same numbers a pass
    // gives, and the renderer's pass brings the rest. Only the support arm's chain is turned here.
    const hand = arm[2].bone,
      at = hand.getWorldPosition(_gAt);
    // The elbow is kept out to the side and down: left where it was it can end up inside the chest.
    const out = _gOut
      .set(1, 0, 0)
      .applyQuaternion(this.root.getWorldQuaternion(_gQ1))
      .multiplyScalar(0.8)
      .addScaledVector(UP, -1);
    // Fade the bend direction with the wrist target. A full IK pole on
    // the last few percent of a release displaced the elbow.
    // On the bank, release the previous elbow plane with the wrist.
    const shore = THREE.MathUtils.smoothstep(this.strokeReturn, 0.03, 0.24);
    if ((this.free > 0 || shore > 0) && this.gripWeight < 1) {
      const bend = arm[1].bone.getWorldPosition(_gElbow).sub(arm[0].bone.getWorldPosition(_gShoulder)).normalize();
      out.normalize().lerp(bend, Math.max(shore, this.free));
    }
    const to = handTo ?? this.fore;
    // A long gun: the pose already turns the hand to cup the fore end; the wrist is brought under the point itself.
    if (!to) return;
    // On a rifle's handguard the wrist takes the bought poses' turn, and the palm is placed as the hand will be turned.
    const cup = !handTo;
    // A pack's own hold is placed here too: its clips are made on the pack's arms, longer than the soldier's.
    const weight = this.gripWeight;
    const palm = hand
      .getWorldPosition(_gPalm)
      .lerp(arm[3] ? arm[3].bone.getWorldPosition(_gT) : at, 0.45)
      .sub(at);
    if (cup) {
      // A fore point that carries the hand's turn (the gun's own, as its pack holds it) gives it in place of the bought poses'.
      const turn = to.userData.hand
          ? to.getWorldQuaternion(_gQ2)
          : gunHand.getWorldQuaternion(_gQ2).multiply(this.rifleTurn),
        undo = hand.getWorldQuaternion(_gQ1).invert();
      palm.applyQuaternion(undo).applyQuaternion(turn);
      // The palm's middle is bone, under a palm's thickness of glove: it is held that far off the point, out the back of the hand.
      const [index, pinky] = this.knuckles;
      if (index && pinky) {
        const across = index
          .getWorldPosition(_gFar)
          .sub(pinky.getWorldPosition(_gNear))
          .applyQuaternion(undo)
          .applyQuaternion(turn);
        palm.addScaledVector(
          _gT.copy(palm).cross(across).normalize(),
          PALM_DEPTH * this.root.getWorldScale(_gShoulder).x,
        );
      }
    }
    // A fore end further off than the arm is long: the hand takes the gun nearer the
    // grip instead, at the first point along it that the arm reaches.
    const shoulder = arm[0].bone.getWorldPosition(_gShoulder),
      elbow = arm[1].bone.getWorldPosition(_gElbow);
    const length = (shoulder.distanceTo(elbow) + elbow.distanceTo(at)) * 0.97;
    const far = to.getWorldPosition(_gFar),
      near = gunHand.getWorldPosition(_gNear),
      on = _gOn.copy(far);
    for (let t = 0; t <= 0.7 && on.distanceTo(shoulder) > length; t += 0.05) on.lerpVectors(far, near, t);
    on.sub(palm);
    if (cup)
      on.add(
        _gT
          .copy(this.fitShift)
          .applyQuaternion(gunHand.getWorldQuaternion(_gQ3))
          .multiplyScalar(this.root.getWorldScale(_gNear).x),
      );
    at.lerp(on, weight);
    this.reach(arm, at, out);
    if (cup)
      hand.quaternion.copy(
        hand.parent!.getWorldQuaternion(_gQ3).invert().multiply(hand.getWorldQuaternion(_gQ1).slerp(_gQ2, weight)),
      );
  }

  /** Return borrowed visibility before the selector writes its next set
   *  of holders, including changes on a restart or the last swim frame. */
  releaseHeld(): void {
    this.strokeCycle.releaseHeld();
  }

  /** Points `gun` (held in the right hand) down the line `yaw` and `pitch` look along, after update and before support.
   *  The arms are swung as one about the top of the chest; the torso and head keep the pose the movement gave them. */
  aimArms(gun: THREE.Object3D, yaw: number, pitch: number): void {
    this.aimBarrel(gun, yaw, pitch);
    this.kickYaw = yaw;
    this.kickPitch = pitch;
  }

  /** The shots' kick, on the finished pose: back through the chest, the neck giving way to half of it, the gun hand up and
   *  toward the shoulder on the elbow, and the support hand with the gun. Called last, after the hold is found and the
   *  arms' turns are limited, so where the hands hold never turns on a few mm of kick. */
  takeKick(): void {
    const yaw = this.kickYaw,
      pitch = this.kickPitch,
      arm = this.legs[3],
      hand = arm?.[2]?.bone,
      off = this.legs[2]?.[2]?.bone,
      shown = this.kickShown;
    if (!hand || !off) return;
    this.kick.step(this.actionDt);
    let turned = 0;
    for (const j of this.armsWere) {
      turned = Math.max(turned, j.bone.quaternion.angleTo(j.was));
      j.was.copy(j.bone.quaternion);
    }
    // The kick gets what the arms' own turns this picture leave of the limit, counted high: a bent elbow turns more for the
    // same push. With nothing left the kick stays as last drawn.
    const grip = this.gripWeight,
      up = this.fullBody ? 0 : this.weaponUp * grip,
      { climb, beat, held, jolt, give } = this.kick;
    const to = [
      (climb + beat) * up,
      (held + jolt) * up,
      (held * KICK_LEAN + jolt * KICK_JOLT + give * GIVE_LEAN) * up,
      give * GIVE_TURN * up,
    ];
    const turns = KICK_TURN * Math.abs(to[1] - shown[1]),
      left = Math.max(0, ARM_TURN * this.actionDt - 1.4 * turned),
      go = turns > left ? left / turns : 1;
    let still = true;
    for (let i = 0; i < 4; i++) {
      shown[i] += (to[i] - shown[i]) * go;
      if (Math.abs(shown[i]) > (i < 2 ? 0.01 : 0.0001)) still = false;
    }
    if (still) return;
    const [rise, push, lean, twist] = shown;
    hand.updateWorldMatrix(true, false);
    off.updateWorldMatrix(true, false);
    const holds = _kHold.copy(hand.matrixWorld).invert().multiply(off.matrixWorld);
    const right = _kRight.set(Math.cos(yaw), 0, -Math.sin(yaw));
    // The chest's turn draws the shoulder back; the head and the gun are kept out of it.
    const was = hand.getWorldPosition(_kWas),
      faced = hand.getWorldQuaternion(_kFaced);
    this.bend(UP, -twist);
    this.bend(UP, twist, this.neckBones);
    was.sub(hand.getWorldPosition(_kGoal));
    faced.premultiply(hand.getWorldQuaternion(_kHand).invert());
    this.bend(right, lean);
    this.bend(right, -KICK_NECK * lean, this.neckBones);
    const back = push / 1000,
      goal = hand.getWorldPosition(_kGoal).add(was);
    goal.x += Math.sin(yaw) * Math.cos(pitch) * back;
    goal.z += Math.cos(yaw) * Math.cos(pitch) * back;
    goal.y += rise * KICK_RISE - Math.sin(pitch) * back;
    const turn = _kTurn
      .setFromAxisAngle(right, rise * DEG - lean)
      .multiply(hand.getWorldQuaternion(_kHand))
      .multiply(faced);
    this.reach(arm, goal);
    hand.quaternion.copy(hand.parent!.getWorldQuaternion(_kHand).invert().multiply(turn));
    hand.updateWorldMatrix(true, false);
    holds.premultiply(hand.matrixWorld).decompose(goal, turn, _kRight);
    this.reach(this.legs[2], goal);
    off.quaternion.copy(off.parent!.getWorldQuaternion(_kHand).invert().multiply(turn));
  }

  /** The kick gone at once, what is left to come and what was last drawn: a cut to another moment or life. */
  stopKick(): void {
    this.kick.clear();
    this.kickShown.fill(0);
  }

  private aimBarrel(gun: THREE.Object3D, yaw: number, pitch: number): void {
    this.strokeCycle.present(gun);
    if (this.fullBody) return;
    const shoulders = this.shoulders,
      chest = shoulders[0]?.bone.parent;
    for (let i = 0; i < shoulders.length; i++) shoulders[i].bone.position.copy(shoulders[i].rest);
    const gunLock = this.gunUp;
    if (!chest || gunLock <= 0.01) return;
    // Each world transform read below brings its own chain up to date: no pass over the whole body is needed.
    const barrel = _mBarrel.set(0, 0, -1).applyQuaternion(gun.getWorldQuaternion(_mQ));
    const line = _mLine.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    // The slerp renormalises the turn.
    const turn = _mWhole.identity().slerp(swing(barrel, line, gunLock, _mTurn), 1);
    const pivot = chest.getWorldPosition(_mPivot),
      parentQ = chest.getWorldQuaternion(_mParent).invert();
    // In a climb only the gun arm swings: the support arm is left on the obstacle.
    const support = _mSupport.identity().slerp(turn, this.weaponUp / Math.max(gunLock, 1e-6));
    for (let i = 0; i < shoulders.length; i++) {
      const bone = shoulders[i].bone,
        swing = bone.name === "clavicle_l" ? support : turn;
      const at = bone.getWorldPosition(_mAt).sub(pivot).applyQuaternion(swing).add(pivot);
      bone.quaternion.copy(_mQ2.copy(parentQ).multiply(swing).multiply(bone.getWorldQuaternion(_mQ)));
      bone.position.copy(chest.worldToLocal(at));
    }
    const hand = this.gunHand;
    if (hand && this.free > 0) {
      // Keep the model out to the carrying side as the shoulder rolls
      // over the ledge. Let the wrist take the residual turn without
      // rotating the free arm away from the obstacle.
      const target = _mQ2.setFromEuler(_climbEuler.set(pitch + 0.08, yaw - 0.12, -0.24, "YXZ"));
      const turn = target.multiply(gun.getWorldQuaternion(_mQ).invert());
      const wrist = _mRoll.identity().slerp(turn, this.free).multiply(hand.getWorldQuaternion(_mQ));
      hand.quaternion.copy(hand.parent!.getWorldQuaternion(_mQ2).invert().multiply(wrist));
    }
  }

  /** Turns a bone to a heading by rotating the chain below it about the vertical, from the pose as it is now. */
  private face(
    bone: THREE.Object3D | null,
    forward: THREE.Vector3,
    chain: THREE.Object3D[],
    heading: number,
    limit: number,
  ): void {
    if (!bone) return;
    const f = _aF.copy(forward).applyQuaternion(bone.getWorldQuaternion(_aQ));
    const turn = wrap(heading - Math.atan2(f.x, f.z));
    if (Math.abs(turn) > 1e-3) this.bend(UP, Math.max(-limit, Math.min(limit, turn)), chain);
  }

  /** Rolls the torso until the head's middle is over the feet. */
  private headOverFeet(yaw: number): void {
    const head = this.head!,
      base = this.leanBones[0],
      right = _u2.set(Math.cos(yaw), 0, -Math.sin(yaw));
    const feet = this.root.getWorldPosition(_u4);
    // Only a little: a turn clip swings the head aside, and pulling it back over the feet would bend the back hard.
    const most = 0.15;
    // Each pass turns the whole chain by the angle seen from its lowest bone; the upper bones turn about higher points,
    // so the head falls a little short and the next pass closes most of what is left.
    let done = 0;
    for (let i = 0; i < 6; i++) {
      head.updateWorldMatrix(true, false);
      const at = _u1.fromArray(HEAD_MIDDLE).applyMatrix4(head.matrixWorld),
        from = base.getWorldPosition(_lFrom);
      const axis = _lAxis.set(-Math.sin(yaw), 0, -Math.cos(yaw)).normalize();
      const up = at.y - from.y,
        side = at.sub(feet).dot(right),
        baseSide = from.sub(feet).dot(right);
      if (up < 0.1) return;
      const turn = Math.atan2(-baseSide, up) - Math.atan2(side - baseSide, up);
      if (Math.abs(turn) < 1e-4) return;
      const step = Math.max(-most - done, Math.min(most - done, turn));
      if (Math.abs(step) < 1e-4) return;
      this.bend(axis, step);
      done += step;
    }
  }

  /** Rotates a chain of bones about a world axis, shared between them; the torso by default. */
  private bend(axis: THREE.Vector3, angle: number, chain: THREE.Object3D[] = this.leanBones): void {
    const step = _bStep.setFromAxisAngle(axis, angle / chain.length);
    const parent = _bParent;
    for (let i = 0; i < chain.length; i++) {
      const bone = chain[i];
      bone.parent!.getWorldQuaternion(parent);
      bone.quaternion.premultiply(_bT.copy(parent).invert().multiply(step).multiply(parent));
    }
  }
}
