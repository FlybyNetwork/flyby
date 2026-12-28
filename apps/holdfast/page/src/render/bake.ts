import * as THREE from "three/webgpu";
import { uv, vec2, vec3, vec4, float, normalize } from "three/tsl";
import type { N } from "./noise.ts";
import { buildPipelines } from "./asyncPipelines.ts";

interface Shade {
  color: N;
  rough: N;
  metal?: N;
  ao?: N;
  tintMask?: N;
}

export interface SurfaceDef {
  /** Metres covered by one repeat of the texture. */
  tile: number;
  /** Height range in metres, used to scale the normal map. */
  relief: number;
  height(uv: N): N;
  shade(uv: N, h: N): Shade;
}

export interface BakedSurface {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  ormMap: THREE.Texture;
  tile: number;
}

function target(size: number, srgb: boolean, anisotropy: number): THREE.RenderTarget {
  const rt = new THREE.RenderTarget(size, size, {
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const t = rt.texture;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = anisotropy;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return rt;
}

/** Renders a procedural surface once into tiling albedo / normal / occlusion-roughness-metal textures. */
export async function bakeSurface(
  renderer: THREE.WebGPURenderer,
  def: SurfaceDef,
  size: number,
): Promise<BakedSurface> {
  const st = uv();
  const h = def.height(st);
  const s = def.shade(st, h);

  const e = 1 / size;
  const slope = def.relief / (2 * e * def.tile);
  const dx = def
    .height(st.add(vec2(e, 0)))
    .sub(def.height(st.sub(vec2(e, 0))))
    .mul(slope);
  const dy = def
    .height(st.add(vec2(0, e)))
    .sub(def.height(st.sub(vec2(0, e))))
    .mul(slope);
  const n = normalize(vec3(dx.negate(), dy.negate(), 1));

  const outputs: [N, boolean][] = [
    // Surface colours are authored as sRGB values; the target stores linear.
    [vec4(s.color.max(0).pow(2.2), s.tintMask ?? float(1)), true],
    [vec4(n.mul(0.5).add(0.5), h), false],
    [vec4(s.ao ?? float(1), s.rough, s.metal ?? float(0), 1), false],
  ];
  const anisotropy = Math.min(8, renderer.getMaxAnisotropy());
  const passes = outputs.map(([node, srgb]) => {
    const mat = new THREE.NodeMaterial();
    mat.fragmentNode = node;
    return { rt: target(size, srgb, anisotropy), mat, quad: new THREE.QuadMesh(mat) };
  });
  const draw = () => {
    for (const { rt, quad } of passes) {
      renderer.setRenderTarget(rt);
      quad.render(renderer);
    }
    renderer.setRenderTarget(null);
  };
  await buildPipelines(renderer, draw);
  draw();
  for (const { mat } of passes) mat.dispose();
  const textures = passes.map((p) => p.rt.texture);
  return { map: textures[0], normalMap: textures[1], ormMap: textures[2], tile: def.tile };
}
