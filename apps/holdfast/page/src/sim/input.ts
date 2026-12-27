import type { MoveInput, Stance } from "./types.ts";

/** Held keys, one bit each. */
const BUTTON = {
  jump: 1,
  mantle: 2,
  sprint: 4,
  walk: 8,
  fire: 16,
  reload: 32,
  ads: 64,
  leanLeft: 128,
  leanRight: 256,
  plate: 1 << 14,
  interact: 1 << 16,
} as const;
type Button = keyof typeof BUTTON;
/** The gun wanted in hand rides in the buttons above the held keys (input.rs GUN_SHIFT, GUN_BITS): 0 no wish, else its
 *  place in WEAPONS plus 1. Sent every tick: a wish, not a press. */
const GUN_SHIFT = 9,
  GUN_BITS = 4;
export const wantGun = (index: number): number => ((index + 1) & ((1 << GUN_BITS) - 1)) << GUN_SHIFT;
/** Set with auto-reload off (input.rs MANUAL_RELOAD): a press on an empty magazine starts no reload. */
export const MANUAL_RELOAD = 1 << 25;
/** Held while the fire switch key is down (input.rs FIRE_MODE): a press turns an automatic to single shot and back. */
export const FIRE_MODE = 1 << 26;
/** Set by a player whose default fire mode is single shot (input.rs SINGLE_FIRST): an automatic takes it when first in hand. */
export const SINGLE_FIRST = 1 << 27;
/** The seat is idle, nobody at the keys (input.rs IDLE): a swimmer's crouch is no dive, so it floats up to breathe. */
export const IDLE = 1 << 15;

/** What one player asks for in one 64 Hz tick. Angles in radians; yaw 0 looks down -z, pitch up is positive. */
export interface PlayerInput {
  tick: number;
  buttons: number;
  stance: Stance;
  /** -1..1, sent to 1/127. */
  forward: number;
  right: number;
  yaw: number;
  pitch: number;
}

export const INPUT_BYTES = 15;
/** Each field's byte offset in the packed input. */
export const TICK_AT = 0,
  BUTTONS_AT = 4,
  STANCE_AT = 8,
  FORWARD_AT = 9,
  RIGHT_AT = 10,
  YAW_AT = 11,
  PITCH_AT = 13;
/** The stance byte is a stance's place here (the rules-data hash holds the order). */
export const STANCES: readonly Stance[] = ["stand", "crouch"];
// A stick's -1..1 is sent in steps of 1/STICK_STEPS.
const TURN = 2 * Math.PI,
  YAW_STEPS = 65536,
  PITCH_RANGE = Math.PI / 2,
  PITCH_STEPS = 32767,
  STICK_STEPS = 127;
/** One step of the pitch as sent, radians. */
export const PITCH_STEP = PITCH_RANGE / PITCH_STEPS;

export const buttons = (on: Partial<Record<Button, boolean>>): number => {
  let bits = 0;
  for (const k of Object.keys(on) as Button[]) if (on[k]) bits |= BUTTON[k];
  return bits;
};

const axis = (v: number) => Math.max(-STICK_STEPS, Math.min(STICK_STEPS, Math.round(v * STICK_STEPS)));
/** Yaw to 16 bits over a full turn (0.0055° a step), any number of turns folded in. */
const yawBits = (yaw: number) => Math.round((yaw / TURN) * YAW_STEPS) & 0xffff;
const pitchBits = (pitch: number) =>
  Math.max(-PITCH_STEPS, Math.min(PITCH_STEPS, Math.round((pitch / PITCH_RANGE) * PITCH_STEPS)));

/** Little-endian: tick u32, buttons u32, stance u8, forward i8, right i8, yaw u16, pitch i16. A stance that is not one,
 *  or a non-finite stick or angle, throws a RangeError: nothing is packed (hf_pack_input returns E_STANCE, E_VALUE). */
export function packInput(input: PlayerInput, out: Uint8Array = new Uint8Array(INPUT_BYTES), at = 0): Uint8Array {
  const stance = STANCES.indexOf(input.stance);
  if (stance < 0) throw new RangeError(`bad stance ${input.stance}`);
  if (![input.forward, input.right, input.yaw, input.pitch].every(Number.isFinite))
    throw new RangeError("packInput: a non-finite stick or angle");
  const v = new DataView(out.buffer, out.byteOffset + at, INPUT_BYTES);
  v.setUint32(TICK_AT, input.tick >>> 0, true);
  v.setUint32(BUTTONS_AT, input.buttons >>> 0, true);
  v.setUint8(STANCE_AT, stance);
  v.setInt8(FORWARD_AT, axis(input.forward));
  v.setInt8(RIGHT_AT, axis(input.right));
  v.setUint16(YAW_AT, yawBits(input.yaw), true);
  v.setInt16(PITCH_AT, pitchBits(input.pitch), true);
  return out;
}

/** An input for a tick, exact angles kept: pack it (packInput) to step a player. */
export function fromMoveInput(
  tick: number,
  m: MoveInput,
  pitch = 0,
  more: Partial<Record<Button, boolean>> = {},
): PlayerInput {
  return {
    tick,
    stance: m.stance,
    forward: m.forward,
    right: m.right,
    yaw: m.yaw,
    pitch,
    buttons: buttons({ jump: m.jump, mantle: m.mantle, sprint: m.sprint, walk: m.walk, ...more }),
  };
}
