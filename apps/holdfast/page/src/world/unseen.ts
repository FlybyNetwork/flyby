import * as THREE from "three/webgpu";
import type { Box } from "../sim/types.ts";
import type { Grid } from "../sim/terrain.ts";

/** Where an eye can be: a rectangle of ground, up to a height. */
type Area = { minX: number; maxX: number; minZ: number; maxZ: number; top: number };

/** The rectangle under `boxes`, up to `top`. */
export function areaOver(boxes: Box[], top: number): Area {
  const a = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, top };
  for (const b of boxes) {
    a.minX = Math.min(a.minX, b.min[0]);
    a.maxX = Math.max(a.maxX, b.max[0]);
    a.minZ = Math.min(a.minZ, b.min[2]);
    a.maxZ = Math.max(a.maxZ, b.max[2]);
  }
  return a;
}

type Rect = { x0: number; x1: number; z0: number; z1: number };
const WIDEST = 400;

/** The meshes under `roots` (static, top-level) that the ground hides from every eye in `area`, however low; `low` holds
 *  per cell the lowest the drawn ground goes in it, none off the grid. Over a stretch [t0, t1] of their length, all
 *  sight lines from a piece of the area to a piece of a root lie in the rectangle bounding where they are at t0 and t1,
 *  under the higher blend of the two tops there: the pair is hidden when, for some stretch, every cell that rectangle
 *  touches is higher. Pieces are halved until that holds or both are a cell wide; no line is sampled. A set whose
 *  shadow could fall within the sun's shadow reach of the area is kept: leaving it out would take its shadow too. That
 *  reach is a depth along the view, so over the ground it is `stretch` times as far: the most `viewStretch` may be. */
export function hiddenFrom(
  roots: THREE.Object3D[],
  low: Grid,
  area: Area,
  sun: { position: THREE.Vector3; shadow: { camera: { far: number } } },
  stretch: number,
): THREE.Mesh[] {
  const eyes: Rect = { x0: area.minX, x1: area.maxX, z0: area.minZ, z1: area.maxZ };
  let floor = Infinity;
  for (const y of Array.from(low.h)) if (y > -Infinity) floor = Math.min(floor, y);
  // A shadow falls as far past its caster as the caster stands over the lowest ground, times the sun's slope.
  const slope = Math.hypot(sun.position.x, sun.position.z) / Math.max(1e-6, sun.position.y),
    reach = sun.shadow.camera.far * stretch;
  const near = (b: THREE.Box3) =>
    b.isEmpty() ||
    Math.max(b.max.x - b.min.x, b.max.z - b.min.z) > WIDEST ||
    Math.hypot(
      Math.max(0, b.min.x - area.maxX, area.minX - b.max.x),
      Math.max(0, b.min.z - area.maxZ, area.minZ - b.max.z),
    ) <=
      reach + Math.max(0, b.max.y - floor) * slope;
  // Whether the ground is above `y` in every cell the rectangle touches.
  const over = (x0: number, x1: number, z0: number, z1: number, y: number) => {
    const i0 = Math.floor((x0 - low.minX) / low.cell),
      i1 = Math.floor((x1 - low.minX) / low.cell);
    const j0 = Math.floor((z0 - low.minZ) / low.cell),
      j1 = Math.floor((z1 - low.minZ) / low.cell);
    if (i0 < 0 || j0 < 0 || i1 >= low.nx || j1 >= low.nz) return false;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (!(low.h[j * low.nx + i] > y)) return false;
    return true;
  };
  const blocked = (e: Rect, t: Rect, top: number) => {
    const far = Math.max(Math.abs(t.x0 + t.x1 - e.x0 - e.x1), Math.abs(t.z0 + t.z1 - e.z0 - e.z1)) / 2;
    const n = Math.max(1, Math.ceil(far / low.cell)),
      at = (a: number, b: number, s: number) => a + (b - a) * s;
    for (let k = 0; k < n; k++) {
      const s0 = k / n,
        s1 = (k + 1) / n;
      if (
        over(
          Math.min(at(e.x0, t.x0, s0), at(e.x0, t.x0, s1)),
          Math.max(at(e.x1, t.x1, s0), at(e.x1, t.x1, s1)),
          Math.min(at(e.z0, t.z0, s0), at(e.z0, t.z0, s1)),
          Math.max(at(e.z1, t.z1, s0), at(e.z1, t.z1, s1)),
          Math.max(at(area.top, top, s0), at(area.top, top, s1)),
        )
      )
        return true;
    }
    return false;
  };
  const halves = (r: Rect): [Rect, Rect] =>
    r.x1 - r.x0 >= r.z1 - r.z0
      ? [
          { ...r, x1: (r.x0 + r.x1) / 2 },
          { ...r, x0: (r.x0 + r.x1) / 2 },
        ]
      : [
          { ...r, z1: (r.z0 + r.z1) / 2 },
          { ...r, z0: (r.z0 + r.z1) / 2 },
        ];
  const size = (r: Rect) => Math.max(r.x1 - r.x0, r.z1 - r.z0);
  const hides = (e: Rect, t: Rect, top: number): boolean => {
    if (blocked(e, t, top)) return true;
    if (Math.max(size(e), size(t)) <= low.cell) return false;
    const [a, b] = size(e) >= size(t) ? halves(e) : halves(t);
    return size(e) >= size(t) ? hides(a, t, top) && hides(b, t, top) : hides(e, a, top) && hides(e, b, top);
  };
  const hidden: THREE.Mesh[] = [];
  for (const r of roots) {
    const b = new THREE.Box3().setFromObject(r);
    if (near(b) || !hides(eyes, { x0: b.min.x, x1: b.max.x, z0: b.min.z, z1: b.max.z }, b.max.y)) continue;
    r.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && o.layers.isEnabled(0)) hidden.push(o as THREE.Mesh);
    });
  }
  return hidden;
}

/** How many times farther than its depth along the view a point at the corner of `camera`'s picture is. */
export function viewStretch(camera: THREE.Camera): number {
  const e = camera.projectionMatrix.elements;
  return Math.hypot(1, (1 + Math.abs(e[8])) / e[0], (1 + Math.abs(e[9])) / e[5]);
}

/** Leaves `hidden` out of every view from an eye inside `area`, their shadows too: call before each render with the
 *  eye; it changes them only when the eye crosses the area's edge. */
export function skipInside(area: Area, hidden: THREE.Mesh[]): (eye: THREE.Vector3) => void {
  let inside = false;
  return (eye) => {
    const now =
      eye.x >= area.minX && eye.x <= area.maxX && eye.z >= area.minZ && eye.z <= area.maxZ && eye.y <= area.top;
    if (now === inside) return;
    inside = now;
    for (const m of hidden)
      if (now) m.layers.disable(0);
      else m.layers.enable(0);
  };
}
