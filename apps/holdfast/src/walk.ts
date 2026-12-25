// A player's own movement, worked out on the page at a fixed rate and told to the contract after.

import { type Block, EDGE, floor, type Point, RADIUS, STEP_UP, TALL } from "./arena.ts";

export const TICK = 1 / 120;
/** Under the contract's speed, so that calls that bunch up are still taken. */
export const RUN = 580;
const WALK = 330;
const GROUND = 12;
const AIR = 2.5;
const GRAVITY = 1700;
const LEAP = 600;

export interface Keys { forward: number; right: number; jump: boolean; slow: boolean }

export class Walker {
  at: Point;
  speed = { x: 0, y: 0, z: 0 };
  landed = true;
  /** Whether this tick ended a fall. */
  touched = false;
  /** Whether this tick left the ground. */
  rose = false;
  readonly #blocks: Block[];

  constructor(blocks: Block[], at: Point) {
    this.#blocks = blocks;
    this.at = { ...at };
  }

  /** One tick. Yaw is in radians, and forward at zero is along y. */
  tick(keys: Keys, yaw: number) {
    const stood = this.landed;
    const long = Math.hypot(keys.forward, keys.right) || 1;
    const top = (keys.slow ? WALK : RUN) / Math.max(long, 1);
    const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
    const wish = {
      x: (keys.right * cos + keys.forward * sin) * top,
      y: (keys.forward * cos - keys.right * sin) * top,
    };
    this.touched = false;
    const grip = 1 - Math.exp(-(this.landed ? GROUND : AIR) * TICK);
    this.speed.x += (wish.x - this.speed.x) * grip;
    this.speed.y += (wish.y - this.speed.y) * grip;
    if (this.landed && keys.jump) {
      this.speed.z = LEAP;
      this.landed = false;
    }
    this.#slide("x");
    this.#slide("y");
    this.#fall();
    this.rose = stood && !this.landed;
  }

  #blocked(p: Point) {
    return this.#blocks.some((b) =>
      p.x + RADIUS > b.low.x && p.x - RADIUS < b.high.x && p.y + RADIUS > b.low.y && p.y - RADIUS < b.high.y &&
      p.z + TALL > b.low.z && p.z + (this.landed ? STEP_UP : 0) < b.high.z);
  }

  #slide(axis: "x" | "y") {
    const most = EDGE - RADIUS;
    const next = { ...this.at, [axis]: Math.max(-most, Math.min(most, this.at[axis] + this.speed[axis] * TICK)) };
    if (this.#blocked(next)) this.speed[axis] = 0;
    else this.at = next;
  }

  #fall() {
    const ground = floor(this.#blocks, this.landed ? this.at : { ...this.at, z: this.at.z - STEP_UP });
    if (this.landed) {
      // Walks up and down steps; a longer way down is a fall.
      if (this.at.z - ground <= STEP_UP) {
        this.at.z = ground;
        return;
      }
      this.landed = false;
      this.speed.z = 0;
    }
    this.speed.z -= GRAVITY * TICK;
    const z = this.at.z + this.speed.z * TICK;
    if (this.speed.z > 0 && this.#blocked({ ...this.at, z })) this.speed.z = 0;
    else if (z <= ground && this.speed.z <= 0) {
      this.at.z = ground;
      this.speed.z = 0;
      this.landed = this.touched = true;
    } else this.at.z = z;
  }
}
