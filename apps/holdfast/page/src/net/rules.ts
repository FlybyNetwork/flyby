// The client's own player on the wasm rules, stepped exactly as the link steps its seat:
// one block, packed inputs, hf_match(seed, WRAP_YAW).
import { playerViews } from "../../rules/js/host.ts";
import type { SimExports } from "../../rules/js/sim-wasm.ts";
import layout from "../../rules/js/layout.json";
import { INPUT_BYTES, MOVE_LEN, PLAYER_LEN, WRAP_YAW } from "./protocol.ts";

const NAMES = layout.names.split(",");
const VERSION_AT = NAMES.indexOf("version");
const CLIMBING = NAMES.indexOf("mv.traverse");
/** The block's running count of ticks the player fired on (player.rs `life_shots`): hashed, so a matched block's is the server's. */
export const LIFE_SHOTS = NAMES.indexOf("life_shots");
const EASE = NAMES.indexOf("mv.step_ease");
const SWIM = NAMES.indexOf("mv.swim_flat");
const LEAN_RATE = NAMES.indexOf("mv.lean_rate");
/** The match's rescue: the block's body put in movement state `mv`, no step ease, treading, the lean at rest. */
export function putMove(b: Float64Array, mv: ArrayLike<number>) {
  b.set(Array.prototype.slice.call(mv, 0, MOVE_LEN), 0);
  b[EASE] = b[EASE + 1] = 0;
  b[SWIM] = b[SWIM + 1] = 0;
  b[LEAN_RATE] = 0;
}
if (
  NAMES[MOVE_LEN - 1] !== "mv.jump_wait" ||
  NAMES[MOVE_LEN].startsWith("mv.") ||
  NAMES[EASE + 1] !== "mv.step_ease_rate" ||
  NAMES[SWIM + 1] !== "mv.swim_pitch" ||
  LEAN_RATE < MOVE_LEN
)
  throw new Error(
    "the rules' layout: the movement slots are not the first MOVE_LEN, or the step ease or swim posture not where a rescue clears them",
  );
if (VERSION_AT < 0 || CLIMBING !== 17 || LIFE_SHOTS < 18 || LIFE_SHOTS >= VERSION_AT)
  throw new Error(
    "the rules' layout: no version slot, mv.traverse is not slot 17 as hash_player reads it, or life_shots is not a hashed slot",
  );

const fmix32 = (h: number) => {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
};

let words: Uint32Array<ArrayBufferLike> = new Uint32Array(0);
/** golden.rs `hash_player` over a stored block: what a Snapshot's `hash` is. The climb slots count only while climbing,
 *  and the version slot never. */
export function hashBlock(block: Float64Array): number {
  // The word view is kept while the block's memory is the same; the running hash stays a local, not a closure's (boxed).
  if (words.buffer !== block.buffer || words.byteOffset !== block.byteOffset || words.length !== block.length * 2)
    words = new Uint32Array(block.buffer, block.byteOffset, block.length * 2);
  const w = words,
    head = block[CLIMBING] !== 0 ? 30 : 18;
  let h = 0x811c9dc5;
  for (let i = 0; i < head; i++) {
    h = fmix32(h ^ w[2 * i]);
    h = fmix32(h ^ w[2 * i + 1]);
  }
  for (let i = 30; i < VERSION_AT; i++) {
    h = fmix32(h ^ w[2 * i]);
    h = fmix32(h ^ w[2 * i + 1]);
  }
  for (let i = VERSION_AT + 1; i < PLAYER_LEN; i++) {
    h = fmix32(h ^ w[2 * i]);
    h = fmix32(h ^ w[2 * i + 1]);
  }
  return h >>> 0;
}

export interface OwnRules {
  /** Puts `block` in as the player. */
  load(block: Float64Array): void;
  /** A copy of the player's block. */
  save(): Float64Array;
  /** Puts what the server's hits left (Damaged) on the player; one the rules refuse changes nothing, and the server's Block puts it right. */
  hurt(left: { health: number; armor: number; carrier: number; state: number }): void;
  /** One tick on a packed input; throws if the rules refuse it (the server's assert). */
  step(input: Uint8Array): void;
  /** The player's block, live: read it, never keep it. */
  block(): Float64Array;
  /** Whether the last step fired (the server's per-tick shot count, `out.gun.count > 0`). */
  fired(): boolean;
}

/** Makes `sim` (its world already loaded) a one-player match on `seed`. It wipes every player block on the instance, so
 *  it refuses one that already has players: each user needs an instance of its own. */
export function ownRules(sim: SimExports, seed: number): OwnRules {
  if (sim.hf_pl_count() > 0)
    throw new Error(
      `wasm: this instance already holds ${sim.hf_pl_count()} players; the client's rules need an instance of their own`,
    );
  if (!sim.hf_pl_alloc(1)) throw new Error("wasm: no memory for the player");
  sim.hf_match(seed >>> 0, WRAP_YAW ? 1 : 0);
  const v = playerViews(sim);
  return {
    load(b) {
      v.blocks().set(b.subarray(0, PLAYER_LEN), 0);
    },
    hurt(l) {
      sim.hf_pl_left(0, l.health, l.armor, l.carrier, l.state);
    },
    save() {
      return v.blocks().slice(0, PLAYER_LEN);
    },
    step(input) {
      if (input.length !== INPUT_BYTES) throw new RangeError("an input is not INPUT_BYTES long");
      v.inputs().set(input, 0);
      const left = sim.hf_pl_step(0, 1),
        status = v.status()[0];
      if (left !== 0 || status !== 0) throw new Error(`wasm: hf_pl_step returned ${left}, status ${status}`);
    },
    block() {
      return v.blocks().subarray(0, PLAYER_LEN);
    },
    fired() {
      return v.out()[0] > 0;
    },
  };
}
