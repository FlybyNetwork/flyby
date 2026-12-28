import type { MoveInput, MoveState, World } from "../sim/types.ts";
import {
  buttons,
  fromMoveInput,
  FIRE_MODE,
  MANUAL_RELOAD,
  SINGLE_FIRST,
  packInput,
  STANCES,
  wantGun,
} from "../sim/input.ts";
import { TICK } from "../sim/numbers.ts";
import { WEAPONS, type Fitted, type WeaponDef } from "../sim/weapons.ts";
import { loadWorld, OUT_LEN, PLAYER_LEN, playerViews } from "../../rules/js/host.ts";
import type { SimExports } from "../../rules/js/sim-wasm.ts";
import layout from "../../rules/js/layout.json";
import { dotSlot, FIT_SUPPRESSOR } from "../net/protocol.ts";
import type { Ask, Seen } from "../net/client.ts";

/** What one tick asks of the player: the movement keys and the exact view, and the gun's buttons. */
export interface TickAsk {
  move: MoveInput;
  pitch: number;
  fire: boolean;
  reload: boolean;
  ads: boolean;
  manualReload?: boolean;
  fireMode?: boolean;
  singleFirst?: boolean;
  seen?: Seen;
}
type Vec = [number, number, number];

/** Play mode's one player on the Rust rules: stepped each fixed tick through the wasm's host entries, read back for drawing. */
export interface PlaySim {
  now: MoveState;
  prev: MoveState;
  /** The last tick's shots as unit directions, and the eye they leave from. */
  shots: Vec[];
  /** When inside the last tick its shot was due, as a fraction of the tick (1 at its end); 0 without a shot. */
  shotAt: number;
  eye: Vec;
  dry: boolean;
  startedReload: boolean;
  finishedReload: boolean;
  /** Health lost on the last tick to a fall ending: a landing or a ledge caught on the way down. */
  fell: number;
  /** The gun in hand, as the rules hold it. */
  def: WeaponDef;
  ammo: number;
  /** The pool of the gun in hand's calibre; Infinity when the gun is endless. */
  reserve: number;
  reloading: number;
  /** The gun in hand's fire switch: true single shot, false full auto, null before its first tick in hand. */
  single: boolean | null;
  /** Shots this life. */
  lifeShots: number;
  /** The view's pitch as the rules stored it. */
  pitch: number;
  /** The view turn the last tick's recoil gave, radians (x right, y up): the host adds it to the view it sends next. */
  turn: { x: number; y: number };
  /** How far the rules have the gun aimed, 0 to 1: what the screen shows, not the key. */
  ads: number;
  /** How far the gun is down for a sprint, 0 up to 1 down, as the rules have it: no shot until it is 0. */
  lowered: number;
  health: number;
  armor: number;
  /** The armour vest's slots. */
  carrier: number;
  using: number;
  /** One tick. */
  tick(ask: TickAsk): void;
  /** One tick's outcome from the rules' out buffer of that tick, the block already that tick's: its shots, dry fire,
   *  reload and landing. tick() ends with it; online play
   *  calls it once per newly predicted tick after show(). */
  outcome(out: Float64Array, pushing: boolean): void;
  /** Online: the gun the inputs ask for, the block left as the prediction has it; null asks for none (the hand is the
   *  server's: a placing or a loadout gives it). */
  request(base: WeaponDef | null): void;
  /** The input one tick of `ask` is, as tick() packs it and online play sends it. */
  input(ask: TickAsk): Ask;
  /** Online: shows the netcode's predicted blocks (the tick last stepped and the one before) in place of stepping. */
  show(now: Float64Array, prev: Float64Array | null): void;
  /** The player's block as the rules hold it, live: read it, never keep it. */
  block(): Float64Array;
  /** The magazine of the gun in hand as its fittings make it. */
  readonly mag: number;
}

// The rules version this client was written for; the player block's slots are read by name from the table the Rust
// tests record (layout.json), under the layout version it names.
const RULES_VERSION = 156;
const NAMES = layout.names.split(",");
const slotOf = (name: string) => {
  const i = NAMES.indexOf(name);
  if (i < 0) throw new Error(`the rules' layout has no slot ${name}`);
  return i;
};
const S = {
  health: slotOf("health"),
  armor: slotOf("armor"),
  carrier: slotOf("carrier"),
  using: slotOf("using"),
  held: slotOf("gun.held"),
  queued: slotOf("queued"),
  dead: slotOf("dead"),
  ammo: slotOf("gun.ammo"),
  pools: slotOf("pools"),
  endless: slotOf("gun.endless"),
  reloading: slotOf("gun.reloading"),
  cooldown: slotOf("gun.cooldown"),
  single: slotOf("gun.single"),
  lifeShots: slotOf("life_shots"),
  weapon: slotOf("gun.weapon"),
  pitch: slotOf("pitch"),
  eye: slotOf("mv.eye"),
  version: slotOf("version"),
  ads: slotOf("ads"),
  lowered: slotOf("lowered"),
  ease: slotOf("mv.step_ease"),
  swim: slotOf("mv.swim_flat"),
  swimPitch: slotOf("mv.swim_pitch"),
  traverse: slotOf("mv.traverse"),
} as const;

export const fireModeShown = (p: Pick<PlaySim, "def" | "single">) =>
  p.def.mode === "auto" && p.single ? ("single" as const) : p.def.mode;
/** Whether the switch of the same gun turned since `was`: not a gun's first setting. */
export const switchTurned = (was: Pick<PlaySim, "def" | "single"> | null, p: Pick<PlaySim, "def" | "single">) =>
  !!was && was.def === p.def && was.single !== null && p.single !== null && was.single !== p.single;
/** The switch last heard: `turned` gives the switch when it turned since, `reset` starts a new life unheard. */
export function switchWatch() {
  let was: Pick<PlaySim, "def" | "single"> | null = null;
  return {
    turned(p: Pick<PlaySim, "def" | "single">) {
      const now = { def: p.def, single: p.single },
        t = switchTurned(was, now);
      was = now;
      return t ? now : null;
    },
    reset() {
      was = null;
    },
  };
}
/** Whether auto-reload asks for a reload this tick, as the reload key would: fire held on an empty magazine, the gun up
 *  (not swimming or sprinting), spare rounds, none under way and no item in use. The
 *  rules reload a fresh press on empty themselves unless MANUAL_RELOAD is sent. */
export const autoReloads = (
  on: boolean,
  fire: boolean,
  p: Pick<PlaySim, "ammo" | "reloading" | "reserve" | "lowered" | "using">,
) => on && fire && p.using < 0 && p.ammo === 0 && p.reloading === 0 && p.lowered === 0 && p.reserve > 0;
/** Whether a reload's scheduled sounds are cut at the end of a tick: one was heard going into it or started in it, none is
 *  under way now, and it did not finish. */
export const reloadCut = (heard: boolean, p: PlaySim) =>
  (heard || p.startedReload) && p.reloading === 0 && !p.finishedReload;

/** Throws when the wasm is not the rules build this client reads. */
export function checkWasm(sim: SimExports): void {
  const got = [sim.hf_layout_version(), sim.hf_rules_version()],
    want = [layout.layout, RULES_VERSION];
  if (got[0] !== want[0] || got[1] !== want[1]) {
    throw new Error(
      `the rules' wasm is layout ${got[0]}, rules ${got[1]}; this page reads layout ${want[0]}, rules ${want[1]}: the wasm and the page are of different builds.`,
    );
  }
}

/** Gun `w` as fit `fit` (protocol FIT_* with the kit above) makes it in the rules (hf_fit): its magazine and reload times. */
export function fittedDef(sim: SimExports, w: WeaponDef, fit: number): WeaponDef {
  if (sim.hf_fit(WEAPONS.indexOf(w), fit & FIT_SUPPRESSOR ? 1 : 0, dotSlot(fit)) !== 0)
    throw new Error(`hf_fit: the rules have no gun ${w.id}`);
  const io = new Float64Array(sim.memory.buffer, sim.hf_io(), 6);
  return { ...w, mag: io[2], reload: io[3], reloadEmpty: io[4] };
}
/** The kit choice keys `keys` fit. */
export function kitOfKeys(sim: SimExports, keys: readonly string[]): number {
  return keys.reduce((kit, k) => {
    const io = new Float64Array(sim.memory.buffer, sim.hf_io(), 64);
    for (let i = 0; i < k.length; i++) io[i] = k.charCodeAt(i);
    return sim.hf_attachment(k.length) === 0 ? kit | new Float64Array(sim.memory.buffer, sim.hf_io(), 10)[9] : kit;
  }, 0);
}
/** Whether a player block's gun fires for as long as fire is held: its fire switch, the slot's lowest base-3 digit (player.rs), is not at 2, single shot. */
export const autoFires = (b: Float64Array) => WEAPONS[b[S.weapon]].mode === "auto" && b[S.single] % 3 !== 2;
/** Whether the rules hold a semi-automatic press over to the next tick, made less than a tick before the gun's wait ends
 *  (gun.rs gun_step_auto), in a block whose tick had fire held. A pull kept while the gun comes up is not one: it fires
 *  up to 22 ticks later, at the live aim. */
export const pressKept = (b: Float64Array) =>
  !autoFires(b) &&
  !b[S.held] &&
  !b[S.queued] &&
  b[S.cooldown] > 0 &&
  b[S.cooldown] < TICK &&
  b[S.ammo] > 0 &&
  b[S.reloading] === 0;
/** Whether a player block's gun can surely not fire on the next tick: between shots, or still coming up with a pull kept. */
export const gunBusy = (b: Float64Array) => b[S.cooldown] > TICK || !!b[S.queued];
/** A player block's gun lowering. */
export const loweredOf = (b: Float64Array) => b[S.lowered];
export const adsOf = (b: Float64Array) => b[S.ads];
/** Feet height as drawn: the online view's, or between the two ticks. */
export const bodyY = (prevY: number, nowY: number, a: number, drawnY: number | null) =>
  drawnY ?? prevY + (nowY - prevY) * a;

/** The first-person camera's height above the feet between two ticks: the true eye and the step ease (`ease`, online the
 *  view's), which nothing else reads, faded out by the aim down the sight (0 to 1) so an aimed sight is where shots go. */
export const cameraEye = (
  prev: MoveState,
  now: MoveState,
  a: number,
  aim: number,
  ease = prev.stepEase + (now.stepEase - prev.stepEase) * a,
) => prev.eye + (now.eye - prev.eye) * a + (1 - aim) * ease;

/** Checks the instance and loads `world` into it. */
export function loadChecked(sim: SimExports, world: World): void {
  checkWasm(sim);
  const boxes = loadWorld(sim, world);
  if (boxes !== world.boxes.length)
    throw new Error(`wasm: world load returned ${boxes} for ${world.boxes.length} boxes`);
}

export function playerSim(
  sim: SimExports,
  world: World,
  matchSeed: number,
  x: number,
  y: number,
  z: number,
  base: WeaponDef,
  fit: Fitted,
  reserve: number,
  endless = false,
): PlaySim {
  loadChecked(sim, world);
  if (!sim.hf_pl_alloc(1)) throw new Error("wasm: no memory for the player");
  sim.hf_match(matchSeed, 1);
  const v = playerViews(sim),
    io = () => new Float64Array(sim.memory.buffer, sim.hf_io(), 64);
  let tick = 0;
  const index = (b: WeaponDef) => {
    const i = WEAPONS.indexOf(b);
    if (i < 0) throw new Error(`wasm: ${b.id} is not a base weapon`);
    return i;
  };
  const check = (code: number, what: string) => {
    if (code !== 0) throw new Error(`wasm: ${what} returned ${code}`);
  };
  // Each weapon's calibre, as the rules give it (hf_weapon's io[7]).
  const calibres = WEAPONS.map((_, i) => {
    check(sim.hf_weapon(i), "hf_weapon");
    return io()[7];
  });
  const pool = () => S.pools + calibres[slot(S.weapon)];
  const moveOf = (b: Float64Array): MoveState => ({
    x: b[0],
    y: b[1],
    z: b[2],
    vx: b[3],
    vy: b[4],
    vz: b[5],
    stance: STANCES[b[6]],
    eye: b[7],
    stepEase: b[S.ease],
    swimFlat: b[S.swim],
    swimPitch: b[S.swimPitch],
    grounded: b[8] === 1,
    sprinting: b[9] === 1,
    traverse:
      b[17] === 1
        ? { kind: b[18], t: b[19], x: b[20], y: b[21], z: b[22], dx: b[23], dz: b[24], height: b[25], travel: b[26] }
        : null,
  });
  const slot = (i: number) => v.blocks()[i];
  const LAST_SHOT = OUT_LEN - 4;
  let want = index(base);
  const out = new Float64Array(OUT_LEN);
  check(sim.hf_pl_spawn(0, 1, x, y, z, index(base), +fit.suppressor, +fit.dot, reserve, +endless, 0), "hf_pl_spawn");
  if (slot(S.version) !== layout.layout)
    throw new Error(`wasm: the player block's version slot holds ${slot(S.version)}, not layout ${layout.layout}`);
  const took = (o: Float64Array) => {
    out.set(o.subarray(0, OUT_LEN));
    const n = o[0];
    p.dry = o[1] === 1;
    p.startedReload = o[2] === 1;
    p.finishedReload = o[3] === 1;
    p.fell = o[4];
    p.shotAt = o[LAST_SHOT];
    p.turn = { x: o[LAST_SHOT + 1], y: o[LAST_SHOT + 2] };
    p.eye = [o[5], o[6], o[7]];
    p.shots = [];
    for (let i = 0; i < n; i++) p.shots.push([o[10 + 5 * i], o[11 + 5 * i], o[12 + 5 * i]]);
  };
  const p: PlaySim = {
    now: moveOf(v.blocks()),
    prev: moveOf(v.blocks()),
    shots: [],
    shotAt: 0,
    turn: { x: 0, y: 0 },
    eye: [x, y, z],
    dry: false,
    startedReload: false,
    finishedReload: false,
    fell: 0,
    get def() {
      return WEAPONS[slot(S.weapon)];
    },
    get ammo() {
      return slot(S.ammo);
    },
    get reserve() {
      return slot(S.endless) ? Infinity : slot(pool());
    },
    get reloading() {
      return slot(S.reloading);
    },
    get single() {
      // The slot holds a base-3 digit a gun (0 unset, 1 full auto, 2 single), the gun in hand's lowest.
      const v = slot(S.single) % 3;
      return v === 0 ? null : v === 2;
    },
    get lifeShots() {
      return slot(S.lifeShots);
    },
    get pitch() {
      return slot(S.pitch);
    },
    get ads() {
      return slot(S.ads);
    },
    get lowered() {
      return slot(S.lowered);
    },
    get health() {
      return slot(S.health);
    },
    get armor() {
      return slot(S.armor);
    },
    get carrier() {
      return slot(S.carrier);
    },
    get using() {
      return slot(S.using) - 1;
    },
    tick(ask) {
      p.prev = p.now;
      packInput({ tick: tick++, ...p.input(ask) }, v.inputs(), 0);
      const left = sim.hf_pl_step(0, 1),
        status = v.status()[0];
      if (left !== 0 || status !== 0) throw new Error(`wasm: hf_pl_step returned ${left}, status ${status}`);
      p.now = moveOf(v.blocks());
      took(v.out());
    },
    outcome(o, pushing) {
      check(sim.hf_pl_shown(0, +pushing), "hf_pl_shown");
      took(o);
    },
    request(b) {
      want = b ? index(b) : -1;
    },
    input(ask) {
      const m = ask.move;
      return {
        seen: ask.seen,
        stance: m.stance,
        forward: m.forward,
        right: m.right,
        yaw: m.yaw,
        pitch: ask.pitch,
        buttons:
          fromMoveInput(0, m).buttons |
          buttons({ fire: ask.fire, reload: ask.reload, ads: ask.ads }) |
          wantGun(want) |
          (ask.manualReload ? MANUAL_RELOAD : 0) |
          (ask.fireMode ? FIRE_MODE : 0) |
          (ask.singleFirst ? SINGLE_FIRST : 0),
      };
    },
    block: () => v.blocks().subarray(0, PLAYER_LEN),
    show(now, prev) {
      v.blocks().set(now.subarray(0, v.blocks().length), 0);
      p.prev = moveOf(prev ?? now);
      p.now = moveOf(now);
      p.shots = [];
      p.dry = p.startedReload = p.finishedReload = false;
      p.fell = 0;
      p.turn = { x: 0, y: 0 };
    },
    get mag() {
      check(sim.hf_fit(slot(S.weapon), slot(slotOf("gun.suppressor")), slot(slotOf("gun.dot"))), "hf_fit");
      return io()[2];
    },
  };
  return p;
}
