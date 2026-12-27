import * as THREE from "three/webgpu";
import type { Box, Traversing } from "../sim/types.ts";

// The traversal already identifies the top and approach. Find the front
// of that surface once on entry. A slope or irregular ledge with no matching
// box keeps the clip's gesture without a per-frame terrain or mesh query.
export function ledgePoint(t: Traversing, boxes: readonly Box[], depth = 0.12): THREE.Vector3 | null {
  const top = t.y + t.height;
  const ray = new THREE.Ray(new THREE.Vector3(t.x, top - 0.01, t.z), new THREE.Vector3(t.dx, 0, t.dz));
  const box = new THREE.Box3(),
    hit = new THREE.Vector3();
  let nearest = t.travel + 0.01,
    surface: Box | undefined;
  for (const b of boxes) {
    // A climb's ledge is a top bodies meet: shot-only boxes are no body's.
    if (b.shot || Math.abs(b.max[1] - top) > 0.005) continue;
    box.min.fromArray(b.min);
    box.max.fromArray(b.max);
    if (!ray.intersectBox(box, hit)) continue;
    const distance = hit.distanceTo(ray.origin);
    if (distance < nearest) {
      nearest = distance;
      surface = b;
    }
  }
  if (!surface) return null;
  // A palm-width in from the lip, on the free side, staying on the top
  // even for a diagonal approach or an obstacle narrower than the shoulders.
  const point = ray.at(nearest + depth, hit);
  const inset = (x: number, i: 0 | 2) => {
    const a = surface!.min[i],
      b = surface!.max[i],
      pad = Math.min(0.045, (b - a) / 2);
    return THREE.MathUtils.clamp(x, a + pad, b - pad);
  };
  return point.set(inset(point.x + 0.16 * t.dz, 0), top + 0.04, inset(point.z - 0.16 * t.dx, 2));
}
