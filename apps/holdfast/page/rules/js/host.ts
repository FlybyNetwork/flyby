// The browser-safe half of the wasm host: views over the wasm's memory and the world encoder, with no Node imports,
// so play mode can step its player through the same code the tests use.
import { INPUT_BYTES } from "../../src/sim/input.ts";
import type { World } from "../../src/sim/types.ts";
import { MATERIALS } from "../../src/sim/material.ts";
import type { SimExports } from "./sim-wasm.ts";

export const PLAYER_LEN = 303,
  OUT_LEN = 61,
  STATUS_LEN = 2;
/** A bullet block's length (hf_bullets) and its age slot, seconds in flight; past BULLET_LIFE seconds it is spent. */
export const BULLET_LEN = 16,
  BULLET_AGE = 6,
  BULLET_INSTANT = 10,
  BULLET_LIFE = 3;

/** A view that is made again whenever memory.buffer has changed (an allocating export grew memory) or the block moved.
 *  Hold the accessor, never the array: `const P = live(...); P()[0] = 1`. */
export function live(sim: SimExports, ptr: () => number, len: () => number): () => Float64Array {
  let buf: ArrayBuffer | null = null,
    at = -1,
    n = -1,
    view = new Float64Array(0);
  return () => {
    const p = ptr(),
      l = len();
    if (sim.memory.buffer !== buf || p !== at || l !== n) {
      buf = sim.memory.buffer as ArrayBuffer;
      at = p;
      n = l;
      view = new Float64Array(buf, p, l);
    }
    return view;
  };
}
/** A byte view through `live`'s rule: re-made whenever memory.buffer, the address or the length has changed. */
export function liveBytes(sim: SimExports, ptr: () => number, len: () => number): () => Uint8Array {
  let buf: ArrayBuffer | null = null,
    at = -1,
    n = -1,
    view = new Uint8Array(0);
  return () => {
    const p = ptr(),
      l = len();
    if (sim.memory.buffer !== buf || p !== at || l !== n) {
      buf = sim.memory.buffer as ArrayBuffer;
      at = p;
      n = l;
      view = new Uint8Array(buf, p, l);
    }
    return view;
  };
}
/** The player blocks, their packed inputs (INPUT_BYTES each: write them with packInput(input, inputs(), i * INPUT_BYTES)), output blocks and step statuses, each through `live` and sized by the count
 *  hf_pl_alloc last made (hf_pl_count), so a view follows a new count as well as grown memory. */
export const playerViews = (sim: SimExports) => ({
  blocks: live(
    sim,
    () => sim.hf_pl_blocks(),
    () => sim.hf_pl_count() * PLAYER_LEN,
  ),
  inputs: liveBytes(
    sim,
    () => sim.hf_pl_inputs(),
    () => sim.hf_pl_count() * INPUT_BYTES,
  ),
  out: live(
    sim,
    () => sim.hf_pl_out(),
    () => sim.hf_pl_count() * OUT_LEN,
  ),
  status: live(
    sim,
    () => sim.hf_pl_status(),
    () => sim.hf_pl_count() * STATUS_LEN,
  ),
});

export function encodeWorld(w: World, t = w.terrain): number[] {
  const a: number[] = [w.floor, t ? (t.grid ? 2 : 1) : 0];
  if (t) {
    a.push(t.minX, t.maxX, t.minZ, t.maxZ, t.base, t.fade, t.hills.length);
    for (const h of t.hills) a.push(h.x, h.z, h.radius, h.height);
    a.push(t.pads?.length ?? 0);
    for (const p of t.pads ?? []) a.push(p.x, p.z, p.radius, p.height, p.blend);
    a.push(t.stream ? 1 : 0);
    if (t.stream) a.push(t.stream.x, t.stream.wander, t.stream.wavelength, t.stream.width, t.stream.depth);
    if (t.grid) {
      a.push(t.grid.minX, t.grid.minZ, t.grid.cell, t.grid.nx, t.grid.nz);
      for (let i = 0; i < t.grid.nx * t.grid.nz; i++) a.push(t.grid.h[i]);
    }
  }
  a.push(w.boxes.length);
  for (const b of w.boxes) a.push(...b.min, ...b.max);
  const sheer = w.sheer ?? [],
    bodyOnly = w.bodyOnly ?? [],
    capsules = w.capsules ?? [];
  // Pushed one at a time: a world's tens of thousands of marks spread into one call overflow the stack.
  a.push(sheer.length);
  for (const i of sheer) a.push(i);
  a.push(bodyOnly.length);
  for (const i of bodyOnly) a.push(i);
  a.push(capsules.length);
  for (const c of capsules) a.push(...c.a, ...c.b, c.r);
  const named = w.boxes.filter((b) => b.mat !== undefined).length;
  if (named === 0) {
    if (w.ladders?.length)
      throw new Error("encodeWorld: ladders are read only after every box names its material, and none does");
    return a;
  }
  if (named !== w.boxes.length)
    throw new Error(
      `encodeWorld: box ${w.boxes.findIndex((b) => b.mat === undefined)} names no material, and ${named} others do`,
    );
  a.push(w.boxes.length);
  for (const b of w.boxes) a.push(MATERIALS.indexOf(b.mat!));
  const hollow = w.boxes.flatMap((b, i) => (b.hollow ? [i] : [])),
    ladders = w.ladders ?? [],
    shot = w.boxes.flatMap((b, i) => (b.shot ? [i] : []));
  if (hollow.length === 0 && ladders.length === 0 && shot.length === 0) return a;
  a.push(hollow.length);
  for (const i of hollow) a.push(i);
  if (ladders.length === 0 && shot.length === 0) return a;
  a.push(ladders.length);
  for (const l of ladders) a.push(l.x, l.z, l.nx, l.nz, l.width, l.y0, l.y1);
  if (shot.length === 0) return a;
  a.push(shot.length);
  for (const i of shot) a.push(i);
  return a;
}

/** Loads the world; returns its box count (negative: refused). */
export function loadWorld(sim: SimExports, w: World, t = w.terrain): number {
  if (w.ground && !t) throw new Error("wasm: the world has ground but no terrain spec to give the rules");
  const a = encodeWorld(w, t),
    at = sim.hf_alloc(a.length);
  if (!at) throw new Error("wasm: no memory for the world");
  new Float64Array(sim.memory.buffer, at, a.length).set(a);
  return sim.hf_world_load(a.length);
}
