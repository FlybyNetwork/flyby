import * as THREE from "three/webgpu";
import {
  texture,
  positionWorld,
  positionView,
  cameraPosition,
  cameraNear,
  cameraFar,
  viewportLinearDepth,
  transformNormalToView,
  vec2,
  vec3,
  float,
  mix,
  smoothstep,
  mx_noise_float,
  mx_noise_vec3,
} from "three/tsl";
import { drift, frameClock, type N } from "./noise.ts";
import type { Grid } from "../sim/terrain.ts";
import { SEA } from "../sim/island.ts";

/** The water's slow breath here, 0 to 1: how far up the shore the foam and the wet film reach, a few metres at most. */
export const swash = (p: N): N =>
  frameClock
    .mul(0.45)
    .add(mx_noise_float(vec3(p.mul(0.015), 7)).mul(5))
    .sin()
    .mul(0.5)
    .add(0.5);

/** The sea, coloured by how deep the ground under it is, read from the land's own heights at any point (not per cell),
 *  so its edge is the smooth line where the interpolated ground meets the water. The engine's haze takes it whole into
 *  the sky's horizon colour before its rim. */
export function seaMaterial(grid: Grid): THREE.MeshStandardNodeMaterial {
  const { nx, nz, minX, minZ, cell, h } = grid,
    data = new Uint16Array(nx * nz);
  for (let k = 0; k < data.length; k++) data[k] = THREE.DataUtils.toHalfFloat(h[k]);
  const heights = new THREE.DataTexture(data, nx, nz, THREE.RedFormat, THREE.HalfFloatType);
  heights.magFilter = heights.minFilter = THREE.LinearFilter;
  heights.needsUpdate = true;

  const p: N = positionWorld.xz,
    dist = positionWorld.distance(cameraPosition);
  const at = (q: N): N => texture(heights, q.sub(vec2(minX, minZ)).div(cell).add(0.5).div(vec2(nx, nz))).r;
  const depth: N = float(SEA).sub(at(p)).max(0);
  // None of the sea over ground above it: far off the depth buffer cannot tell land a hand above the water from the water.
  const wet: N = smoothstep(0, 0.04, float(SEA).sub(at(p)));
  // Metres out from the waterline, from the depth and how fast the bed falls away: a flat shelf keeps its foam a line.
  const fall: N = vec2(
    at(p.add(vec2(cell, 0))).sub(at(p.sub(vec2(cell, 0)))),
    at(p.add(vec2(0, cell))).sub(at(p.sub(vec2(0, cell)))),
  )
    .length()
    .div(2 * cell);
  const out: N = depth.div(fall.max(0.012));
  const reachUp = swash(p);
  // How deep what the view meets under the surface here lies, from the depth drawn before the sea: the seabed, a slipway,
  // a pier's foot. Far off the depth buffer is too coarse, and the land's heights take over.
  const behind: N = viewportLinearDepth.mul(cameraFar.sub(cameraNear)).add(cameraNear);
  const path: N = behind.div(positionView.z.negate()).sub(1).max(0).mul(dist);
  const under: N = path.mul(cameraPosition.y.sub(SEA).max(0)).div(dist),
    distant: N = smoothstep(80, 160, dist);

  // Foam where the breath runs up, broken by a drifting noise, and a fainter line a little further out.
  const breaks: N = smoothstep(
    0.3,
    0.7,
    mx_noise_float(vec3(p.mul(0.32), frameClock.mul(0.08)))
      .mul(0.5)
      .add(0.5),
  );
  const edge = smoothstep(reachUp.mul(2).add(1.2), 0.2, out);
  const outer = smoothstep(1.2, 0, out.sub(reachUp.mul(3).add(6)).abs())
    .mul(smoothstep(2.5, 1, depth))
    .mul(0.45);
  // Only on the land itself: none over a slipway or a pier standing in the shallows, nor round a swimmer.
  const onLand: N = mix(smoothstep(0.6, 0.2, under.sub(depth).abs()), float(1), distant);
  const foam: N = edge.max(outer).mul(breaks.mul(0.7).add(0.3)).mul(onLand);

  // Murk by the length of ray in water to what lies under it, so a swimmer's legs fade with their depth and a slipway or a
  // pier's foot shows through as the seabed does; far off, a slant through the land's depth.
  const inWater: N = mix(path, depth.mul(3), distant);
  const murk: N = float(1).sub(inWater.mul(-0.8).exp()).mul(0.75).add(0.25);
  const water: N = mix(vec3(0.035, 0.15, 0.16), vec3(0.012, 0.065, 0.095), smoothstep(0, 6, inWater).sqrt());
  const m = new THREE.MeshStandardNodeMaterial({ transparent: true });
  m.colorNode = mix(water, vec3(0.75, 0.78, 0.76), foam);
  m.opacityNode = murk.max(foam.mul(0.9)).mul(wet);
  m.roughnessNode = mix(float(0.14), float(0.6), foam);
  m.metalnessNode = float(0);

  // Ripples: two drifting fields of slope, faded with distance so the far sea neither shimmers nor lies dead flat.
  const near = smoothstep(220, 15, dist).mul(0.8).add(0.2);
  const q: N = p.sub(drift(1.5));
  const slope: N = mx_noise_vec3(vec3(q.mul(0.11), frameClock.mul(0.18)))
    .xy.mul(0.07)
    .add(mx_noise_vec3(vec3(q.mul(0.5).add(9), frameClock.mul(0.35))).xy.mul(0.035));
  m.normalNode = transformNormalToView(vec3(slope.x.mul(near), 1, slope.y.mul(near)).normalize());

  return m;
}
