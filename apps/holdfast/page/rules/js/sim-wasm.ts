// Loads the rules' wasm (built with `cargo build --release --target wasm32-unknown-unknown`) into Node.
import { existsSync, readFileSync } from "node:fs";
export * from "./host.ts";

export const WASM_PATH = new URL("../rules.wasm", import.meta.url);

export interface SimExports {
  memory: WebAssembly.Memory;
  hf_alloc(n: number): number;
  hf_world_load(n: number): number;
  /** movement::gait of a drawn body facing `yaw` (stance 0 or 1; flags 0 or 1): NaN with no world. */
  hf_gait(
    x: number,
    y: number,
    z: number,
    vx: number,
    vz: number,
    stance: number,
    grounded: number,
    sprinting: number,
    yaw: number,
  ): number;
  hf_io(): number;
  /** `dot`: 1 for the red dot plus twice the grip's bit, as a gun block holds it. io[0..6]: 0, 0, then the magazine, reload, reload from empty and aim time. */
  hf_fit(weapon: number, suppressor: number, dot: number): number;
  /** The attachment named by the n UTF-16 codes in io[0..n]: nine factors into io[0..9], of which the rules use the first (recoil) and the sixth (aim time), and its bit into io[9]; -2 for any but the grip. */
  hf_attachment(n: number): number;
  hf_ease_aim(ads: number, aiming: number, dt: number, weapon: number, suppressor: number, dot: number): number;
  hf_layout_version(): number;
  hf_rules_version(): number;
  /** Signed: `>>> 0` it. 0 with no world. */
  hf_world_hash(): number;
  hf_match(seed: number, wrapYaw: number): void;
  hf_pl_alloc(n: number): number;
  hf_pl_blocks(): number;
  hf_pl_count(): number;
  hf_pl_status(): number;
  hf_pl_inputs(): number;
  hf_pl_out(): number;
  hf_port_life(
    i: number,
    id: number,
    x: number,
    y: number,
    z: number,
    yaw: number,
    shots: number,
    rounds: number,
  ): number;
  hf_pl_spawn(
    i: number,
    id: number,
    x: number,
    y: number,
    z: number,
    weapon: number,
    suppressor: number,
    dot: number,
    rounds: number,
    endless: number,
    lifeShots: number,
  ): number;
  hf_pl_step(from: number, to: number): number;
  hf_pl_hit(i: number, damage: number): number;
  /** Puts what a server's hits left on player i (state 0 up, 1 dead): 0, or an error code with nothing changed. */
  hf_pl_left(i: number, health: number, armor: number, carrier: number, state: number): number;
  /** Player i's shown aim and yaw one tick on, for a block stepped by another instance: 0, or an error code (hf_pl_shown). */
  hf_pl_shown(i: number, pushing: number): number;
  /** `shown` stepped `dt` seconds toward raised arms (aiming 1) or lowered, as the rules step a player's shown aim (hitbox::show_aim). */
  hf_show_aim(shown: number, aiming: number, prone: number, dt: number): number;
  /** The way a body on its feet is drawn facing: its view's yaw. */
  hf_show_yaw(
    shown: number,
    yaw: number,
    stance: number,
    eye: number,
    since: number,
    fromProne: number,
    vx: number,
    vz: number,
    grounded: number,
    dt: number,
  ): number;
  hf_body_at(
    x: number,
    y: number,
    z: number,
    eye: number,
    lean: number,
    yaw: number,
    weapon: number,
    aim: number,
    pitch: number,
    swim: number,
    swimPitch: number,
    climb: number,
    climbT: number,
    gaited?: number,
    hips?: number,
    step?: number,
  ): number;
  /** Steps the gait in io's first GAIT_LEN numbers `dt` seconds for a body drawn from its record; the stride it blends to, 40 for none. */
  hf_show_gait(
    x: number,
    y: number,
    z: number,
    vx: number,
    vz: number,
    stance: number,
    grounded: number,
    sprinting: number,
    pushing: number,
    yaw: number,
    dt: number,
  ): number;
  /** Metres a round from o along unit d runs before it strikes that body as the match server judges it, Infinity for none within `reach` (hf_body_met). */
  hf_body_met(
    x: number,
    y: number,
    z: number,
    eye: number,
    lean: number,
    yaw: number,
    weapon: number,
    aim: number,
    pitch: number,
    swim: number,
    swimPitch: number,
    climb: number,
    climbT: number,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    reach: number,
    gaited?: number,
    hips?: number,
    step?: number,
  ): number;
  /** The same for player i's own body (hf_pl_body). */
  hf_pl_met(i: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, reach: number): number;
  /** Weapon i's class, mode, magazine, rpm, sight zoom, reload, reload from empty and calibre into io[0..8]; 0 or -3. */
  hf_weapon(i: number): number;
  hf_bullets(n: number): number;
  hf_shoot(i: number, x: number, y: number, z: number, dx: number, dy: number, dz: number, cls: number): number;
  hf_advance(i: number, dt: number): number;
  hf_world_test(): number;
}

/** hf_* error codes: nothing was changed when one comes back. */
export const E = {
  noWorld: -1,
  range: -2,
  weapon: -3,
  traverse: -4,
  stance: -5,
  layout: -6,
  cls: -7,
  value: -8,
  data: -9,
  noMatch: -11,
  noInput: -12,
} as const;

/** The 128-slot argument block (lib.rs IO), made fresh: its address is fixed, but a view of it dies when memory grows. */
export const ioView = (sim: SimExports): Float64Array => new Float64Array(sim.memory.buffer, sim.hf_io(), 128);

/** Fails, saying how to build it, when the wasm is missing: a missing build is never a skipped test. */
export async function loadSim(): Promise<SimExports> {
  if (!existsSync(WASM_PATH))
    throw new Error(
      `no wasm build at ${WASM_PATH.pathname}: run npm run rules -w apps/holdfast (cargo build --release --target wasm32-unknown-unknown in sim-rs)`,
    );
  const { instance } = await WebAssembly.instantiate(readFileSync(WASM_PATH), {});
  return instance.exports as unknown as SimExports;
}
