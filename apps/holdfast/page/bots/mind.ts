// The computer players' brain (rules/src/bot_host.rs) in Node: how they think and move, and nothing of any session.
// Places are centimetres in the dock's own frame, x east, y south, z up.

import { readFileSync } from "node:fs";

export interface Point {
  x: number;
  y: number;
  z: number;
}
/** `body` stops bodies, `line` stops shots. */
export interface Solid {
  low: Point;
  high: Point;
  body: boolean;
  line: boolean;
}
export const CROUCHED = 1;
export const TICK = 1 / 64;

/** A seat as it is seen: `speed` in centimetres a second. */
interface View {
  at: Point;
  speed: Point;
  yaw: number;
  pitch: number;
  stance: number;
}
export interface Now {
  at: Point;
  yaw: number;
  pitch: number;
  stance: number;
  rounds: number;
  grounded: boolean;
  /** A shot this tick: from where, and which way (a unit's length). */
  shot?: { eye: Point; way: Point };
  /** A reload began this tick. */
  reloads: boolean;
  /** Metres to whom it is after, 0 with nobody. */
  far: number;
}

const WASM = new URL("../rules/bots.wasm", import.meta.url);
const WORLD = new URL("../../public/world/play.bin", import.meta.url);
const OUT = 17,
  BOX = 7;
const [EAST, UP, SOUTH] = [576, -9.6, 140];
const inWorld = (p: Point): [number, number, number] => [p.x / 100 + EAST, p.z / 100 + UP, p.y / 100 + SOUTH];
const inDock = (x: number, y: number, z: number): Point => ({
  x: (x - EAST) * 100,
  y: (z - SOUTH) * 100,
  z: (y - UP) * 100,
});

type Call = (...args: number[]) => number;

export class Mind {
  readonly solids: Solid[];
  readonly #wasm: Record<string, Call>;
  readonly #memory: WebAssembly.Memory;

  constructor(seats: number, wasm: string | URL = WASM, world: string | URL = WORLD) {
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasm)), {});
    this.#wasm = exports as Record<string, Call>;
    this.#memory = exports["memory"] as WebAssembly.Memory;
    const bytes = readFileSync(world);
    const at = this.#wasm["hf_alloc"]!(bytes.length / 8);
    new Uint8Array(this.#memory.buffer, at, bytes.length).set(bytes);
    const count = this.#wasm["hb_load"]!(bytes.length / 8, seats);
    if (count <= 0) throw new Error(`The world does not load: ${count}`);
    // Its copy of the file is no longer needed.
    this.#wasm["hf_alloc"]!(1);
    const n = this.#numbers(this.#wasm["hb_boxes"]!(), count * BOX);
    this.solids = Array.from({ length: count }, (_, i) => {
      const b = n.subarray(i * BOX);
      return {
        low: inDock(b[0]!, b[1]!, b[2]!),
        high: inDock(b[3]!, b[4]!, b[5]!),
        body: (b[6]! & 1) > 0,
        line: (b[6]! & 2) > 0,
      };
    });
  }

  /** Made anew each time, as the memory moves when it grows. */
  #numbers(at: number, count: number) {
    return new Float64Array(this.#memory.buffer, at, count);
  }

  /** `skill` is how well it aims and `quick` how fast its eye is, 0 to 1. */
  bot(seat: number, seed: number, skill: number, quick: number) {
    this.#wasm["hb_bot"]!(seat, seed, skill, quick);
  }
  gone(seat: number) {
    this.#wasm["hb_gone"]!(seat);
  }
  /** A new life; with nobody about it walks round `home`. */
  place(seat: number, at: Point, yaw: number, home: Point) {
    const [x, , z] = inWorld(home);
    this.#wasm["hb_place"]!(seat, ...inWorld(at), yaw, x, z);
  }
  /** Back to where the session has it, with all it knew. */
  put(seat: number, at: Point) {
    this.#wasm["hb_put"]!(seat, ...inWorld(at));
  }
  vitals(seat: number, up: boolean, health: number, armor: number) {
    this.#wasm["hb_vitals"]!(seat, up ? 1 : 0, health, armor);
  }
  rounds(seat: number, rounds: number) {
    this.#wasm["hb_rounds"]!(seat, rounds);
  }

  /** How a seat is seen from now on; undefined for one that is empty or dead. */
  see(seat: number, view?: View) {
    if (!view) this.#wasm["hb_see"]!(seat, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    else {
      const { at, speed, yaw, pitch, stance } = view;
      this.#wasm["hb_see"]!(seat, 1, ...inWorld(at), speed.x / 100, speed.z / 100, speed.y / 100, yaw, pitch, stance);
    }
  }
  shot(seat: number) {
    this.#wasm["hb_shot"]!(seat);
  }
  struck(seat: number, by: number, eye: Point) {
    this.#wasm["hb_struck"]!(seat, by, ...inWorld(eye));
  }
  killed(seat: number, victim: number) {
    this.#wasm["hb_killed"]!(seat, victim);
  }
  /** Somebody else sits there now. */
  forget(seat: number) {
    this.#wasm["hb_forget"]!(seat);
  }

  /** One tick of every bot that is up. */
  tick() {
    this.#wasm["hb_tick"]!();
  }

  read(seat: number): Now {
    const o = this.#numbers(this.#wasm["hb_out"]!(seat), OUT);
    return {
      at: inDock(o[0]!, o[1]!, o[2]!),
      yaw: o[3]!,
      pitch: o[4]!,
      stance: o[5]!,
      shot: o[6] ? { eye: inDock(o[7]!, o[8]!, o[9]!), way: { x: o[10]!, y: o[12]!, z: o[11]! } } : undefined,
      reloads: o[13] === 1,
      rounds: o[14]!,
      grounded: o[15] === 1,
      far: o[16]!,
    };
  }
}
