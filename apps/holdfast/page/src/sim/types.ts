import type { Material } from "./material.ts";
import type { TerrainSpec } from "./terrain.ts";

// The shapes the client and the wasm host share: a body's movement state as a player block's first 32 slots hold it,
// the movement keys, and the world as boxes and ground.

export type Stance = "stand" | "crouch";

/** `mat`: what it is made of; a world names it for every box or for none (encodeWorld). */
/** `hollow`: the box stands for a hollow thing (a closed container, a crate), a shot crossing only its two skins.
 *  `shot`: only lines meet it (a piece's drawn shape inside its body-only plain box, or a part out of a body's way); bodies never do. */
export interface Box {
  min: [number, number, number];
  max: [number, number, number];
  mat?: Material;
  hollow?: true;
  shot?: true;
}

export interface World {
  boxes: Box[];
  floor: number;
  /** Ground that is not flat: its height at a point. Without it the ground is level at `floor`. */
  ground?: (x: number, z: number) => number;
  /** The terrain `ground` was built from: what the world hash reads. Required with `ground`. */
  terrain?: TerrainSpec;
  /** Boxes no climb, vault or ledge uses (a tree's trunk), by place in `boxes`, ascending. For bodies a wall from its base up without limit. */
  sheer?: number[];
  /** Boxes only bodies meet (a tree's, inside its stem), by place in `boxes`, ascending: bullets and sight pass through them. */
  bodyOnly?: number[];
  /** Round shapes only bullets test. */
  capsules?: Capsule[];
  /** Ladders bodies climb (movement.rs Ladder). */
  ladders?: Ladder[];
}

/** A ladder up a wall: the foot of its middle line on the face (x, z), the face's outward way (nx, nz, unit), its width,
 *  and the heights of its foot and of the ledge it leads onto. */
export interface Ladder {
  x: number;
  z: number;
  nx: number;
  nz: number;
  width: number;
  y0: number;
  y1: number;
}

/** The points within `r` of the segment a..b. */
export interface Capsule {
  a: [number, number, number];
  b: [number, number, number];
  r: number;
}

export interface Traversing {
  kind: number;
  t: number;
  x: number;
  y: number;
  z: number;
  dx: number;
  dz: number;
  height: number;
  travel: number;
}

export interface MoveInput {
  /** -1..1, positive is forward / right relative to yaw. */
  forward: number;
  right: number;
  yaw: number;
  jump: boolean;
  /** Climb or vault. Bound to the jump key by default; a separate key makes jump only ever jump. */
  mantle: boolean;
  sprint: boolean;
  walk: boolean;
  stance: Stance;
  /** Always 0: a slot of the rules' input. */
  lean: number;
}

export interface MoveState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  stance: Stance;
  /** Eye height above the feet, eased between stances. */
  eye: number;
  /** Metres the first-person camera sits from `eye` while it eases after a step up or down (movement.rs step_ease); only the camera reads it. */
  stepEase: number;
  /** The swim posture, 0 treading to 1 flat, and the flat body's pitch (rad, up positive): rules MoveState::swim_flat, swim_pitch. */
  swimFlat: number;
  swimPitch: number;
  grounded: boolean;
  sprinting: boolean;
  /** A climb or vault in progress: the player follows its path and input is ignored until it ends. */
  traverse: Traversing | null;
}
