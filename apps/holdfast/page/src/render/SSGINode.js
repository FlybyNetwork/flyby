// From three.js r187 (examples/jsm/tsl/display/SSGINode.js), MIT licence, copyright three.js authors.
// Differs: neighbouring samples on one surface join into one occluder, sky and held-gun samples do not, and reduced-size output is upsampled by depth.
import {
  RenderTarget,
  Vector2,
  Node,
  QuadMesh,
  NodeMaterial,
  RendererUtils,
  MathUtils,
  RGBFormat,
  RedFormat,
  UnsignedInt101111Type,
  UnsignedByteType,
} from "three/webgpu";
import {
  clamp,
  normalize,
  reference,
  Fn,
  NodeUpdateType,
  uniform,
  vec4,
  passTexture,
  uv,
  getViewPosition,
  screenCoordinate,
  float,
  sub,
  fract,
  dot,
  vec2,
  rand,
  vec3,
  Loop,
  Continue,
  mul,
  min,
  PI,
  cos,
  sin,
  uint,
  cross,
  acos,
  sign,
  pow,
  luminance,
  If,
  max,
  abs,
  Break,
  sqrt,
  HALF_PI,
  div,
  ceil,
  shiftRight,
  convertToTexture,
  bool,
  getNormalFromDepth,
  countOneBits,
  interleavedGradientNoise,
  property,
  outputStruct,
  context,
  isBackgroundDepth,
  projectionDepth,
  floor,
  perspectiveDepthToViewZ,
} from "three/tsl";

const _quadMesh = /*@__PURE__*/ new QuadMesh();
const _size = /*@__PURE__*/ new Vector2();

// From Activision GTAO paper: https://www.activision.com/cdn/research/s2016_pbs_activision_occlusion.pptx
const _temporalRotations = [60, 300, 180, 240, 120, 0];
const _spatialOffsets = [0, 0.5, 0.25, 0.75];

let _rendererState;

/**
 * Post processing node for applying Screen Space Global Illumination (SSGI) to a scene.
 *
 * References:
 * - {@link https://github.com/cdrinmatane/SSRT3}.
 * - {@link https://cdrinmatane.github.io/posts/ssaovb-code/}.
 * - {@link https://cdrinmatane.github.io/cgspotlight-slides/ssilvb_slides.pdf}.
 *
 * The quality and performance of the effect mainly depend on `sliceCount` and `stepCount`.
 * The total number of samples taken per pixel is `sliceCount` * `stepCount` * `2`. Here are some
 * recommended presets depending on whether temporal filtering is used or not.
 *
 * With temporal filtering (recommended):
 *
 * - Low: `sliceCount` of `1`, `stepCount` of `12`.
 * - Medium: `sliceCount` of `2`, `stepCount` of `8`.
 * - High: `sliceCount` of `3`, `stepCount` of `16`.
 *
 * Use for a higher slice count if you notice temporal instabilities like flickering. Reduce the sample
 * count then to mitigate the performance lost.
 *
 * Without temporal filtering:
 *
 * - Low: `sliceCount` of `2`, `stepCount` of `6`.
 * - Medium: `sliceCount` of `3`, `stepCount` of `8`.
 * - High: `sliceCount` of `4`, `stepCount` of `12`.
 *
 * @augments Node
 * @three_import import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
 */
/** The reduced size for a full size: every full pixel p has the reduced texel floor(p * scale). */
export const reducedSize = (full, scale) => Math.ceil(full * scale);

/**
 * The full-size texel reduced texel `t` shades, and the one `upsample` compares it against: floor(t / scale), inside the
 * screen. With reducedSize it is t / scale exactly for a scale of 1 / n, at any full size, odd or even.
 */
export const fullTexel = (t, full, scale) => floor(t.div(scale)).min(full.sub(1));

/** Where full pixel `p` sits among the reduced texels: fullTexel's inverse, so pixel fullTexel(t) takes all of texel t. */
export const reducedAt = (p, scale) => p.mul(scale);

/** A tap is on the pixel's surface when their depths differ by less than this share of the nearer one. */
export const UPSAMPLE_NEAR = 0.5;

/**
 * The upsample's blend of its taps ({ tent, z, value }) for a pixel at view depth `z`: tent weights scaled down by how far
 * each tap's depth is from the pixel's, none past UPSAMPLE_NEAR, so nothing bleeds across a depth edge. A sky pixel, or
 * one with no weighted tap on its surface, takes `neutral`: renormalised, far taps would hand it their value whole.
 */
export const joinTaps = (z, sky, taps, neutral) => {
  let sum, weight;

  for (const { tent, z: tz, value } of taps) {
    const off = tz.sub(z).abs().div(tz.min(z));
    const w = off.lessThan(UPSAMPLE_NEAR).select(tent.div(off.add(0.01)), 0);
    sum = sum ? sum.add(value.mul(w)) : value.mul(w);
    weight = weight ? weight.add(w) : w;
  }

  return sky.or(weight.lessThan(1e-6)).select(neutral, sum.div(weight));
};

class SSGINode extends Node {
  static get type() {
    return "SSGINode";
  }

  /**
   * Constructs a new SSGI node.
   *
   * @param {TextureNode} beautyNode - A texture node that represents the beauty or scene pass.
   * @param {TextureNode} depthNode - A texture node that represents the scene's depth.
   * @param {TextureNode} normalNode - A texture node that represents the scene's normals.
   * @param {PerspectiveCamera} camera - The camera the scene is rendered with.
   */
  constructor(beautyNode, depthNode, normalNode, camera) {
    super("vec4");

    /**
     * A texture node that represents the beauty or scene pass.
     *
     * @type {TextureNode}
     */
    this.beautyNode = beautyNode;

    /**
     * A node that represents the scene's depth.
     *
     * @type {TextureNode}
     */
    this.depthNode = depthNode;

    /**
     * A node that represents the scene's normals. If no normals are passed to the
     * constructor (because MRT is not available), normals can be automatically
     * reconstructed from depth values in the shader.
     *
     * @type {TextureNode}
     */
    this.normalNode = normalNode;

    /**
     * The resolution scale. Values towards `0.5` noticeably increase noise, so it's
     * recommended to lower the renderer's pixel ratio first. Use this property only
     * for fine-tuning performance.
     *
     * @type {number}
     * @default 1
     */
    this.resolutionScale = 1;

    /**
     * The `updateBeforeType` is set to `NodeUpdateType.FRAME` since the node renders
     * its effect once per frame in `updateBefore()`.
     *
     * @type {string}
     * @default 'frame'
     */
    this.updateBeforeType = NodeUpdateType.FRAME;

    /**
     * Number of per-pixel hemisphere slices. This has a big performance cost and should be kept as low as possible.
     * Should be in the range `[1, 4]`.
     *
     * @type {UniformNode<uint>}
     * @default 1
     */
    this.sliceCount = uniform(1, "uint");

    /**
     * Number of samples taken along one side of a given hemisphere slice. This has a big performance cost and should
     * be kept as low as possible.  Should be in the range `[1, 32]`.
     *
     * @type {UniformNode<uint>}
     * @default 12
     */
    this.stepCount = uniform(12, "uint");

    /**
     * Power function applied to AO to make it appear darker/lighter. Should be in the range `[0, 4]`.
     *
     * @type {UniformNode<float>}
     * @default 1
     */
    this.aoIntensity = uniform(1, "float");

    /**
     * Intensity of the indirect diffuse light. Should be in the range `[0, 100]`.
     *
     * @type {UniformNode<float>}
     * @default 10
     */
    this.giIntensity = uniform(10, "float");

    /**
     * Effective sampling radius in world space. AO and GI can only have influence within that radius.
     * Should be in the range `[1, 25]`.
     *
     * @type {UniformNode<float>}
     * @default 12
     */
    this.radius = uniform(12, "float");

    /**
     * Makes the sample distance in screen space instead of world-space (helps having more detail up close).
     *
     * @type {UniformNode<bool>}
     * @default true
     */
    this.useScreenSpaceSampling = uniform(true, "bool");

    /**
     * Controls samples distribution. It's an exponent applied at each step get increasing step size over the distance.
     * Should be in the range `[1, 3]`.
     *
     * @type {UniformNode<float>}
     * @default 2
     */
    this.expFactor = uniform(2, "float");

    /**
     * Constant thickness value of objects on the screen in world units. Allows light to pass behind surfaces past that thickness value.
     * Should be in the range `[0.01, 10]`.
     *
     * @type {UniformNode<float>}
     * @default 1
     */
    this.thickness = uniform(1, "float");

    /**
     * Whether to increase thickness linearly over distance or not (avoid losing detail over the distance).
     *
     * @type {UniformNode<bool>}
     * @default false
     */
    this.useLinearThickness = uniform(false, "bool");

    /**
     * How much light backface surfaces emit.
     * Should be in the range `[0, 1]`.
     *
     * @type {UniformNode<float>}
     * @default 0
     */
    this.backfaceLighting = uniform(0, "float");

    /**
     * Whether to use temporal filtering or not. Setting this property to
     * `true` requires the usage of `TRAANode`. This will help to reduce noise
     * although it introduces typical TAA artifacts like ghosting and temporal
     * instabilities.
     *
     * If setting this property to `false`, a manual denoise via `DenoiseNode`
     * is required.
     *
     * @type {boolean}
     * @default true
     */
    this.useTemporalFiltering = true;

    // private uniforms

    /**
     * The resolution of the effect.
     *
     * @private
     * @type {UniformNode<vec2>}
     */
    this._resolution = uniform(new Vector2());

    this._fullResolution = uniform(new Vector2());

    this.horizonBias = uniform(1, "float");

    // Joined: nearer the one before than `connect` times a screen-facing surface's spacing, or in line with the two before
    // it within `planeTolerance` of 1 / z. Off (0) by default, which is three's node.
    this.connect = uniform(0, "float");
    this.runThickness = uniform(0, "float");
    this.planeTolerance = uniform(0, "float");
    // The held gun is drawn at its true depth so walls cut it, and from there it shaded the wall where its cut part would be.
    this.heldNode = null;

    /**
     * Used to compute the effective step radius when viewSpaceSampling is `false`.
     *
     * @private
     * @type {UniformNode<vec2>}
     */
    this._halfProjScale = uniform(1);

    /**
     * Temporal direction that influences the rotation angle for each slice.
     *
     * @private
     * @type {UniformNode<float>}
     */
    this._temporalDirection = uniform(0);

    /**
     * Temporal offset added to the initial ray step.
     *
     * @private
     * @type {UniformNode<float>}
     */
    this._temporalOffset = uniform(0);

    /**
     * Resolution scale uniform.
     *
     * @private
     * @type {UniformNode<float>}
     */
    this._resolutionScale = uniform(0);

    /**
     * Represents the projection matrix of the scene's camera.
     *
     * @private
     * @type {UniformNode<mat4>}
     */
    this._cameraProjectionMatrix = uniform(camera.projectionMatrix);

    /**
     * Represents the inverse projection matrix of the scene's camera.
     *
     * @private
     * @type {UniformNode<mat4>}
     */
    this._cameraProjectionMatrixInverse = uniform(camera.projectionMatrixInverse);

    /**
     * Represents the near value of the scene's camera.
     *
     * @private
     * @type {ReferenceNode<float>}
     */
    this._cameraNear = reference("near", "float", camera);

    /**
     * Represents the far value of the scene's camera.
     *
     * @private
     * @type {ReferenceNode<float>}
     */
    this._cameraFar = reference("far", "float", camera);

    /**
     * A reference to the scene's camera.
     *
     * @private
     * @type {PerspectiveCamera}
     */
    this._camera = camera;

    /**
     * The render target the effect is rendered into. The first texture holds the GI,
     * the second one the AO.
     *
     * @private
     * @type {RenderTarget}
     */
    this._ssgiRenderTarget = new RenderTarget(1, 1, { depthBuffer: false, count: 2 });

    const aoTexture = this._ssgiRenderTarget.textures[0];
    aoTexture.name = "SSGI.AO";
    aoTexture.type = UnsignedByteType;
    aoTexture.format = RedFormat;

    const giTexture = this._ssgiRenderTarget.textures[1];
    giTexture.name = "SSGI.GI";
    giTexture.type = UnsignedInt101111Type;
    giTexture.format = RGBFormat;

    /**
     * The material that is used to render the effect.
     *
     * @private
     * @type {NodeMaterial}
     */
    this._material = new NodeMaterial();
    this._material.name = "SSGI";

    /**
     * The AO result of the effect is represented as a separate texture node.
     *
     * @private
     * @type {PassTextureNode}
     */
    this._aoNode = passTexture(this, this._ssgiRenderTarget.textures[0]);

    /**
     * The GI result of the effect is represented as a separate texture node.
     *
     * @private
     * @type {PassTextureNode}
     */
    this._giNode = passTexture(this, this._ssgiRenderTarget.textures[1]);
  }

  /**
   * Returns the AO result of the effect as a texture node.
   *
   * @return {PassTextureNode} A texture node that represents the AO result of the effect.
   */
  getAONode() {
    return this._aoNode;
  }

  /**
   * Returns the GI result of the effect as a texture node.
   *
   * @return {PassTextureNode} A texture node that represents the GI result of the effect.
   */
  getGINode() {
    return this._giNode;
  }

  /**
   * Sets the size of the effect.
   *
   * @param {number} width - The width of the effect.
   * @param {number} height - The height of the effect.
   */
  setSize(width, height) {
    this._fullResolution.value.set(width, height);

    width = reducedSize(width, this.resolutionScale);
    height = reducedSize(height, this.resolutionScale);

    this._resolutionScale.value = this.resolutionScale;
    this._resolution.value.set(width, height);
    this._ssgiRenderTarget.setSize(width, height);

    this._halfProjScale.value = (height / (Math.tan(this._camera.fov * MathUtils.DEG2RAD * 0.5) * 2)) * 0.5;
  }

  /**
   * This method is used to render the effect once per frame.
   *
   * @param {NodeFrame} frame - The current node frame.
   */
  updateBefore(frame) {
    const { renderer } = frame;

    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState);

    //

    const size = renderer.getDrawingBufferSize(_size);
    this.setSize(size.width, size.height);

    // update temporal uniforms

    if (this.useTemporalFiltering === true) {
      const frameId = frame.frameId;

      this._temporalDirection.value = _temporalRotations[frameId % 6] / 360;
      this._temporalOffset.value = _spatialOffsets[frameId % 4];
    } else {
      this._temporalDirection.value = 1;
      this._temporalOffset.value = 1;
    }

    //

    _quadMesh.material = this._material;
    _quadMesh.name = "SSGI";

    // clear (white for the AO attachement)

    renderer.setClearColor(0xffffff, 1);

    // gi

    renderer.setRenderTarget(this._ssgiRenderTarget);
    _quadMesh.render(renderer);

    // restore

    RendererUtils.restoreRendererState(renderer, _rendererState);
  }

  /**
   * This method is used to setup the effect's TSL code.
   *
   * @param {NodeBuilder} builder - The current node builder.
   * @return {PassTextureNode}
   */
  setup(builder) {
    const renderer = builder.renderer;

    if (renderer.backend.isWebGPUBackend === true && renderer.hasFeature("rg11b10ufloat-renderable") === false) {
      console.error(
        'THREE.SSGINode: The device does not support the "rg11b10ufloat-renderable" feature which is required for SSGI.',
      );
    }

    const uvNode = uv();
    const MAX_RAY = uint(32);
    const globalOccludedBitfield = uint(0);

    const sampleDepth = (uv) => projectionDepth(this.depthNode.sample(uv).r, this._cameraNear, this._cameraFar);

    const sampleNormal = (uv) =>
      this.normalNode !== null
        ? this.normalNode.sample(uv).rgb.normalize()
        : getNormalFromDepth(uv, this.depthNode.value, this._cameraProjectionMatrixInverse);
    const sampleBeauty = (uv) => this.beautyNode.sample(uv);

    // From Activision GTAO paper: https://www.activision.com/cdn/research/s2016_pbs_activision_occlusion.pptx

    const spatialOffsets = Fn(
      ([position]) => {
        return float(0.25).mul(sub(position.y, position.x).bitAnd(3));
      },
      { position: "vec2", return: "float" },
    );

    const GTAOFastAcos = Fn(
      ([value]) => {
        const outVal = abs(value).mul(float(-0.156583)).add(HALF_PI);
        outVal.mulAssign(sqrt(abs(value).oneMinus()));

        const x = value.x.greaterThanEqual(0).select(outVal.x, PI.sub(outVal.x));
        const y = value.y.greaterThanEqual(0).select(outVal.y, PI.sub(outVal.y));

        return vec2(x, y);
      },
      { value: "vec2", return: "vec2" },
    );

    const horizonSampling = Fn(
      ([
        directionIsRight,
        stepRadius,
        radiusVS,
        viewPosition,
        slideDirTexelSize,
        initialRayStep,
        uvNode,
        viewDir,
        viewNormal,
        n,
      ]) => {
        const STEP_COUNT = this.stepCount.toConst();
        const EXP_FACTOR = this.expFactor.toConst();
        const THICKNESS = this.thickness.toConst();
        const BACKFACE_LIGHTING = this.backfaceLighting.toConst();

        const uvDirection = directionIsRight.select(vec2(1, -1), vec2(-1, 1)); // Port note: Because of different uv conventions, uv-y has a different sign
        const samplingDirection = directionIsRight.select(1, -1);

        const color = vec3(0);
        const onView = this.heldNode ? this.heldNode.sample(uvNode).z.greaterThan(0.5).toConst() : null,
          ownZ = sampleDepth(uvNode).toConst();
        const prevPos = vec3(0).toVar(),
          prevUV = vec2(0).toVar(),
          prevFront = float(0).toVar(),
          hasPrev = float(0).toVar(),
          run = float(0).toVar();
        const prevInvZ = float(0).toVar(),
          prev2InvZ = float(0).toVar(),
          prevAlong = float(0).toVar(),
          prev2Along = float(0).toVar();

        Loop({ start: uint(0), end: STEP_COUNT, type: "uint", condition: "<" }, ({ i }) => {
          const offset = pow(abs(mul(stepRadius, float(i).add(initialRayStep)).div(radiusVS)), EXP_FACTOR)
            .mul(radiusVS)
            .toConst();
          const uvOffset = slideDirTexelSize.mul(max(offset, float(i).add(1))).toConst();
          // Snapped to a depth texel's centre: depth is read from the nearest texel, and a position rebuilt at another point
          // of it sits off the surface, which near the pixel is a horizon of many degrees on flat ground.
          const sampleUV = floor(uvNode.add(uvOffset.mul(uvDirection)).mul(this._fullResolution))
            .add(0.5)
            .div(this._fullResolution)
            .toConst();

          If(
            sampleUV.x
              .lessThanEqual(0)
              .or(sampleUV.y.lessThanEqual(0))
              .or(sampleUV.x.greaterThanEqual(1))
              .or(sampleUV.y.greaterThanEqual(1)),
            () => {
              Break();
            },
          );

          const sampleZ = sampleDepth(sampleUV).toConst();
          // Sky samples all sit on the far plane, in line and close to each other: joined, they would fill angles as a
          // surface. They neither occlude nor join, and the next sample starts a new run.
          // The held view is drawn over the world: it gives the world nothing, and takes nothing from a surface truly nearer.
          const skipped = onView
            ? isBackgroundDepth(sampleZ).or(
                this.heldNode
                  .sample(sampleUV)
                  .z.greaterThan(0.5)
                  .select(onView.not(), onView.and(sampleZ.lessThan(ownZ))),
              )
            : isBackgroundDepth(sampleZ);
          If(skipped, () => {
            hasPrev.assign(0);
            run.assign(0);
            Continue();
          });

          const sampleViewPosition = getViewPosition(sampleUV, sampleZ, this._cameraProjectionMatrixInverse).toConst();
          If(sampleUV.sub(uvNode).abs().mul(this._fullResolution).lessThan(vec2(0.5)).all(), () => {
            Continue();
          });

          const spacing = sampleUV
            .sub(prevUV)
            .mul(this._resolution)
            .length()
            .mul(sampleViewPosition.z.negate())
            .div(this._halfProjScale.mul(2));
          // On one plane 1 / z runs linearly across the screen, so a sample in line with the two before it is on their surface at any slant.
          const along = sampleUV.sub(uvNode).mul(this._fullResolution).length().toConst();
          const invZ = float(1).div(sampleViewPosition.z.negate()).toConst();
          const predicted = prevInvZ.add(
            prevInvZ
              .sub(prev2InvZ)
              .mul(along.sub(prevAlong))
              .div(max(prevAlong.sub(prev2Along), 1e-3)),
          );
          const inLine = hasPrev.greaterThan(1).and(predicted.sub(invZ).abs().lessThan(invZ.mul(this.planeTolerance)));
          const joined = hasPrev
            .greaterThan(0)
            .and(sampleViewPosition.sub(prevPos).length().lessThan(spacing.mul(this.connect)).or(inLine))
            .toConst();
          prev2InvZ.assign(prevInvZ);
          prev2Along.assign(prevAlong);
          prevInvZ.assign(invZ);
          prevAlong.assign(along);
          run.assign(joined.select(run.add(sampleViewPosition.sub(prevPos).length()), 0));
          const pixelToSample = sampleViewPosition.sub(viewPosition).normalize().toConst();
          const linearThicknessMultiplier = this.useLinearThickness.select(
            sampleViewPosition.z.negate().div(this._cameraFar).clamp().mul(100),
            float(1),
          );
          const pixelToSampleBackface = normalize(
            sampleViewPosition
              .sub(linearThicknessMultiplier.mul(viewDir).mul(max(THICKNESS, run.mul(this.runThickness))))
              .sub(viewPosition),
          );

          let frontBackHorizon = vec2(dot(pixelToSample, viewDir), dot(pixelToSampleBackface, viewDir));
          frontBackHorizon = GTAOFastAcos(clamp(frontBackHorizon, -1, 1));
          frontBackHorizon = clamp(div(mul(samplingDirection, frontBackHorizon.negate()).sub(n.sub(HALF_PI)), PI)); // Port note: subtract half pi instead of adding it
          frontBackHorizon = directionIsRight.select(frontBackHorizon.yx, frontBackHorizon.xy); // Front/Back get inverted depending on angle

          // inline ComputeOccludedBitfield() for easier debugging

          const front = directionIsRight.select(frontBackHorizon.y, frontBackHorizon.x).toConst();
          const minHorizon = joined.select(min(frontBackHorizon.x, prevFront), frontBackHorizon.x).toConst();
          const maxHorizon = joined.select(max(frontBackHorizon.y, prevFront), frontBackHorizon.y).toConst();
          prevPos.assign(sampleViewPosition);
          prevUV.assign(sampleUV);
          prevFront.assign(front);
          hasPrev.addAssign(1);

          const startHorizonInt = uint(minHorizon.mul(float(MAX_RAY))).toConst();
          const angleHorizonInt = uint(
            ceil(maxHorizon.sub(minHorizon).mul(float(MAX_RAY)).sub(this.horizonBias)).max(0),
          ).toConst();
          const angleHorizonBitfield = angleHorizonInt
            .greaterThan(uint(0))
            .select(
              uint(shiftRight(uint(0xffffffff), uint(32).sub(MAX_RAY).add(MAX_RAY.sub(angleHorizonInt)))),
              uint(0),
            )
            .toConst();
          let currentOccludedBitfield = angleHorizonBitfield.shiftLeft(startHorizonInt);
          currentOccludedBitfield = currentOccludedBitfield.bitAnd(globalOccludedBitfield.bitNot());

          globalOccludedBitfield.assign(globalOccludedBitfield.bitOr(currentOccludedBitfield));
          const numOccludedZones = countOneBits(currentOccludedBitfield);

          //

          If(numOccludedZones.greaterThan(0), () => {
            // If a ray hit the sample, that sample is visible from shading point

            const lightColor = sampleBeauty(sampleUV);

            If(luminance(lightColor).greaterThan(0.001), () => {
              // Continue if there is light at that location (intensity > 0)

              const lightDirectionVS = normalize(pixelToSample);
              const normalDotLightDirection = clamp(dot(viewNormal, lightDirectionVS));

              If(normalDotLightDirection.greaterThan(0.001), () => {
                // Continue if light is facing surface normal

                const lightNormalVS = sampleNormal(sampleUV);

                // Intensity of outgoing light in the direction of the shading point

                let lightNormalDotLightDirection = dot(lightNormalVS, lightDirectionVS.negate());

                const d = sign(lightNormalDotLightDirection)
                  .lessThan(0)
                  .select(abs(lightNormalDotLightDirection).mul(BACKFACE_LIGHTING), abs(lightNormalDotLightDirection));
                lightNormalDotLightDirection = BACKFACE_LIGHTING.greaterThan(0)
                  .and(dot(lightNormalVS, viewDir).greaterThan(0))
                  .select(d, clamp(lightNormalDotLightDirection));

                color.rgb.addAssign(
                  float(numOccludedZones)
                    .div(float(MAX_RAY))
                    .mul(lightColor)
                    .mul(normalDotLightDirection)
                    .mul(lightNormalDotLightDirection),
                );
              });
            });
          });
        });

        return color;
      },
    );

    const aoField = property("float");
    const giField = property("vec3");

    const outputNode = outputStruct(aoField, giField);

    const gi = Fn(() => {
      // The full-size texel this pixel stands for, read at its centre: `upsample` compares against the same texel.
      const full = this._fullResolution,
        centre = fullTexel(floor(uvNode.mul(this._resolution)), full, this._resolutionScale)
          .add(0.5)
          .div(full);
      const texelUV = this._resolutionScale.lessThan(1).select(centre, uvNode).toConst();
      const depth = sampleDepth(texelUV).toConst();

      isBackgroundDepth(depth).discard();

      const viewPosition = getViewPosition(texelUV, depth, this._cameraProjectionMatrixInverse).toVar();
      const viewNormal = sampleNormal(texelUV).toVar();
      const viewDir = normalize(viewPosition.xyz.negate()).toVar();

      //

      const noiseOffset = spatialOffsets(screenCoordinate);
      const noiseDirection = interleavedGradientNoise(screenCoordinate);
      const noiseJitterIdx = this._temporalDirection.mul(0.02); // Port: Add noiseJitterIdx here for slightly better noise convergence with TRAA (see #31890 for more details)
      const initialRayStep = fract(noiseOffset.add(this._temporalOffset)).add(
        rand(uvNode.add(noiseJitterIdx).mul(2).sub(1)),
      );

      const ao = float(0);
      const color = vec3(0);

      const ROTATION_COUNT = this.sliceCount.toConst();
      const STEP_COUNT = this.stepCount.toConst();
      const AO_INTENSITY = this.aoIntensity.toConst();
      const GI_INTENSITY = this.giIntensity.toConst();
      const RADIUS = this.radius.toConst();

      const stepRadius = float(0).toVar();

      If(this.useScreenSpaceSampling, () => {
        stepRadius.assign(RADIUS.mul(this._resolution.x.div(2)).div(float(16))); // SSRT3 has a bug where stepRadius is divided by STEP_COUNT twice; fix here
      }).Else(() => {
        stepRadius.assign(max(RADIUS.mul(this._halfProjScale).div(viewPosition.z.negate()), float(STEP_COUNT))); // Port note: viewZ is negative so a negate is required
      });

      stepRadius.divAssign(float(STEP_COUNT).add(1));
      const radiusVS = max(1, float(STEP_COUNT.sub(1)))
        .mul(stepRadius)
        .toConst();

      //

      Loop({ start: uint(0), end: ROTATION_COUNT, type: "uint", condition: "<" }, ({ i }) => {
        const rotationAngle = mul(
          float(i).add(noiseDirection).add(this._temporalDirection),
          PI.div(float(ROTATION_COUNT)),
        ).toConst();
        const sliceDir = vec3(vec2(cos(rotationAngle), sin(rotationAngle)), 0).toConst();
        const slideDirTexelSize = sliceDir.xy.mul(float(1).div(this._resolution)).toConst();

        const planeNormal = normalize(cross(sliceDir, viewDir)).toConst();
        const tangent = cross(viewDir, planeNormal).toConst();
        const projectedNormal = viewNormal.sub(planeNormal.mul(dot(viewNormal, planeNormal))).toConst();
        const projectedNormalNormalized = normalize(projectedNormal).toConst();

        const cos_n = clamp(dot(projectedNormalNormalized, viewDir), -1, 1).toConst();
        const n = sign(dot(projectedNormal, tangent)).negate().mul(acos(cos_n)).toConst();

        globalOccludedBitfield.assign(0);

        color.addAssign(
          horizonSampling(
            bool(true),
            stepRadius,
            radiusVS,
            viewPosition,
            slideDirTexelSize,
            initialRayStep,
            texelUV,
            viewDir,
            viewNormal,
            n,
          ),
        );
        color.addAssign(
          horizonSampling(
            bool(false),
            stepRadius,
            radiusVS,
            viewPosition,
            slideDirTexelSize,
            initialRayStep,
            texelUV,
            viewDir,
            viewNormal,
            n,
          ),
        );

        ao.addAssign(float(countOneBits(globalOccludedBitfield)).div(float(MAX_RAY)));
      });

      ao.divAssign(float(ROTATION_COUNT));
      ao.assign(pow(ao.clamp().oneMinus(), AO_INTENSITY).clamp());

      color.divAssign(float(ROTATION_COUNT));
      color.mulAssign(GI_INTENSITY);

      // scale color based on luminance

      const maxLuminance = float(7).toConst(); // 7 represent a HDR luminance value
      const currentLuminance = luminance(color);

      const scale = currentLuminance.greaterThan(maxLuminance).select(maxLuminance.div(currentLuminance), float(1));
      color.mulAssign(scale);

      aoField.assign(ao);
      giField.assign(color);

      return vec4(0);
    });

    this._material.contextNode = context(builder.getSharedContext());
    this._material.colorNode = gi();
    this._material.outputNode = outputNode;
    this._material.needsUpdate = true;

    //

    return this._aoNode;
  }

  /**
   * `node` (this pass's AO or GI) at full size: the four nearest reduced-size texels (16 without temporal filtering), tent
   * weights scaled down by how far each one's depth is from this pixel's, so nothing bleeds across a depth edge (joinTaps);
   * sky, and a pixel no tap is near in depth, take no shading and no bounce. At full size, the node as it is.
   *
   * @param {PassTextureNode} node - getAONode() or getGINode().
   * @return {Node}
   */
  upsample(node) {
    return this.resolutionScale === 1 ? node : new SSGIUpsampleNode(this, node);
  }

  /**
   * The upsample's shader, built by {@link SSGIUpsampleNode}.
   *
   * @private
   * @param {PassTextureNode} node - getAONode() or getGINode().
   * @param {number} reach - The tent's half width in reduced texels: 1 is bilinear.
   * @return {Node}
   */
  _upsample(node, reach) {
    const near = this._cameraNear,
      far = this._cameraFar;
    const viewZ = (depth) => perspectiveDepthToViewZ(projectionDepth(depth, near, far), near, far).negate();
    const neutral = vec4(node === this._aoNode ? 1 : 0);

    return Fn(() => {
      const full = this._fullResolution,
        low = this._resolution;
      const depth = this.depthNode.sample(screenCoordinate.div(full)).r.toConst();
      const scale = this._resolutionScale;
      const at = reducedAt(floor(screenCoordinate), scale).toConst();
      const base = floor(at).toConst(),
        f = at.sub(base).toConst();

      const offsets = reach === 1 ? [0, 1] : [-1, 0, 1, 2];
      const tent = (o, d) => float(o).sub(d).abs().div(reach).oneMinus().max(0);
      const taps = [],
        onView = (at) => this.heldNode.sample(at).z.greaterThan(0.5),
        here = this.heldNode ? onView(screenCoordinate.div(full)).toConst() : null;

      for (const y of offsets)
        for (const x of offsets) {
          const t = base.add(vec2(x, y)).clamp(vec2(0), low.sub(1)).toConst();
          const from = fullTexel(t, full, scale).add(0.5).div(full).toConst(),
            share = tent(x, f.x).mul(tent(y, f.y));
          taps.push({
            tent: here ? onView(from).equal(here).select(share, 0) : share,
            z: viewZ(this.depthNode.sample(from).r),
            value: node.sample(t.add(0.5).div(low)),
          });
        }

      return joinTaps(viewZ(depth).toConst(), isBackgroundDepth(depth), taps, neutral);
    })();
  }

  /**
   * Frees internal resources. This method should be called
   * when the effect is no longer required.
   */
  dispose() {
    super.dispose();

    this._ssgiRenderTarget.dispose();

    this._material.dispose();
  }
}

// The pass is a property, not only a closure's capture, so a walk of a replaced graph reaches it and disposes it.
class SSGIUpsampleNode extends Node {
  constructor(passNode, textureNode) {
    super("vec4");

    this.passNode = passNode;
    this.textureNode = textureNode;
  }

  // With no history to average the pass's noise, a tent two texels wide (4x4 taps): at half size the noise alone is a
  // fixed blotchy pattern.
  get reach() {
    return this.passNode.useTemporalFiltering ? 1 : 2;
  }

  setup() {
    return this.passNode._upsample(this.textureNode, this.reach);
  }
}

export default SSGINode;

/**
 * TSL function for creating a SSGI effect.
 *
 * @tsl
 * @function
 * @param {TextureNode} beautyNode - The texture node that represents the input of the effect.
 * @param {TextureNode} depthNode - A texture node that represents the scene's depth.
 * @param {TextureNode} normalNode - A texture node that represents the scene's normals.
 * @param {Camera} camera - The camera the scene is rendered with.
 * @returns {SSGINode}
 */
export const ssgi = (beautyNode, depthNode, normalNode, camera) =>
  new SSGINode(convertToTexture(beautyNode), depthNode, normalNode, camera);
