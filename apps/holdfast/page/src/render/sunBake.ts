export const SUN_FILE = "/terrain/sun.bin";
const VERSION = 4,
  HEAD = 24,
  KINDS = ["broad", "oak", "fir", "cypress"] as const;
type Crowns = Record<(typeof KINDS)[number], [number, number, number]>;

/** What a bake holds: a grid of shadow tops in metres, and what it was baked from. */
export interface SunBake {
  n: number;
  minX: number;
  minZ: number;
  cell: number;
  sun: [number, number, number];
  /** The play world's hf_world_hash and box count, as public/world/play.json records them. */
  world: { hash: number; boxes: number };
  /** Each tree kind's crown as a spheroid at scale 1: centre height, across and up radii (from scatter.glb's leaves). */
  crowns: Crowns;
  /** The furthest, flat, any crown's shade lies from its trunk. */
  reach: number;
  top: Float32Array;
}

/** A crown from its leaves' bounds in model space, thinned to 0.8 as the cards are not solid. */
const crownOf = (min: ArrayLike<number>, max: ArrayLike<number>): [number, number, number] => [
  (min[1] + max[1]) / 2,
  0.4 * Math.max(max[0] - min[0], max[2] - min[2]),
  0.4 * (max[1] - min[1]),
];

const FLOOR = -50;

/** Height `k` guessed from the three before it, as if the ground ran on flat: left plus up less the corner (0 off the grid). */
const planeOf = (cm: Uint16Array, k: number, n: number): number => {
  const left = k % n > 0,
    up = k >= n;
  return (left ? cm[k - 1] : 0) + (up ? cm[k - n] : 0) - (left && up ? cm[k - n - 1] : 0);
};

/** Reads encodeSun's bytes, refusing a file of another version or length. */
export function decodeSun(bytes: ArrayBuffer): SunBake {
  const head = new Float64Array(bytes.slice(0, HEAD * 8)),
    n = head[1];
  if (head[0] !== VERSION) throw new Error(`${SUN_FILE} is an older bake (version ${head[0]}, not ${VERSION})`);
  const packed = new Uint8Array(bytes, HEAD * 8),
    cm = new Uint16Array(packed.length >> 1);
  if (packed.length !== n * n * 2) throw new Error(`${SUN_FILE} holds ${cm.length} heights, not ${n * n}`);
  const top = new Float32Array(cm.length);
  for (let k = 0; k < cm.length; k++) {
    const folded = (packed[k] << 8) | packed[cm.length + k];
    cm[k] = planeOf(cm, k, n) + ((folded >> 1) ^ -(folded & 1));
    top[k] = cm[k] / 100 + FLOOR;
  }
  const c = Array.from(head.subarray(10, 22)),
    crowns = Object.fromEntries(KINDS.map((k, i) => [k, c.slice(i * 3, i * 3 + 3)])) as Crowns;
  return {
    n,
    minX: head[2],
    minZ: head[3],
    cell: head[4],
    sun: [head[5], head[6], head[7]],
    world: { hash: head[8], boxes: head[9] },
    crowns,
    reach: head[22],
    top,
  };
}

/** Refuses a bake made for another play world than the one built. */
export function checkSunWorld(bake: Pick<SunBake, "world">, hash: number, boxes: number): void {
  if (bake.world.hash !== hash || bake.world.boxes !== boxes)
    throw new Error(
      `${SUN_FILE} was baked for world ${bake.world.hash.toString(16).padStart(8, "0")} with ${bake.world.boxes} boxes, this is ${hash.toString(16).padStart(8, "0")} with ${boxes}`,
    );
}

/** Refuses a bake whose tree crowns are not scatter.glb's (`leaves` gives each kind's leaf bounds in model space). */
export function checkSunCrowns(
  bake: Pick<SunBake, "crowns">,
  leaves: (kind: (typeof KINDS)[number]) => [ArrayLike<number>, ArrayLike<number>],
): void {
  for (const k of KINDS) {
    const want = crownOf(...leaves(k));
    if (want.some((v, i) => Math.abs(v - bake.crowns[k][i]) > 1e-3))
      throw new Error(`${SUN_FILE} was baked for other ${k} crowns than /models/scatter.glb's`);
  }
}
