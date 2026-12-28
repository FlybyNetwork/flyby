import * as THREE from "three/webgpu";
import {
  uv,
  texture,
  vec2,
  vec3,
  mix,
  smoothstep,
  positionWorld,
  normalWorld,
  normalMap,
  mx_noise_float,
  color,
  abs,
} from "three/tsl";
import type { BakedSurface } from "./bake.ts";
import type { N } from "./noise.ts";

interface SurfaceOptions {
  /** Paint colour applied where the surface is tintable (plaster coat, paint). */
  tint?: THREE.ColorRepresentation;
  /** 0..1 dirt band rising from the ground on vertical faces. */
  grime?: number;
  /** World height of the ground the grime band rises from; 0, the yard's floor, by default. */
  ground?: number;
  normalScale?: number;
  /** Multiplies baked roughness; below 1 reads as damp or polished. */
  roughness?: number;
  /** For a mesh with no texture coordinates: the surface is laid on by where each face is in the world and which way
   *  it looks. Flat-shaded detail only, since a normal map needs the mesh's own coordinates. */
  world?: boolean;
}

export function surfaceMaterial(b: BakedSurface, o: SurfaceOptions = {}): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial();
  let st: N = uv().div(b.tile);
  if (o.world) {
    const n = abs(normalWorld),
      p = positionWorld;
    const side: N = mix(vec2(p.x, p.y), vec2(p.z, p.y), smoothstep(0.45, 0.55, n.x));
    st = mix(side, vec2(p.x, p.z), smoothstep(0.65, 0.75, n.y)).div(b.tile);
  }
  const alb: N = texture(b.map, st);
  const orm: N = texture(b.ormMap, st);
  const nrm: N = texture(b.normalMap, st);

  let col: N = alb.rgb;
  if (o.tint !== undefined) col = mix(col, col.mul(color(new THREE.Color(o.tint))), alb.a);

  const macro = mx_noise_float(positionWorld.mul(0.13)).mul(0.5).add(0.5);
  col = col.mul(mix(0.86, 1.08, macro));

  if (o.grime) {
    const ragged = mx_noise_float(positionWorld.mul(vec3(1.7, 0.4, 1.7))).mul(0.45);
    const band = smoothstep(1.3, 0, positionWorld.y.sub(o.ground ?? 0).add(ragged))
      .mul(abs(normalWorld.y).oneMinus())
      .mul(o.grime);
    col = mix(col, col.mul(vec3(0.58, 0.52, 0.45)), band);
  }

  m.colorNode = col;
  m.roughnessNode = o.roughness === undefined ? orm.g : orm.g.mul(o.roughness).clamp(0.04, 1);
  m.metalnessNode = orm.b;
  m.aoNode = orm.r;
  if (!o.world) m.normalNode = normalMap(nrm.rgb, vec2(o.normalScale ?? 1));
  return m;
}
