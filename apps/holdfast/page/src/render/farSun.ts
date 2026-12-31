import * as THREE from "three/webgpu";
import {
  If,
  cameraPosition,
  float,
  min,
  mix,
  normalWorld,
  positionView,
  reference,
  renderGroup,
  shadowPositionWorld,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec4,
} from "three/tsl";
import { SunShadowNode } from "three/addons/lights/SunShadowNode.js";
import { SunLightNode } from "three/addons/lights/SunLightNode.js";
import type { SunLight } from "three/addons/lights/SunLight.js";
import type { SunLightShadow } from "three/addons/lights/SunLightShadow.js";
import type { N } from "./noise.ts";
import { fetchBuilt } from "./ground.ts";
import { SWAP_SLACK, TREE_LEVELS } from "../play/scatter.ts";
import { SUN_FILE, checkSunCrowns, checkSunWorld, decodeSun, type SunBake } from "./sunBake.ts";

// The sun's shadow past the live cascades, baked once: the sun stands still in a match.
// A surface is read half a metre up its normal; SOFT metres of shadow depth take it from sun to shade.
const UP = 0.5,
  SOFT = 0.6;

let baked: (SunBake & { map: THREE.DataTexture }) | undefined;

/** Loads the bake, refusing one made for another sun. */
export async function loadFarSun(toSun: THREE.Vector3): Promise<void> {
  const res = await fetchBuilt(SUN_FILE, "application/octet-stream");
  const bake = decodeSun(await new Response(res.body!.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const [x, y, z] = bake.sun;
  if (Math.hypot(x - toSun.x, y - toSun.y, z - toSun.z) > 1e-4)
    throw new Error(`${SUN_FILE} was baked for another sun`);
  const map = new THREE.DataTexture(
    Uint16Array.from(bake.top, (v) => THREE.DataUtils.toHalfFloat(v)),
    bake.n,
    bake.n,
    THREE.RedFormat,
    THREE.HalfFloatType,
  );
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  baked = { ...bake, map };
}

/** Refuses a bake made for another play world than the one built (its hf_world_hash and box count). */
export const checkFarSunWorld = (hash: number, boxes: number): void => {
  if (baked) checkSunWorld(baked, hash, boxes);
};
/** Refuses a bake made for other tree crowns than scatter.glb's leaves, each kind's bounds in model space. */
export const checkFarSunCrowns = (leaves: Parameters<typeof checkSunCrowns>[1]): void => {
  if (baked) checkSunCrowns(baked, leaves);
};

/** How far, flat from the camera, the bake must fully shade for trees: none past its last casting level (scatter.ts
 *  placeTrees, by flat distance, less the swap's slack) shades ground nearer than its crown's reach. */
const treesBakedFrom = (reach: number): number => TREE_LEVELS[1] - SWAP_SLACK - reach;

/** How much of the baked sun reaches this surface, 0 to 1. */
const farSun = (): N => {
  if (!baked) throw new Error("the far sun was read before loadFarSun");
  const { map, n, minX, minZ, cell } = baked;
  const at: N = (shadowPositionWorld as N).add(normalWorld.mul(UP));
  const top: N = texture(map, at.xz.sub(vec2(minX - cell / 2, minZ - cell / 2)).div(cell * n)).r;
  return smoothstep(-SOFT, 0, at.y.sub(top));
};

type Inner = {
  shadow: SunLightShadow & { _cascadeData: THREE.Vector4[] };
  shadowMap: THREE.RenderTarget;
  _filterShadow: object;
  depthLayer: number;
  setupShadowCoord(builder: THREE.NodeBuilder, at: N): N;
  setupShadowFilter(builder: THREE.NodeBuilder, o: object): N;
};

// three's cascade walk (SunShadowNode._setupCascades, r18x) with the baked shadow behind the last cascade in place of full
// sun, so each cascade's own fade band blends into it: no seam, and no double shade inside the live range.
class FarSunShadowNode extends SunShadowNode {
  _setupCascades(builder: THREE.NodeBuilder, filterFn: unknown): N {
    (builder as unknown as { observer: { hasNode: boolean } }).observer.hasNode = true;
    const self = this as unknown as Inner,
      { shadow, shadowMap } = self;
    const shadowIntensity = reference("intensity", "float", shadow).setGroup(renderGroup);
    const normalBias = reference("normalBias", "float", shadow).setGroup(renderGroup);
    const shadowPosition = vec4((shadowPositionWorld as N).add(normalWorld.mul(normalBias)), 1).toVar();
    const viewDepth = positionView.z.negate().toVar();
    const far = float(farSun()).toVar("farSun"),
      shadowValue = far.toVar("shadowValue");
    for (let i = shadow.getViewportCount() - 1; i >= 0; i--) {
      const shadowMatrix = uniform("mat4")
        .setGroup(renderGroup)
        .onRenderUpdate(() => shadow.getMatrix(i));
      const cascade = uniform("vec4")
        .setGroup(renderGroup)
        .onRenderUpdate(() => shadow._cascadeData[i]);
      If(viewDepth.greaterThanEqual(cascade.x).and(viewDepth.lessThan(cascade.y)), () => {
        const shadowCoord = self.setupShadowCoord(builder, shadowMatrix.mul(shadowPosition));
        const cascadeShadow = self.setupShadowFilter(builder, {
          filterFn,
          shadowTexture: shadowMap.texture,
          depthTexture: shadowMap.depthTexture,
          shadowCoord,
          shadow: self._filterShadow,
          depthLayer: self.depthLayer,
        });
        shadowValue.assign(mix(cascadeShadow, shadowValue, smoothstep(cascade.z, cascade.y, viewDepth)));
      });
    }
    // Trees past their last casting level stand in the live range without a live shadow: the bake shades them from there.
    const flat = (shadowPositionWorld as N).xz.distance(cameraPosition.xz),
      from = treesBakedFrom(baked?.reach ?? 0);
    shadowValue.assign(min(shadowValue, mix(1, far, smoothstep(from - 10, from, flat))));
    return mix(1, shadowValue, shadowIntensity);
  }
}

/** The sun's light node, its shadow carried past the cascades by the bake. Register it with SunLight.registerNode. */
export class FarSunLightNode extends SunLightNode {
  override setupShadowNode() {
    return new FarSunShadowNode(this.light as SunLight);
  }
}
