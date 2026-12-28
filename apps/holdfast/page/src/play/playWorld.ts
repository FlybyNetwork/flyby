// The collision world play mode builds, with nothing drawn.
import * as THREE from "three/webgpu";
import type { Box, World } from "../sim/types.ts";
import type { Material } from "../sim/material.ts";
import { YARD_HOLLOW, YARD_MADE } from "../sim/world.ts";

const WORLD_FILE = "/world/play.bin",
  WORLD_INFO = "/world/play.json";

/** What the bake records beside the encoded world. */
export interface WorldInfo {
  hash: string;
  boxes: number;
  yard: number;
  scatter: number;
  town: number;
  dock: number;
  codeYard: number;
  sheer: number;
  bodyOnly: number;
  capsules: number;
  materials: Record<Material, number>;
  bytes: number;
  island: string;
}

/** Each object's box as three.js measures it, as play mode hands the rules its yard. */
export const measureBoxes = (objects: THREE.Object3D[]): Box[] =>
  objects.map((o) => {
    const b = new THREE.Box3().setFromObject(o);
    return { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] };
  });

/** The yard's meshes, undrawn. */
/** The floor at (x, z): the land, or a low solid bodies meet lying on it (a street, a kerb, a floor). */
function floorAt(world: Pick<World, "floor" | "ground" | "boxes" | "sheer">, x: number, z: number): number {
  const land = world.ground?.(x, z) ?? world.floor,
    sheer = new Set(world.sheer);
  return Math.max(
    land,
    ...world.boxes
      .filter(
        (b, i) =>
          !b.shot &&
          !sheer.has(i) &&
          x > b.min[0] &&
          x < b.max[0] &&
          z > b.min[2] &&
          z < b.max[2] &&
          b.min[1] <= land + 0.1 &&
          b.max[1] <= land + 1,
      )
      .map((b) => b.max[1]),
  );
}
/** Where a body put down at (x, z) stands: 0.1 m over the floor. */
export const standAt = (world: Parameters<typeof floorAt>[0], x: number, z: number): number =>
  floorAt(world, x, z) + 0.1;

/** The yard's boxes (as measureBoxes gives them, in YARD's order) with what each is made of and the hollow ones marked. */
export function madeYard(boxes: Box[]): Box[] {
  if (boxes.length !== YARD_MADE.length)
    throw new Error(`madeYard: ${boxes.length} yard boxes, YARD_MADE names ${YARD_MADE.length}`);
  return boxes.map((b, i) =>
    YARD_HOLLOW.has(i) ? { ...b, mat: YARD_MADE[i], hollow: true as const } : { ...b, mat: YARD_MADE[i] },
  );
}

/** Compares the world play mode built (its hf_world_hash and box count) with the baked file's record, when there is one. */
export async function checkBakedWorld(hash: number, boxes: number): Promise<void> {
  const res = await fetch(WORLD_INFO).catch(() => null);
  if (!res?.ok || (res.headers.get("content-type") ?? "").startsWith("text/html")) return;
  const baked = (await res.json()) as WorldInfo,
    built = hash.toString(16).padStart(8, "0");
  if (baked.hash !== built || baked.boxes !== boxes) {
    console.error(
      `[holdfast] WORLD MISMATCH: play mode built world ${built} with ${boxes} boxes, the baked ${WORLD_FILE} is ${baked.hash} with ${baked.boxes} boxes (yard ${baked.yard}, scatter ${baked.scatter}, town ${baked.town}, dock ${baked.dock}, code yard ${baked.codeYard}): a server on the baked file would not play this world. Find what changed.`,
    );
  } else console.info(`[holdfast] world ${built} (${boxes} boxes) matches the baked ${WORLD_FILE}`);
}
