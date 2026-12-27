import * as THREE from "three/webgpu";

/** The gap between the top of a head and its chevron's tip on screen, CSS px. */
export const HEAD_GAP = 6;

/** Somebody to mark on the screen: `at` their place on the ground and `eye` the eye's height over it, m. `top`: the top of
 *  the head as drawn (world, m), when the body can be read; else the mark goes HEAD_TOP over the eye. */
export interface Mate {
  at: [number, number, number];
  eye: number;
  name: string;
  seat: number;
  top?: number[] | null;
}

/** The middle of the skull past the head joint along the neck, and the helmet's reach around it, m (the UE5 mannequin's
 *  head joint sits where the skull meets the neck). */
const SKULL = 0.1,
  HELMET = 0.13;
/** The highest point of a drawn head from its neck and head joints (world, m), standing, crouched or lying: the skull's
 *  middle SKULL on from the head joint the way the neck runs, and HELMET above that. Written into `out`. */
export function headTop(neck: ArrayLike<number>, head: ArrayLike<number>, out: number[]): number[] {
  const x = head[0] - neck[0],
    y = head[1] - neck[1],
    z = head[2] - neck[2],
    k = SKULL / (Math.hypot(x, y, z) || 1);
  out[0] = head[0] + x * k;
  out[1] = head[1] + y * k + HELMET;
  out[2] = head[2] + z * k;
  return out;
}

/** The top of the head above the eye, m. */
const HEAD_TOP = 0.15;
/** Where on screen (CSS px) a mark over `m` goes, or null when it is behind the camera; written into `out`. */
export function markAt(
  m: Mate,
  camera: THREE.Camera,
  w: number,
  h: number,
  v = new THREE.Vector3(),
  out = { x: 0, y: 0, far: 0 },
): { x: number; y: number; far: number } | null {
  if (m.top) v.set(m.top[0], m.top[1], m.top[2]);
  else v.set(m.at[0], m.at[1] + m.eye + HEAD_TOP, m.at[2]);
  const far = v.distanceTo(camera.position);
  v.project(camera);
  if (!(v.z > -1 && v.z < 1)) return null;
  out.x = (v.x * 0.5 + 0.5) * w;
  out.y = (0.5 - v.y * 0.5) * h - HEAD_GAP;
  out.far = far;
  return out;
}
