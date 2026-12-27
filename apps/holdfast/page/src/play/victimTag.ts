// Whether the replay's "You" tag would stand on the killer's gun, or name a body the gun hides (playMode.ts).
import * as THREE from "three/webgpu";

// The gun as the eye meets it: a round bar GUN_R m thick about the line from its muzzle back past the eye, at the size a gun
// whose muzzle is REACH m off is drawn. Hidden, the tag comes back only once clear of a bar KEPT times as thick.
const GUN_R = 0.035,
  REACH = 0.7,
  KEPT = 1.35;
// The body as drawn on the screen: a strip HALF_W m to either side of the line from its place on the ground to the top of its
// head, the half toward the head, which the tag names: the sights hide the legs of anyone aimed at.
const HALF_W = 0.3,
  UP_BODY = [0.5, 0.7, 0.9, 1],
  ACROSS = [-HALF_W, 0, HALF_W];

export function gunHides() {
  const eye = new THREE.Vector3(),
    ahead = new THREE.Vector3(),
    right = new THREE.Vector3(),
    ray = new THREE.Vector3(),
    rel = new THREE.Vector3(),
    foot = new THREE.Vector3(),
    up = new THREE.Vector3(),
    side = new THREE.Vector3();
  const spot = new THREE.Vector3();
  let hidden = false,
    thick = 0,
    long = 0;
  // The ray from the eye through `p` (world) passes within the bar: both lines taken from the eye, `rel` the bar's off it.
  const behind = (p: THREE.Vector3) => {
    ray.copy(p).sub(eye);
    const far = ray.length();
    ray.divideScalar(far);
    const c = ray.dot(ahead),
      across = Math.max(1e-6, 1 - c * c),
      t = Math.min(long, Math.max(0, (ray.dot(rel) * c) / across));
    const s = Math.max(0, ray.dot(rel) + t * c);
    if (s > far) return false;
    return (
      Math.hypot(rel.x + ahead.x * t - ray.x * s, rel.y + ahead.y * t - ray.y * s, rel.z + ahead.z * t - ray.z * s) <
      thick
    );
  };
  return {
    /** True while the tag should not show: `tag` is its foot on the screen (-1 to 1 each way), `muzzle` the gun's as drawn,
     *  `at` and `top` the body's place on the ground and the top of its head, m. */
    step(
      camera: THREE.Camera,
      muzzle: THREE.Vector3,
      tag: { x: number; y: number },
      at: ArrayLike<number>,
      top: ArrayLike<number>,
    ): boolean {
      eye.setFromMatrixPosition(camera.matrixWorld);
      ahead.set(0, 0, -1).transformDirection(camera.matrixWorld);
      right.set(1, 0, 0).transformDirection(camera.matrixWorld);
      rel.copy(muzzle).sub(eye);
      long = rel.dot(ahead);
      thick = GUN_R * Math.min(1, long / REACH) * (hidden ? KEPT : 1);
      rel.addScaledVector(ahead, -long);
      if (behind(foot.set(tag.x, tag.y, 0.99).unproject(camera))) return (hidden = true);
      up.set(top[0] - at[0], top[1] - at[1], top[2] - at[2]);
      let covered = 0,
        seen = 0;
      for (const u of UP_BODY)
        for (const a of ACROSS) {
          side.set(at[0], at[1], at[2]).addScaledVector(up, u).addScaledVector(right, a);
          // What is off the screen is hidden by no gun.
          spot.copy(side).project(camera);
          if (Math.abs(spot.x) > 1 || Math.abs(spot.y) > 1 || spot.z > 1) continue;
          seen++;
          if (behind(side)) covered++;
        }
      return (hidden = covered * 2 > seen);
    },
    reset() {
      hidden = false;
    },
  };
}
