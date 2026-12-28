import * as THREE from "three/webgpu";
import {
  pass,
  mrt,
  output,
  normalView,
  diffuseColor,
  metalness,
  roughness,
  vec2,
  vec3,
  vec4,
  float,
  uniform,
  sample,
  packNormalToRGB,
  unpackRGBToNormal,
  renderOutput,
  screenUV,
  screenCoordinate,
  screenSize,
  step,
  interleavedGradientNoise,
  smoothstep,
  mix,
  convertToTexture,
  min,
  uv,
  reference,
  projectionDepth,
  perspectiveDepthToViewZ,
  getViewPosition,
  exp,
  exp2,
  texture,
  positionWorld,
  cameraPosition,
  Fn,
  If,
  modelViewProjection,
  select,
  dFdx,
  dFdy,
} from "three/tsl";
import { ssgi } from "./SSGINode.js";
import { ao } from "three/addons/tsl/display/GTAONode.js";
import { denoise } from "three/addons/tsl/display/DenoiseNode.js";
import { ssr } from "three/addons/tsl/display/SSRNode.js";
import { traa } from "./TRAANode.js";
import { motion } from "./velocity.ts";
import { fxaa } from "three/addons/tsl/display/FXAANode.js";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { motionBlur } from "three/addons/tsl/display/MotionBlur.js";
import { sharpen } from "three/addons/tsl/display/SharpenNode.js";
import { chromaticAberration } from "three/addons/tsl/display/ChromaticAberrationNode.js";
import { SunLight } from "three/addons/lights/SunLight.js";
import { type SettingsStore, type VideoSettings } from "../core/settings.ts";
import { frameClock, pnoise, skyClock, WIND, type N } from "./noise.ts";
import { CLOUD_DETAIL, cloudShift, layerHit } from "./cloudlayer.ts";
import { fetchBuilt, loadBuiltTexture } from "./ground.ts";
import { FarSunLightNode, loadFarSun } from "./farSun.ts";
import GRADE from "./sky-grade.json";
import { SEA } from "../sim/island.ts";
import { buildPipelines } from "./asyncPipelines.ts";

const SHADOW_SIZE = [0, 1024, 2048, 4096] as const;
// Daylight levels, lit ground about 1.8 times its shade: the sun (its colour a high summer sun's, not an evening one), the sky as seen, and the sky's light on the scene.
const SUN = 6.5,
  SUN_COLOUR = 0xffeedd,
  SKY = 1.45,
  SKY_LIGHT = 1.35;
// The sky light's share by ambient shading: without the high preset's occlusion shade would read lighter, and a player in
// it easier to see, on low and medium.
const SKY_OPEN = { off: 0.8, ao: 0.88, ssgi: 1 } as const;
// The world's S-curve on the shown picture, about PIVOT: shade deeper and light brighter; it fades out between
// GRADE_FADE's distances, so the sky and the farthest hills keep their look.
const PIVOT = 0.42,
  CURVE = 0.6,
  GRADE_FADE = [400, 2000] as const;
/** The sun's heading (three's spherical theta, degrees); its height is the photographed sky's. */
const SUN_HEADING = 215;
/** The sky's files, built from the photograph. */
const SKY_FILES = ["/textures/sky/sky.json", "/textures/sky/sky.jpg", "/textures/sky/clouds.webp"] as const;
/** The disc's light at most: the scene pass is half-float (65504 at most), and bloom's blur sums neighbours. */
const DISC_MAX = 2 ** 14;
/** The most light one pixel gives the glow; the disc itself keeps DISC_MAX. HELD_GLOW: the share of the glow laid over the
 * gun and arms in hand, past GLOW_RIM (a share of the screen's height) in from their edge. */
const GLOW_MOST = 1024,
  HELD_GLOW = 0.1,
  GLOW_RIM = 0.003;
/** sky.json: the grade it was built by, its range, the sun, the colour round the horizon and the light bake's gains. */
type SkyMeta = {
  grade: typeof GRADE;
  log0: number;
  range: number;
  sun: [number, number, number];
  disc: number;
  horizon: [number, number, number][];
  light: [number, number, number];
  clouds: { cover: number; lit: [number, number, number]; base: [number, number, number] };
};

/** The photograph's turn, in whole turns, that brings its sun round to the heading of the game's sun `to`. */
const skyTurn = (photoSun: SkyMeta["sun"], to: THREE.Vector3): number =>
  (Math.atan2(photoSun[2], photoSun[0]) - Math.atan2(to.z, to.x)) / (2 * Math.PI);
/** The sky's two values that follow the game's sun each render: its direction (the disc) and the photograph's turn. */
const skyFollows = (photoSun: SkyMeta["sun"], sun: THREE.Object3D) => ({
  sunDir: uniform(new THREE.Vector3()).onRenderUpdate((_, self) => self.value.copy(sun.position).normalize()),
  turn: uniform(0).onRenderUpdate(() => skyTurn(photoSun, sun.position)),
});
/** A layer drawn into the sun's shadow and nowhere else: casters that stand in for what the view draws. */
export const SHADOW_ONLY = 1;
/** The first of one layer per sun cascade (cascade i sees CASCADE_ONLY + i): casters culled to the part of the view each shades. */
export const CASCADE_ONLY = 2;
/** Muzzle flashes: drawn by their own pass over the anti-aliased image, so the frame blend never holds or averages one. */
export const FLASH = 31;
/** Seconds a muzzle flash shows: three frames at 60 a second, fifteen at 300. */
export const FLASH_S = 0.05;
/** A flash is written divided by this into an 8-bit target (sRGB, so its faint edges keep their steps) and read back times it. */
export const FLASH_RANGE = 16;
/** The scene's depth where the strike particles are laid, read by them to fade into what lies behind and to hide behind it. */
export const strikeDepth = texture(new THREE.DepthTexture(1, 1));
/** Copies of sight parts (coverStrikes), drawn last in the strike pass. */
const strikeCovers = new THREE.Group();
// The held gun is drawn over the world: its depth, which orders its own parts, is squeezed into the front SQUEEZE of the
// buffer, nearer than anything else the eye can meet (2 cm). Done on the vertices, so no shader writes a depth.
const SQUEEZE = 1 / 16,
  NEAR = 0.02;
const over = new WeakSet<THREE.Object3D>();
const squeeze = uniform(1).onObjectUpdate(({ object }) => (object && over.has(object) ? SQUEEZE : 1));
const squeezed: N = function (this: THREE.NodeMaterial, builder: THREE.NodeBuilder): N {
  const clip: N = (THREE.NodeMaterial.prototype as N).setupModelViewProjection.call(this, builder);
  return vec4(clip.xy, clip.z.mul(squeeze), clip.w);
};
/** How much `mount` shrinks depth seen from `camera`: its depth row's length, which the view's squeeze across leaves alone. */
export function depthScale(camera: THREE.Camera, mount: THREE.Object3D): number {
  const c = camera.matrixWorldInverse.elements,
    m = mount.matrixWorld.elements;
  const row = (j: number) => c[2] * m[4 * j] + c[6] * m[4 * j + 1] + c[10] * m[4 * j + 2];
  return Math.hypot(row(0), row(1), row(2)) || 1;
}
/** The drawn view's `depthScale`, set each frame: the shading passes read the gun at its true distance (`trueDepth`). */
export const heldScale = uniform(1);
/** A frame depth with the held gun's put back at its true distance, by the `depthScale` it was drawn at. */
export const trueDepth = (raw: N, scale: N = heldScale): N => {
  const reach = FAR / (FAR - NEAR);
  return select(raw.lessThan(SQUEEZE), raw.div(SQUEEZE).sub(reach).mul(scale).add(reach), raw);
};
/** `depth` read through `trueDepth`. `apart`: to a pixel of the gun the world reads as sky, and the gun to one of the
 *  world, so neither shades the other. */
function trueDepths(depth: N, apart = false): N {
  const read = depth.clone();
  read.referenceNode = depth;
  read.sample = (at: N) => {
    const raw: N = depth.sample(at).r,
      d = trueDepth(raw);
    return vec4(apart ? select(raw.lessThan(SQUEEZE).equal(depth.sample(uv()).r.lessThan(SQUEEZE)), d, 1) : d, 0, 0, 1);
  };
  return read;
}
const heldLooks = new WeakMap<THREE.Material, THREE.Material>();
const OWN_KEYS = new Set(["id", "uuid", "version", "_listeners"]);
/** `look` for what may be held, so third person's shaders keep theirs. Every other value reads through to `look`, which play
 *  keeps changing (a mark's opacity, a map). */
function heldLook(look: THREE.Material): THREE.Material {
  if ((look as THREE.NodeMaterial).setupModelViewProjection === squeezed) return look;
  let twin = heldLooks.get(look);
  if (twin) return twin;
  twin = look.clone();
  const from = look as unknown as Record<string, unknown>;
  for (const key of Object.keys(look))
    if (!OWN_KEYS.has(key))
      Object.defineProperty(twin, key, {
        get: () => from[key],
        set: (v) => {
          from[key] = v;
        },
        enumerable: true,
      });
  let own = 0;
  Object.defineProperty(twin, "version", {
    get: () => look.version + own,
    set: (v: number) => {
      own = v - look.version;
    },
    enumerable: true,
  });
  (twin as THREE.NodeMaterial).setupModelViewProjection = squeezed;
  heldLooks.set(look, twin);
  return twin;
}
/** Draws every mesh under `under` over the world while `held`, in its place otherwise. Each frame: parts come and go, and
 *  play swaps their looks. */
export function drawOver(under: THREE.Object3D, held = true): void {
  under.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (held) over.add(mesh);
    else over.delete(mesh);
    const looks = mesh.material;
    if (Array.isArray(looks))
      looks.forEach((m, i) => {
        looks[i] = heldLook(m);
      });
    else mesh.material = heldLook(looks);
  });
}
// Drawn in the scene pass, a mark's quad would write its normal, surface colour and motion round it, and the shading and bounce
// light would darken the ground and sky behind it into a ring: its light is laid after them, and the mark itself not drawn.
/** The most a mark takes from the channels its colour lacks, where it is whole. */
const MARK_TINT = 0.25;
const markLights = Object.assign(new THREE.Scene(), { visible: false });
const covering: {
  find: () => THREE.Mesh | undefined;
  cover: THREE.Mesh;
  light: THREE.Mesh;
  map: ReturnType<typeof texture>;
  opacity: ReturnType<typeof uniform>;
  tint: THREE.Color;
}[] = [];
/** Draws the part `find` gives, a sight's mark, as light only over the finished picture, and takes the strikes away where
 *  it covers: the mark is nearer than any strike, but they are laid first. Asked each frame, for a part that can be swapped. */
export function coverStrikes(find: () => THREE.Mesh | undefined): THREE.Mesh {
  const map = texture(new THREE.Texture()),
    opacity = uniform(1),
    tint = new THREE.Color();
  const glow = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
    side: THREE.DoubleSide,
  });
  glow.colorNode = map.rgb.mul(uniform(tint)).div(FLASH_RANGE);
  glow.opacityNode = map.a.mul(opacity);
  glow.setupModelViewProjection = squeezed;
  const light = new THREE.Mesh(new THREE.BufferGeometry(), glow);
  over.add(light);
  Object.assign(light, { matrixAutoUpdate: false, matrixWorldAutoUpdate: false, frustumCulled: false, visible: false });
  light.layers.set(FLASH);
  markLights.add(light);
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    depthTest: false,
    depthWrite: false,
    fog: false,
    side: THREE.DoubleSide,
  });
  material.opacityNode = map.a.mul(opacity);
  const cover = new THREE.Mesh(new THREE.BufferGeometry(), material);
  Object.assign(cover, {
    matrixAutoUpdate: false,
    matrixWorldAutoUpdate: false,
    frustumCulled: false,
    visible: false,
    renderOrder: 2,
  });
  cover.layers.set(FLASH);
  strikeCovers.add(cover);
  covering.push({ find, cover, light, map, opacity, tint });
  return cover;
}
/** Stands in for the mark in the loading screen's draw: play may start with no dot drawn, and the glow's
 *  pipelines would then be built when it first is. Its plane is the sight's mark's. */
const standIn = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial());
/** Lays each mark's light on its part as drawn now and takes the part out of every camera's layers; gives each part
 *  and its layers, for render() to put back. `warm`: the loading screen's draw, which lays the stand-in. */
function placeMarks(warm: boolean): [THREE.Mesh, number][] {
  const hidden: [THREE.Mesh, number][] = [];
  for (const { find, light, map, opacity, tint } of covering) {
    const part = warm ? standIn : find();
    let shown = !!part;
    for (let o: THREE.Object3D | null | undefined = part; o && shown; o = o.parent) shown = o.visible;
    light.visible = shown;
    if (!shown) continue;
    const look = part!.material as THREE.MeshBasicMaterial;
    part!.updateWorldMatrix(true, false);
    light.matrixWorld.copy(part!.matrixWorld);
    light.geometry = part!.geometry;
    map.value = look.map ?? blank;
    opacity.value = look.opacity;
    tint.copy(look.color);
    hidden.push([part!, part!.layers.mask]);
    part!.layers.disableAll();
  }
  markLights.visible = hidden.length > 0;
  return hidden;
}
const blank = Object.assign(new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1), { needsUpdate: true });
/** Lays each cover on its part as drawn now. `warm`: as placeMarks'. */
export function placeCovers(warm = false): void {
  for (const { find, cover, map, opacity } of covering) {
    const part = warm ? standIn : find();
    let shown = !!part;
    for (let o: THREE.Object3D | null | undefined = part; o && shown; o = o.parent) shown = o.visible;
    cover.visible = shown;
    if (!shown) continue;
    const look = part!.material as THREE.MeshBasicMaterial;
    part!.updateWorldMatrix(true, false);
    cover.matrixWorld.copy(part!.matrixWorld);
    cover.geometry = part!.geometry;
    map.value = look.map ?? blank;
    opacity.value = look.opacity;
  }
}
/** Where the frame blend may take history: not on what is drawn there for the first time (velocity.ts's w of -1). */
export const kept = (vel: N): N => step(-0.5, vel.w);
/** The frame camera's reach, metres. */
export const FAR = 30000;
/** The film grain's frame number at `t` seconds. It wraps: an offset in the millions leaves float32 no fraction for the noise. */
export const grainFrame = (t: N): N => t.mul(60).floor().mod(256);

// The cloud layer's thickness, drawn by code on one shell (cloudlayer.ts), drifts downwind as one,
// and the sunlight takes its shadow from the same field at the same point. A thick
// cumulus hides the sun's disc whole; CLOUD_SHADOW: how much of the sunlight on the ground it takes, less, as the sun's light
// scattered round the cloud still shapes the land. CLOUD_LIGHT: metres toward the sun the layer is read again, to light its sunward side.
// CLOUD_SCATTER: the sunlight scattered many times inside a near heap, lighting its shaded base, over the photo's far bases,
// which the air between dims; in the base's own colour, the sky's blue that lights it from below.
const CLOUD_SPEED = 20,
  CLOUD_SHADOW = 0.75,
  CLOUD_LIGHT = [120, 360],
  CLOUD_SCATTER = 2.2;

let horizonOf: (d: N) => N = () => vec3(0);
/** The sky's colour at the horizon in world direction `d`, as seen: what the sky below the horizon and the haze show. Set when the sky is built. */
const skyHorizon = (d: N): N => horizonOf(d);

export class Engine {
  readonly scene = new THREE.Scene();
  /** Holds the muzzle flashes (range.ts finds it by name): the flash pass walks only this, and skips while it is hidden. */
  readonly flashes = Object.assign(new THREE.Scene(), { name: "flashes", visible: false });
  /** Holds the strike particles (range.ts finds it by name): see-through, drawn over the shaded picture, never into the scene's targets. */
  readonly strikes = Object.assign(new THREE.Scene(), { name: "strikes", visible: false });
  readonly camera = new THREE.PerspectiveCamera(74, 1, NEAR, FAR);
  readonly sun = new SunLight(SUN_COLOUR, SUN);
  readonly sky = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.NodeMaterial());
  private pipeline: THREE.RenderPipeline;
  private structure = "";
  // One for every graph: three keys the scene's draw state by this node's id, so a new one per rebuild keeps every old set.
  // A see-through surface leaves the motion of what lies behind it: blended by the motion's own alpha, 0. Written
  // over, a swimmer under the sea took the still surface's motion and the frame blend smeared it.
  private mrt = mrt({
    output,
    diffuseColor: vec4(diffuseColor.rgb, roughness),
    normal: vec4(packNormalToRGB(normalView), metalness),
    velocity: motion,
  }).setBlendMode("velocity", new THREE.BlendMode(THREE.MaterialBlending));
  /** The temporal anti-aliasing node while it is on. */
  private aaNode: N | null = null;
  /** How many times the post graph was built: game.ts warms a new one. */
  graphs = 0;
  /** The camera jumped to another place (a cut): the anti-aliasing's history, of the old place, is not blended in. */
  cut() {
    (this.aaNode as { restart?(): void } | null)?.restart?.();
  }
  private warming = false;
  // The view without the anti-aliasing's sub-pixel jitter, sees only FLASH: render() copies the camera into it.
  private flashCam = new THREE.PerspectiveCamera();
  private u = {
    bloom: uniform(1),
    grain: uniform(0.3),
    vignette: uniform(0.3),
    ca: uniform(0.2),
    sharpen: uniform(0.3),
    blur: uniform(0.5),
  };

  private constructor(
    readonly renderer: THREE.WebGPURenderer,
    private settings: SettingsStore,
  ) {
    this.pipeline = new THREE.RenderPipeline(renderer);
    this.pipeline.outputColorTransform = false;
    this.scene.add(this.flashes, this.strikes);
    this.strikes.add(strikeCovers);
    this.strikes.onBeforeRender = () => placeCovers(this.warming);
  }

  /** `device`: made by the caller (core/gpu startDevice). */
  static async create(canvas: HTMLCanvasElement, settings: SettingsStore, device: GPUDevice): Promise<Engine> {
    SunLight.registerNode(FarSunLightNode);
    const renderer = new THREE.WebGPURenderer({
      canvas,
      device,
      antialias: false,
      powerPreference: "high-performance",
    });
    await renderer.init();
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.shadowMap.enabled = true;
    const e = new Engine(renderer, settings);
    await e.setupSky();
    e.apply(settings.value.video);
    settings.subscribe((s) => e.apply(s.video));
    addEventListener("resize", () => e.resize());
    // A move to a screen of another density need not change the window's size, so no resize comes; the query is per density.
    const onDensity = (): void =>
      matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
        "change",
        () => {
          e.resize();
          onDensity();
        },
        { once: true },
      );
    onDensity();
    e.resize();
    return e;
  }

  get isWebGPU(): boolean {
    return (this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
  }

  private async setupSky(): Promise<void> {
    const { sky, sun, scene, renderer } = this;
    const [meta, map, clouds] = await Promise.all([
      fetchBuilt(SKY_FILES[0], "application/json").then((r) => r.json() as Promise<SkyMeta>),
      loadBuiltTexture(SKY_FILES[1]),
      loadBuiltTexture(SKY_FILES[2]),
    ]);
    if (JSON.stringify(meta.grade) !== JSON.stringify(GRADE))
      throw new Error(`${SKY_FILES[0]} was built by another grade than src/render/sky-grade.json`);
    sun.position.setFromSphericalCoords(1, Math.acos(meta.sun[1]), THREE.MathUtils.degToRad(SUN_HEADING));
    await loadFarSun(sun.position);
    sun.castShadow = true;
    sun.shadow.camera.far = 140;
    sun.shadow.normalBias = 0.04;
    for (let i = 0; i < sun.shadow.getViewportCount(); i++) {
      sun.shadow.getCamera(i).layers.enable(SHADOW_ONLY);
      sun.shadow.getCamera(i).layers.enable(CASCADE_ONLY + i);
    }
    // The anti-aliasing shifts the camera's projection by a sub-pixel offset each frame; cascades fitted from it change size and
    // snap step every frame, and shadow edges crawl in a still view. Fit them from the unshifted projection.
    const fit = sun.shadow.updateMatrices.bind(sun.shadow);
    sun.shadow.updateMatrices = (light, cam) => {
      const view = (cam as THREE.PerspectiveCamera | undefined)?.view;
      if (!view?.enabled) return fit(light, cam);
      view.enabled = false;
      (cam as THREE.PerspectiveCamera).updateProjectionMatrix();
      fit(light, cam);
      view.enabled = true;
      (cam as THREE.PerspectiveCamera).updateProjectionMatrix();
    };
    scene.add(sun);

    // The photograph with its clouds cut out, each channel stored as log2 of its light, turned so its sun stands at the game sun's
    // heading as that moves. Its glow stays at the photo's height: a sun moved up or down leaves the disc off the glow.
    map.wrapS = THREE.RepeatWrapping;
    map.generateMipmaps = false;
    map.minFilter = THREE.LinearFilter;
    const { sunDir, turn } = skyFollows(meta.sun, sun);
    const dir: N = positionWorld.sub(cameraPosition).normalize();
    const uvOf = (d: N): N =>
      vec2(
        d.z
          .atan(d.x)
          .mul(1 / (2 * Math.PI))
          .add(turn.add(0.5)),
        d.y
          .max(0)
          .asin()
          .mul(2 / Math.PI),
      );
    // The clouds' tile wraps on the plane, turned with the photo (its x and z are the photo's directions) and carried downwind.
    clouds.wrapS = clouds.wrapT = THREE.RepeatWrapping;
    clouds.anisotropy = 8;
    const spin: N = turn.mul(2 * Math.PI),
      cs: N = spin.cos(),
      sn: N = spin.sin();
    // Ground metres turned into the field's directions, less the drift on the sky's clock (the match's, online).
    const turned = (r: N): N => vec2(r.x.mul(cs).sub(r.y.mul(sn)), r.x.mul(sn).add(r.y.mul(cs)));
    // The sky light is baked with the clouds where they start, so a bake mid-match matches the first.
    let baking = false;
    const shift = uniform(new THREE.Vector2()).onRenderUpdate((_, self) =>
      self.value.set(...cloudShift((baking ? 0 : skyClock.now()) * CLOUD_SPEED, skyTurn(meta.sun, sun.position), WIND)),
    );
    const onField = (q: N): N => turned(q).sub(shift);
    const cloudAt = (q: N): N => texture(clouds, onField(q).div(GRADE.cloudTile).add(0.5)).r;
    const opaque = (thick: N): N => smoothstep(0, GRADE.cloudEdge, thick);
    // The eye's ray to the layer; over G.cloudLow the clouds are all the layer's, below it the photo's, still.
    const seenAt = layerHit([cameraPosition.x, cameraPosition.y, cameraPosition.z], [dir.x, dir.y, dir.z]);
    const q: N = vec2(seenAt.x, seenAt.z),
      far: N = seenAt.t.mul(dir.xz.length());
    const f: N = onField(q),
      at: N = f.div(GRADE.cloudTile).add(0.5);
    // The light's reads, metres off the base's, share its footprint: taken by its gradients they may sit in the branch below.
    const gx: N = dFdx(at),
      gy: N = dFdy(at);
    const offField = (metres: N): N => texture(clouds, at.add(turned(metres).div(GRADE.cloudTile))).grad(gx, gy).r;
    const disc = Math.cos(THREE.MathUtils.degToRad(GRADE.disc));
    const strip = new Uint16Array(meta.horizon.length * 4);
    meta.horizon.forEach((c, i) =>
      strip.set(
        [...c.map((v) => v * SKY), 1].map((v) => THREE.DataUtils.toHalfFloat(v)),
        i * 4,
      ),
    );
    const horizonMap = new THREE.DataTexture(strip, meta.horizon.length, 1, THREE.RGBAFormat, THREE.HalfFloatType);
    horizonMap.wrapS = THREE.RepeatWrapping;
    horizonMap.magFilter = horizonMap.minFilter = THREE.LinearFilter;
    horizonMap.needsUpdate = true;
    horizonOf = (d) =>
      texture(
        horizonMap,
        vec2(
          d.z
            .atan(d.x)
            .mul(1 / (2 * Math.PI))
            .add(turn.add(0.5)),
          0.5,
        ),
      ).level(float(0)).rgb;
    // The disc is left out of the light the sky casts (the sun light gives that), and the grade's tint is taken back out of it.
    const discShown = uniform(0),
      lit = uniform(new THREE.Vector3(...meta.light));
    // Under the horizon, and blending over its lowest degrees, the sky is the horizon colour the haze takes far land and sea to.
    const light = (log: N): N => exp2(log.mul(meta.range).add(meta.log0));
    // Gradient noise repeating with the field's tile, so the drift's wrap (cloudShift) changes nothing the sky reads.
    const detail = (k: 0 | 1): N =>
      pnoise(f.mul(CLOUD_DETAIL[k] / GRADE.cloudTile).add(k * 17), CLOUD_DETAIL[k])
        .mul(2)
        .sub(1);
    // Under one step of the stored field a cloud would cover under 4e-4 of the sky, so clear sky skips the cloud's shading.
    const luma = ([r, g, b]: readonly number[]): number => 0.2126 * r + 0.7152 * g + 0.0722 * b,
      sunHue = new THREE.Color(SUN_COLOUR).toArray();
    const sunLit: N = vec3(...sunHue).mul(luma(meta.clouds.lit) / luma(sunHue));
    const layer: N = Fn(() => {
      const base: N = texture(clouds, at).r.toVar(),
        clear: N = light(texture(map, uvOf(dir)).rgb).toVar();
      const shown = clear.toVar(),
        cover = float(0).toVar();
      If(
        base
          .greaterThan(1 / 255)
          .and(dir.y.greaterThan(0))
          .and(seenAt.t.greaterThan(0)),
        () => {
          // Finer heaps than the field holds, in the sky only (a shadow's edge is blurred wider by the sun's breadth), fading out
          // with distance before they would shimmer.
          const thick: N = base
            .add(
              detail(0)
                .mul(0.14)
                .add(detail(1).mul(smoothstep(6000, 2000, far).mul(0.07)))
                .mul(smoothstep(0, 0.5, base).mul(float(1).sub(base)).mul(2.5)),
            )
            .max(0);
          cover.assign(
            opaque(thick).mul(
              smoothstep(
                GRADE.cloudLow[0],
                GRADE.cloudLow[1],
                dir.y
                  .max(0)
                  .asin()
                  .mul(180 / Math.PI),
              ),
            ),
          );
          // Lit by the day's sun: seen from below a heap is its shaded base, darker the more cloud it (broadly, or it mottles) and its sunward side hold; only
          // the side of a heap that faces the sun, and a thin edge against the sun, show the lit top. Far off it takes on the clear sky.
          const toSun: N = sunDir.xz.normalize(),
            near: N = offField(toSun.mul(CLOUD_LIGHT[0])),
            past: N = offField(toSun.mul(CLOUD_LIGHT[1]));
          const silver: N = dir.dot(sunDir).max(0).pow(8).mul(float(1).sub(thick)).mul(2);
          const sunSide: N = base
            .sub(near)
            .mul(1.5)
            .clamp(0, 1)
            .mul(smoothstep(0, 0.25, thick).oneMinus().mul(0.5).add(0.5));
          // Low in the sky a heap's far side stands over its base: thinning away from the eye is its top, toward the eye its base.
          const top = float(0).toVar();
          If(dir.y.lessThan(0.85), () => {
            top.assign(
              offField(dir.xz.normalize().mul(-CLOUD_LIGHT[0]))
                .sub(base)
                .mul(2.5)
                .clamp(-1, 1)
                .mul(smoothstep(0.85, 0.35, dir.y)),
            );
          });
          const lightness: N = exp(base.mul(5).add(near.add(past).mul(1.2)).negate())
            .mul(0.6)
            .add(sunSide.mul(0.9))
            .add(top.mul(0.6))
            .add(silver)
            // Seen side-on, low down, a heap shows its lit flanks and tops, less so toward the sun.
            .add(smoothstep(0.5, 0.05, dir.y).mul(dir.xz.normalize().dot(toSun).mul(-0.2).add(0.4)))
            .clamp(0, 1.5);
          // Overhead the base is seen from under it, darker than the photo's clouds seen side-on. The lit side takes the sun's
          // colour: the photo's lit clouds it matches stand kilometres off, blued by the air between, which `far` adds back.
          shown.assign(
            mix(
              clear,
              mix(
                mix(vec3(...meta.clouds.base).mul(dir.y.mul(-0.2).add(1).mul(CLOUD_SCATTER)), sunLit, lightness),
                clear,
                float(1).sub(exp(far.mul(-1 / 20000))),
              ),
              cover,
            ),
          );
        },
      );
      return vec4(shown, cover);
    })();
    const photo: N = layer.rgb.mul(SKY),
      cover: N = layer.a;
    // Sunlight through the same cloud, read where each point's ray to the sun crosses the layer.
    const sunLight = uniform(new THREE.Color()).onRenderUpdate((_, self) =>
      self.value.copy(sun.color).multiplyScalar(sun.intensity),
    );
    const p: N = positionWorld;
    const toSun = layerHit([p.x, p.y, p.z], [sunDir.x, sunDir.y, sunDir.z]);
    Object.assign(sun, {
      colorNode: sunLight.mul(
        float(1).sub(
          opaque(cloudAt(vec2(toSun.x, toSun.z)))
            .mul(step(0, toSun.t))
            .mul(CLOUD_SHADOW),
        ),
      ),
    });
    const seen: N = mix(
      skyHorizon(dir),
      photo,
      smoothstep(0, Math.sin(THREE.MathUtils.degToRad(GRADE.horizonDeg)), dir.y),
    )
      .mul(lit)
      .add(
        smoothstep(disc - 2e-6, disc + 2e-6, dir.dot(sunDir))
          .mul(discShown)
          .mul(float(1).sub(cover))
          .mul(Math.min(meta.disc * SKY, DISC_MAX)),
      );
    Object.assign(sky.material, { side: THREE.BackSide, depthWrite: false, fog: false, colorNode: vec4(seen, 1) });
    // Drawn last, at the far plane: only where nothing else is.
    sky.material.vertexNode = Fn(() => {
      const at: N = modelViewProjection;
      at.z.assign(at.w);
      return at;
    })();
    sky.renderOrder = 1e9;
    sky.scale.setScalar(900);
    sky.frustumCulled = false;

    // The sky's light on the scene is SKY_LIGHT / SKY of the sky as seen. The bake below the horizon is the ground as the sun
    // lights it (stone, albedo 0.2): the sky alone repeats its blue horizon there and lights shaded faces blue from underneath.
    scene.environmentIntensity = SKY_LIGHT / SKY;
    const skyScene = new THREE.Scene(),
      groundSun = new THREE.DirectionalLight(sun.color, SUN / (SKY_LIGHT / SKY));
    groundSun.position.copy(sun.position);
    const stone = new THREE.Color(0.21, 0.2, 0.18),
      ground = new THREE.Mesh(
        new THREE.CircleGeometry(90, 32).rotateX(-Math.PI / 2).translate(0, -1, 0),
        new THREE.MeshStandardNodeMaterial({ color: stone, roughness: 1 }),
      );
    skyScene.add(sky, groundSun, ground);
    const pmrem = new THREE.PMREMGenerator(renderer);
    await buildPipelines(renderer, () => pmrem.fromScene(skyScene).dispose());
    // The preset's share of the sky light is baked into the light itself, not set on the scene's strength, which the gun in
    // hand copies once into its own materials.
    let baked: THREE.RenderTarget | undefined;
    const kept = new THREE.Vector3();
    this.bakeSky = (open) => {
      // PMREM renders from the origin; render() keeps the sky's box, 450 m to a side, at the camera.
      kept.copy(sky.position);
      sky.position.set(0, 0, 0);
      discShown.value = 0;
      baking = true;
      lit.value.set(...meta.light).multiplyScalar(open);
      // On the ground's colour, not the light's strength, which three takes once a frame: two bakes in one would share it.
      ground.material.color.copy(stone).multiplyScalar(open);
      skyScene.add(sky);
      // The types ask a cube target; three's source takes back the 2D one it returned (common/extras/PMREMGenerator.js).
      baked = pmrem.fromScene(skyScene, 0, 0.1, 100, { renderTarget: baked as THREE.CubeRenderTarget | undefined });
      scene.environment = baked.texture;
      discShown.value = 1;
      baking = false;
      lit.value.set(1, 1, 1);
      sky.position.copy(kept);
      scene.add(sky);
    };
  }

  private bakeSky: (open: number) => void = () => {};
  private skyOpen = NaN;

  private ratio = NaN;

  private fitRatio(renderScale: number): void {
    const ratio = Math.min(devicePixelRatio, 2) * renderScale;
    if (this.ratio !== ratio) {
      this.ratio = ratio;
      this.renderer.setPixelRatio(ratio);
    }
  }

  private apply(v: VideoSettings): void {
    const { renderer, u } = this;
    renderer.toneMappingExposure = 0.55 * v.exposure;
    if (this.skyOpen !== SKY_OPEN[v.gi]) this.bakeSky((this.skyOpen = SKY_OPEN[v.gi]));
    // Only what changed: a slider moves in many small steps, and a new pixel ratio or shadow size remakes their buffers.
    this.fitRatio(v.renderScale);
    if (this.sun.shadow.mapSize.x !== SHADOW_SIZE[v.shadowQuality])
      this.sun.shadow.mapSize.setScalar(SHADOW_SIZE[v.shadowQuality]);
    this.camera.fov = hfovToVfov(v.fov);
    this.camera.updateProjectionMatrix();
    u.bloom.value = v.bloom;
    u.grain.value = v.grain;
    u.vignette.value = v.vignette;
    u.ca.value = v.chromaticAberration;
    u.sharpen.value = sharpness(v.sharpen);
    u.blur.value = v.motionBlur;

    const structure = [
      v.gi,
      v.ssr,
      v.aa,
      v.motionBlur > 0,
      v.bloom > 0,
      v.chromaticAberration > 0,
      v.sharpen > 0,
    ].join();
    if (structure !== this.structure) {
      this.structure = structure;
      this.graphs++;
      disposeGraph(this.pipeline.outputNode);
      this.pipeline.outputNode = this.buildGraph(v);
      this.pipeline.needsUpdate = true;
    }
  }

  private buildGraph(v: VideoSettings): N {
    const { scene, camera, u } = this;
    const scenePass = pass(scene, camera);
    // Four targets only: WebGPU's default limit is 32 bytes per pixel across attachments, so roughness and metalness ride in spare alpha channels.
    // All four on every preset: built without the unread ones, the colour changes (up to 0.2 on 0.3% of pixels at low).
    scenePass.setMRT(this.mrt);
    for (const name of ["diffuseColor", "normal"]) scenePass.getTexture(name).type = THREE.UnsignedByteType;

    const colorTex: N = scenePass.getTextureNode("output");
    const drawn: N = scenePass.getTextureNode("depth"),
      depth = trueDepths(drawn),
      apart = trueDepths(drawn, true);
    const vel: N = scenePass.getTextureNode("velocity");
    const diffuse: N = scenePass.getTextureNode("diffuseColor");
    const normalTex: N = scenePass.getTextureNode("normal");
    const normal: N = sample((uvNode: N) => unpackRGBToNormal(normalTex.sample(uvNode).rgb));

    let hdr: N = colorTex;
    const sunDir: N = uniform(new THREE.Vector3()).onRenderUpdate((_, self) =>
      self.value.copy(this.sun.position).normalize(),
    );
    if (v.gi === "ssgi") hdr = bounceLight(colorTex, depth, normal, diffuse, camera, v.aa === "traa", vel);
    else if (v.gi === "ao") {
      const aoPass = ao(apart, normal, camera);
      // Full size: at half size the pass reads depth another way, which on Direct3D covers the lower half of the screen
      // in grain.
      aoPass.resolutionScale = 1;
      const near: N = reference("near", "float", camera),
        far: N = reference("far", "float", camera);
      const viewDepth: N = perspectiveDepthToViewZ(
        projectionDepth(depth.sample(uv()).r, near, far),
        near,
        far,
      ).negate();
      aoPass.samples.value = AO_SAMPLES;
      // Typed as a uniform, but the pass reads it as any float node (GTAONode.js setup).
      (aoPass as { radius: N }).radius = aoRadius(viewDepth, () => this.settings.value.video.fov);
      hdr = vec4(colorTex.rgb.mul(occlusion(aoPass, apart, normal, camera, v.aa === "traa").r), colorTex.a);
    }
    if (v.ssr) {
      // Non-metals are skipped: the mirror march weights each hit by metalness (SSRNode.js), so theirs always came out black.
      const refl: N = ssr(colorTex, depth, normal, { metalnessNode: normalTex.a, roughnessNode: diffuse.a });
      refl.resolutionScale = 0.5;
      refl.maxDistance.value = 12;
      hdr = vec4(hdr.rgb.add(reflected(refl.rgb, diffuse.rgb, vel)), hdr.a);
    }
    // Under the frame blend, which then smooths its edges and the sea's surface seen from below, and before the glow, so
    // what is dimmed under water glows dimmed. Its alpha marks where the sea's surface shows the world above, for `bend`; never on
    // the gun and arms in hand, which are drawn past the surface while the eye rises through it.
    const sea: N = haze(hdr, depth, camera, sunDir);
    // The gun and arms in hand, past the surface with the eye above it, keep their own look: the eased waterline may
    // still count the lens wet there.
    const eye: N = reference("matrixWorld", "mat4", camera).mul(vec4(0, 0, 0, 1)).y;
    const above: N = step(SEA, eye),
      dry: N = vel.z.mul(above);
    // The world curve's strength by distance, for after the tone mapping.
    const zNear: N = reference("near", "float", camera),
      zFar: N = reference("far", "float", camera);
    const seenZ: N = perspectiveDepthToViewZ(projectionDepth(depth.sample(screenUV).r, zNear, zFar), zNear, zFar);
    const nearWorld: N = smoothstep(GRADE_FADE[1], GRADE_FADE[0], seenZ.negate());
    // Carried through the frame blend in alpha, which the sea's mark needs only with the eye at the water (bend's test): read
    // from this frame's jittered depth after the blend, it switched on and off at every edge against the sky.
    const atSea: N = eye.min(waterlineEye).lessThan(SEA + WATERLINE_REACH);
    const hazed: N = vec4(mix(sea.rgb, hdr.rgb, dry) as N, select(atSea, heldOff(sea.a, vel), nearWorld));
    // Its resolved texture, not the node: bloom and motion blur take a texture, and given the node they copy it into one.
    this.aaNode = v.aa === "traa" ? traa(hazed, drawn, vel, camera, kept(vel), trueDepth, heldScale) : null;
    // An opaque material's alpha is set to 1 (NodeMaterial setupDiffuseColor): the resolve is made not opaque, unblended,
    // so the mark comes through smoothed with the picture.
    if (this.aaNode)
      (this.aaNode as unknown as { _resolveMaterial: THREE.Material })._resolveMaterial.blending = THREE.NoBlending;
    hdr = this.aaNode ? this.aaNode.getTextureNode() : hazed;
    // Flashes on the scene's own depth, not cleared, so walls and bodies hide them; strike particles on their own depth,
    // reading the scene's (a pass cannot read the depth it tests against), so they fade into what lies behind them. Both
    // laid after every anti-aliasing (TRAA or FXAA), the sharpening, bloom, motion blur and colour fringe, so every preset
    // shows them alike, and drawn into none of the scene's targets, so the shading passes never see them. Each pass is skipped while its holder is hidden, after one more draw that clears what
    // it last left, and clears to nothing, so a particle covers what its alpha says.
    const sceneDepth = scenePass.getTexture("depth") as THREE.DepthTexture;
    strikeDepth.value = sceneDepth;
    const over = (
      holder: THREE.Scene,
      options: { type?: THREE.TextureDataType; colorSpace?: THREE.ColorSpace; depthTexture?: THREE.DepthTexture } = {},
    ) => {
      const p = pass(holder, this.flashCam, options);
      p.autoClearDepth = !options.depthTexture;
      p.autoClearStencil = false;
      const draw = p.updateBefore.bind(p),
        was = new THREE.Color(),
        { renderer } = this;
      let drawn = true;
      p.updateBefore = (frame) => {
        const live = holder.visible;
        if (live || drawn) {
          const alpha = renderer.getClearAlpha();
          renderer.getClearColor(was);
          renderer.setClearColor(0x000000, 0);
          draw(frame);
          renderer.setClearColor(was, alpha);
        }
        drawn = live;
      };
      return p;
    };
    const flashPass = over(this.flashes, {
      type: THREE.UnsignedByteType,
      colorSpace: THREE.SRGBColorSpace,
      depthTexture: sceneDepth,
    });
    // Premultiplied by its alpha: what lies under a particle keeps 1 - alpha of its light. Laid unhazed: none is seen past
    // a few hundred metres, where the haze takes a few hundredths.
    const strike: N = over(this.strikes).getTextureNode();
    const marks = over(markLights, {
      type: THREE.UnsignedByteType,
      colorSpace: THREE.SRGBColorSpace,
      depthTexture: sceneDepth,
    });
    const flashed: N = flashPass.getTextureNode(),
      flash: N = flashed.rgb.mul(FLASH_RANGE),
      mark: N = marks.getTextureNode().rgb.mul(FLASH_RANGE);
    if (v.motionBlur > 0) hdr = motionBlur(convertToTexture(hdr), vel.mul(u.blur));
    // The picture as a texture, for the glow and for the sea's surface to bend (the glow is too soft for a bend to show).
    const src: N = convertToTexture(hdr);
    hdr = src;
    if (v.bloom > 0) {
      // Ramps in from 3 and is whole by 4.5: a highlight fades into glow instead of switching on. Sunlit walls (about 1)
      // stay out, so mid-tones do not veil. A flash carries its own glow and stays out of it: the bloom differs by preset.
      // Each pixel gives at most GLOW_MOST: the sun's disc, thousands, spread a white blob far wider than the disc.
      const glow: N = bloom(vec4(src.rgb.min(GLOW_MOST), src.a), 0.05, 0.6, 3);
      glow.smoothWidth.value = 1.5;
      // The glow is the world's: the gun and arms in hand stand in front of it, lit by it only along a thin rim.
      const rim: N = screenSize.y.mul(GLOW_RIM).div(screenSize),
        heldAt = (x: number, y: number): N => vel.sample(screenUV.add(rim.mul(vec2(x, y)))).z;
      const inside: N = min(min(heldAt(1, 0), heldAt(-1, 0)), min(heldAt(0, 1), heldAt(0, -1)));
      hdr = src.add(glow.mul(u.bloom).mul(inside.mul(HELD_GLOW - 1).add(1)));
    }
    hdr = bend(hdr, src, camera);
    if (v.chromaticAberration > 0) hdr = chromaticAberration(hdr, u.ca.mul(0.35), vec2(0.5, 0.5));

    let ldr: N = renderOutput(hdr);
    // AgX greys colour out; a touch of saturation brings paint back. Graded before the FXAA, which then
    // smooths the curve's edge, and before the effects are laid, which keep their own look in front of near and far alike.
    const world: N = this.aaNode
      ? select(atSea, nearWorld, this.aaNode.getTextureNode().sample(screenUV).a)
      : nearWorld;
    const luma = ldr.rgb.dot(vec3(0.2126, 0.7152, 0.0722));
    const c: N = mix(vec3(luma), ldr.rgb, 1.05).clamp(0, 1);
    ldr = vec4(
      c
        .add(
          c
            .mul(c.oneMinus())
            .mul(c.sub(PIVOT))
            .mul(world.mul(2 * CURVE)),
        )
        .clamp(0, 1),
      1,
    );
    if (v.aa === "fxaa") ldr = fxaa(ldr);
    if (v.sharpen > 0) ldr = sharpen(ldr, u.sharpen);
    // Laid on the finished picture by tone-mapped difference: the strikes over the picture and the flashes added to it, in
    // light, tone-mapped, take the place of the picture tone-mapped alone. What the grade, anti-aliasing and sharpening
    // changed stays only where a strike leaves the picture showing, so a particle is neither graded, smoothed nor haloed.
    const under: N = hdr.rgb.mul(strike.a.oneMinus()).add(strike.rgb).add(flash);
    const plain: N = renderOutput(hdr).rgb,
      laid: N = renderOutput(vec4(under.add(mark), 1)).rgb;
    ldr = vec4(ldr.rgb.sub(plain).mul(strike.a.oneMinus()).add(laid), 1);
    // A sight's mark tone-mapped over bright sky comes out pale pink: the channels its colour lacks are taken down, by
    // as much light as the mark added at most, so it reads in its colour and never leaves a pixel darker than without it.
    const W = vec3(0.2126, 0.7152, 0.0722),
      most: N = mark.r.max(mark.g).max(mark.b);
    const lack: N = vec3(1).sub(mark.div(most.max(1e-4))),
      added: N = laid
        .dot(W)
        .sub(renderOutput(vec4(under, 1)).rgb.dot(W))
        .max(0);
    ldr = vec4(ldr.rgb.sub(lack.mul(added.div(lack.dot(W).max(1e-4)).min(most.min(1).mul(MARK_TINT)))).max(0), 1);

    const d = screenUV.sub(0.5).length();
    const vig = mix(float(1), smoothstep(0.95, 0.35, d), u.vignette);
    // The corners darken while the edge middles and top centre hold: a falloff in the product of the two offsets, scaled
    // with the vignette. It takes only what lies above CORNER_FLOOR: dark corners keep their shade.
    const off = screenUV.sub(0.5).abs(),
      fall = off.x.mul(off.y).sub(CORNER_FROM).max(0).mul(u.vignette.mul(CORNER_FALL)).min(1);
    const framed = ldr.rgb.mul(vig),
      level = framed.dot(vec3(0.2126, 0.7152, 0.0722));
    const seen = framed.mul(float(1).sub(level.sub(CORNER_FLOOR).max(0).mul(fall).div(level.max(1e-4))));
    const grain = interleavedGradientNoise(screenCoordinate.add(grainFrame(frameClock).mul(vec2(47, 17))))
      .sub(0.5)
      .mul(u.grain)
      .mul(0.05);
    // Built first, the scene pass renders from this output pass at one nesting depth on every layout: three keeps a set of
    // draw states per depth, so a layout that reached it through a deeper pass would leave a second set behind.
    return colorTex.a.mul(0).add(vec4(seen.add(vec3(grain)), 1));
  }

  resize(): void {
    this.fitRatio(this.settings.value.video.renderScale);
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.fov = hfovToVfov(this.settings.value.video.fov);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(innerWidth, innerHeight, false);
  }

  /** `warm`: the loading screen's draw, which builds the pipelines of a mark and its cover whether one is fitted or not. */
  render(warm = false): void {
    this.sky.position.copy(this.camera.position);
    this.flashCam.copy(this.camera, false).layers.set(FLASH);
    const hidden = placeMarks((this.warming = warm));
    try {
      this.pipeline.render();
    } finally {
      for (const [part, mask] of hidden) part.layers.mask = mask;
    }
  }

  /** A warm-up in play: `show` puts out what is to be built, the frame is drawn into a target never shown, then `hide` puts it back. */
  renderUnseen(show: () => void, hide: () => void): void {
    const r = this.renderer,
      was = r.getRenderTarget(),
      size = r.getDrawingBufferSize(new THREE.Vector2());
    const unseen = new THREE.RenderTarget(size.x, size.y);
    show();
    r.setRenderTarget(unseen);
    this.render(true);
    r.setRenderTarget(was);
    hide();
    // Freed once the queued draw is done (WebGPU's destroy waits for submitted work).
    unseen.dispose();
    // Each pass draws once a node frame: in the same one, the next render() would show this one's passes.
    (r as unknown as { _nodes: { nodeFrame: { update(): void } } })._nodes.nodeFrame.update();
    this.cut();
  }
}

/**
 * High and ultra's bounce light over `colorTex`. Half size, 6 steps reaching 3: at full size, 8 steps reaching 6, it cost
 * 20 to 33 ms at 3456x1994. `held`: the motion target, whose z flags the first-person view; the world takes no shade or
 * light from it.
 */
export function bounceLight(
  colorTex: N,
  depth: N,
  normal: N,
  diffuse: N,
  camera: THREE.PerspectiveCamera,
  temporal: boolean,
  held: N,
): N {
  const gi = ssgi(colorTex, depth, normal, camera);
  gi.sliceCount.value = 2;
  gi.stepCount.value = 6;
  gi.radius.value = 3;
  gi.giIntensity.value = 6;
  gi.resolutionScale = 0.5;
  // An occluder is a 3 cm slab unless the samples before it lie on its surface: a constant 1 m made every grass
  // blade a slab and darkened open ground by 20 levels.
  gi.thickness.value = 0.03;
  gi.connect.value = 1.2;
  gi.planeTolerance.value = 0.01;
  gi.runThickness.value = 2;
  gi.heldNode = held;
  gi.useTemporalFiltering = temporal;
  return vec4(
    colorTex.rgb.mul((gi.upsample(gi.getAONode()) as N).r).add(diffuse.rgb.mul((gi.upsample(gi.getGINode()) as N).rgb)),
    colorTex.a,
  );
}

const CORNER_FROM = 0.03,
  CORNER_FALL = 12.3,
  CORNER_FLOOR = 0.1;
// Haze past HAZE_FROM metres grows with the square of the distance over HAZE_REACH: a body at 200 m keeps about 95% of
// its contrast while the hills, past 400 m, take on the sky's colour, held under HAZE_MOST so the farthest ridge keeps its
// shape. It thins with height over HAZE_HEIGHT metres, and between HAZE_WHOLE's distances (only sea) it goes whole.
const HAZE_FROM = 30,
  HAZE_REACH = 750,
  HAZE_MOST = 0.85,
  HAZE_HEIGHT = 300,
  HAZE_WHOLE = [8000, 18000] as const;

/**
 * `hdr` hazed by distance toward the sky's colour at the horizon in each pixel's direction, and seen from under the sea
 * when the eye is in it, the `sun` glinting through its surface; alpha marks where that surface shows the world above (`bend`).
 */
function haze(hdr: N, depth: N, camera: THREE.PerspectiveCamera, sun: N): N {
  const inverse = reference("projectionMatrixInverse", "mat4", camera),
    view: N = getViewPosition(screenUV, depth.sample(screenUV).r, inverse);
  const world = reference("matrixWorld", "mat4", camera),
    dir: N = world.mul(vec4(view, 0)).xyz.normalize();
  // The mean density along the ray as a share of sea level's, the density falling e-fold every HAZE_HEIGHT metres up.
  const eye: N = world.mul(vec4(0, 0, 0, 1)).y.max(0),
    rise: N = dir.y.mul(view.length()).div(HAZE_HEIGHT);
  const r: N = select(rise.abs().lessThan(1e-3), float(1e-3), rise);
  const thin: N = exp(eye.div(-HAZE_HEIGHT)).mul(float(1).sub(exp(r.negate())).div(r));
  const far: N = view.length(),
    x: N = far.mul(thin).sub(HAZE_FROM).max(0).div(HAZE_REACH);
  // The sky writes no depth and is left as it is.
  const amount: N = float(1)
    .sub(exp(x.mul(x).negate()))
    .min(HAZE_MOST)
    .max(smoothstep(HAZE_WHOLE[0], HAZE_WHOLE[1], far))
    .mul(step(far, camera.far * 0.9));
  return underSea(
    mix(hdr.rgb, skyHorizon(dir), amount),
    world.mul(vec4(0, 0, 0, 1)).xyz,
    dir,
    far,
    world.mul(vec4(0, 0, -1, 0)).xyz,
    sun,
  );
}

/**
 * `c` with the world above the sea's surface shifted by its waves where `marked`'s alpha (`haze`'s) says the surface
 * shows it, here and at the point read: never a body or the gun under the surface. Alpha 1.
 */
function bend(c: N, marked: N, camera: THREE.PerspectiveCamera): N {
  return Fn(() => {
    const out = vec4(c.rgb, 1).toVar();
    const world = reference("matrixWorld", "mat4", camera),
      eye: N = world.mul(vec4(0, 0, 0, 1)).xyz;
    // On the camera alone, so the frame above water runs none of this; any depth gives the ray's direction.
    If(eye.y.min(waterlineEye).lessThan(SEA + WATERLINE_REACH), () => {
      const dir: N = world
        .mul(vec4(getViewPosition(screenUV, float(0.5), reference("projectionMatrixInverse", "mat4", camera)), 0))
        .xyz.normalize();
      const { wobble } = waves(eye, dir, float(SEA).sub(eye.y).div(dir.y.max(1e-4)));
      // No .level() after .sample(): on the frame blend's pass texture its clone drops the point read (PassNode.js clone).
      const here: N = marked.sample(screenUV),
        there: N = marked.sample(screenUV.add(wobble.mul(0.007)));
      out.addAssign(vec4(there.rgb.sub(here.rgb).mul(here.a.mul(there.a)), 0));
    });
    return out;
  })();
}

/** The sea's waves where the ray `dir` from `eye` meets its surface, `toSurface` along it; faded where so slant they would be finer than a pixel. */
function waves(eye: N, dir: N, toSurface: N) {
  const t: N = frameClock,
    s: N = eye.xz.add(dir.xz.mul(toSurface)),
    near: N = smoothstep(200, 60, toSurface.div(dir.y.max(0.01)));
  const ripple: N = s.x
    .mul(2.6)
    .add(s.y.mul(1.1).sin())
    .add(t)
    .sin()
    .mul(s.y.mul(3.1).add(s.x.mul(0.9).sin()).sub(t.mul(0.8)).sin())
    .mul(near);
  const chop: N = s.x
    .mul(7.3)
    .add(s.y.mul(4.1))
    .add(t.mul(2.9))
    .sin()
    .mul(s.y.mul(6.2).sub(s.x.mul(3.7)).sub(t.mul(2.3)).sin())
    .mul(near);
  const wobble: N = vec2(
    ripple.add(chop.mul(0.6)),
    s.x.mul(1.9).sub(s.y.mul(2.4)).add(t.mul(1.2)).sin().mul(near).add(chop.mul(0.6)),
  );
  return { s, near, ripple, chop, wobble };
}

// Under the sea light fades e-fold over 1 / WATER_PATH metres of path, red first, so the bed is gone by about 15 m;
// sunlight fades by WATER_DOWN per metre on its way down. WATER_GLOW is the murk's own light just under the surface.
// WATERLINE: the waterline is judged on a plane `lens` m ahead (never under `lensMin`, nor further out along a ray than
// 1 / `lensDot` times that), on a swell of `swell` m heights, softened over `soft` m, with `upSpread` m of slow wave
// across the plane looking up. WATERLINE_REACH, the highest eye that can see it at any field of view, stays under a floating swimmer's eye. Only a swimming view (swimmingView, set by the
// player's own view) draws it there: a wader draws the plain surface.
const WATER_PATH = [0.42, 0.17, 0.14] as const,
  WATER_DOWN = [0.3, 0.07, 0.05] as const,
  WATER_GLOW = [0.016, 0.085, 0.1] as const;
export const WATERLINE = {
  lens: 0.22,
  lensMin: 0.02,
  lensDot: 0.2,
  swell: [0.02, 0.015, 0.005, 0.004],
  soft: 0.012,
  upSpread: 0.06,
} as const;
export const WATERLINE_REACH = 0.31;
// The view's own waterline is judged from waterlineEye: the eye's height eased toward it at WATERLINE_EASE m/s and never
// more than WATERLINE_LAG behind, so an eye passing the surface in a frame or two has the water run off or close over
// the view over several frames instead.
export const waterlineEye = uniform(0);
const WATERLINE_EASE = 0.8,
  WATERLINE_LAG = 0.25,
  eyeAt = new THREE.Vector3();
/** Moves `waterlineEye` toward `camera`'s eye over `dt` seconds of play. */
export function followWaterline(camera: THREE.Camera, dt: number): void {
  const y = camera.getWorldPosition(eyeAt).y,
    w = waterlineEye.value,
    step = WATERLINE_EASE * dt;
  waterlineEye.value = THREE.MathUtils.clamp(
    w + THREE.MathUtils.clamp(y - w, -step, step),
    y - WATERLINE_LAG,
    y + WATERLINE_LAG,
  );
}
/** 1 while the body the view is drawn from swims (island.ts treading), else 0. */
export const swimmingView = uniform(0);

/** The colour `c` as seen where the ray starts in the sea: murk over the length of ray in water, the light dimmed by depth, the surface from below. */
function underSea(c: N, eye: N, dir: N, far: N, forward: N, sun: N): N {
  return Fn(() => {
    const out = vec4(c, 0).toVar();
    // Branches on the camera alone, so the frame above water runs none of this.
    const from: N = waterlineEye;
    If(eye.y.lessThan(SEA).or(swimmingView.greaterThan(0.5).and(from.lessThan(SEA + WATERLINE_REACH))), () => {
      // The waterline is judged on a plane ahead, so a camera half in splits the screen along a wavy line, not a ring;
      // the plane draws in as the view tips up or down, so the surface overhead stays whole until the eye is through it.
      const {
        lens: L,
        lensMin,
        lensDot,
        swell: [a, b, c2, d],
        soft,
        upSpread,
      } = WATERLINE;
      const t: N = frameClock,
        up: N = forward.y.mul(forward.y),
        reach: N = float(L).mul(up.oneMinus()).max(lensMin);
      const ahead: N = dir.mul(reach.div(dir.dot(forward).max(lensDot))),
        lens: N = vec3(eye.x, from, eye.z).add(ahead);
      const swell: N = lens.x
        .mul(3.1)
        .add(t.mul(1.7))
        .sin()
        .mul(a)
        .add(lens.z.mul(2.3).sub(t.mul(1.3)).sin().mul(b))
        .add(lens.x.mul(17).add(lens.z.mul(9)).add(t.mul(4.1)).sin().mul(c2))
        .add(lens.z.mul(13).sub(lens.x.mul(6)).sub(t.mul(3.3)).sin().mul(d));
      // Looking up the plane lies level, its swell nearly one height across the screen: a slow wave across it spreads
      // the crossing over the eye's rise, so the water runs off the view instead of leaving it in one frame.
      const across: N = ahead.div(reach).sub(forward),
        run: N = across.x
          .mul(2.3)
          .add(t.mul(0.9))
          .sin()
          .mul(across.z.mul(1.9).sub(t.mul(0.7)).sin());
      // A ray down from an eye under the sea is in water, wherever the eased line stands.
      const dry: N = lens.y.sub(float(SEA).add(swell)).sub(run.mul(up).mul(upSpread));
      const line: N = select(eye.y.lessThan(SEA).and(dir.y.lessThan(0)), dry.min(0), dry);
      If(line.lessThan(soft), () => {
        const fade = (k: readonly number[], d: N): N =>
          exp(
            vec3(...k)
              .mul(d)
              .negate(),
          );
        const deep: N = float(SEA).sub(eye.y).max(0);
        const toSurface: N = float(SEA).sub(eye.y).div(dir.y.max(1e-4));
        // 1 within 0.2 m of the surface, 0 past 1.5 m: there the murk toward the surface thins and its window opens to the horizon.
        const shallow: N = smoothstep(1.5, 0.2, deep);
        const hit: N = eye.add(dir.mul(far)),
          under: N = float(SEA).sub(hit.y).max(0);
        // Moving caustics where the sun reaches the bed, fading with depth.
        const net = (q: N, k: number): N =>
          float(1)
            .sub(
              q.x
                .add(
                  q.y
                    .mul(1.3)
                    .add(t.mul(0.9 * k))
                    .sin()
                    .mul(1.2),
                )
                .add(t.mul(0.5))
                .sin()
                .add(
                  q.y
                    .add(
                      q.x
                        .mul(1.1)
                        .sub(t.mul(0.7 * k))
                        .sin()
                        .mul(1.3),
                    )
                    .sub(t.mul(0.4))
                    .sin(),
                )
                .abs()
                .mul(0.5)
                .min(1),
            )
            .pow(8);
        // Faded out by 25 m, where its lines would be finer than a pixel and shimmer.
        const caustic: N = net(hit.xz.mul(3.2), 1)
          .add(net(hit.xz.mul(2.3).add(4), 1.3).mul(0.6))
          .mul(exp(under.mul(-0.25)))
          .mul(smoothstep(25, 6, far))
          .mul(step(hit.y, SEA))
          .mul(2)
          .add(1);
        const lit: N = c.mul(fade(WATER_DOWN, under)).mul(caustic);
        // The surface from below: the world above through a wide window with a soft edge, a rippled mirror of the murk outside
        // it. Not Snell's 49 degrees from straight up, whose sharp ring reads as a wall with a hole overhead.
        const { s, near, ripple, chop } = waves(eye, dir, toSurface);
        // Where the ray leaves the sea: past the true surface, and past the wave crests only, so a quay's waterline wobbles
        // and a body just under the surface is never counted above it.
        const leaves: N = dir.y.greaterThan(0).and(toSurface.mul(ripple.max(0).mul(0.12).add(1)).lessThan(far));
        // Just above the water the depth is the sea's top, or the bed under the near plane's cut: below is all murk, as it
        // is to the far bed just under. Toward the surface the whole path, so deeper is darker and at the horizon both
        // sides run out to the same murk.
        // A thing in the air before the sea's top (a body, a post) keeps its own distance.
        const toTop: N = eye.y.sub(SEA).div(dir.y.negate().max(1e-4)),
          atTop: N = far.greaterThan(toTop.sub(0.05));
        const path: N = select(
          leaves,
          toSurface.max(0).mul(mix(float(1), 0.6, shallow)),
          select(eye.y.greaterThan(SEA).and(atTop), float(40), far),
        );
        // The bright moving net the wave crests throw on the underside.
        const sheen: N = net(s.mul(3.6), 2.2).mul(near.mul(0.7));
        // The murk's own light, brighter toward the surface and falling with the depth a ray looks down to.
        const glow: N = vec3(...WATER_GLOW)
          .mul(fade(WATER_DOWN, deep.sub(dir.y.mul(4)).max(0)))
          .mul(dir.y.mul(0.5).add(0.5).mul(1.6).add(0.35));
        // Its edge rises from the horizon close under to between 27 and 49 degrees up 4 m down.
        const edge: N = smoothstep(0.3, 4, deep).mul(0.45),
          window: N = smoothstep(edge, edge.add(0.3), dir.y.add(ripple.mul(0.1)).add(chop.mul(0.06)));
        // The sun's glow through the surface, soft: a narrow highlight shaken by the waves draws thin arcs and rings round it.
        const sunlit: N = vec3(1, 0.95, 0.85).mul(dir.dot(sun).max(0).pow(12).mul(window).mul(1.5));
        // The window shows the world above unmarked: the wave crests' net lies on the mirror round it, never across the sky.
        const sky: N = c
          .mul(mix(vec3(0.4, 0.75, 0.8), vec3(0.6, 0.85, 0.9), shallow))
          .mul(0.85)
          .add(sunlit);
        const ceiling: N = mix(glow.mul(ripple.mul(0.6).add(sheen.mul(0.8)).add(1.8)), sky, window);
        const behind: N = select(leaves, ceiling, lit),
          through: N = fade(WATER_PATH, path);
        const seen: N = behind.mul(through).add(glow.mul(through.oneMinus()));
        // A dark meniscus along the waterline itself, and a soft step from the sea's side to the air's.
        const meniscus: N = smoothstep(0, 0.006, line.abs()).mul(0.25).add(0.75);
        const wet: N = smoothstep(soft, 0, line);
        out.assign(vec4(mix(c, seen.mul(meniscus), wet), select(leaves, window, 0).mul(wet)));
      });
    });
    return out;
  })();
}

/** `x` where the motion target's z (render/velocity.ts) does not flag the first-person view, 0 where it does. */
export const heldOff = (x: N, vel: N): N => x.mul(vel.z.oneMinus());
/**
 * The reflection pass's result taken by the base colour under it, at full size: the pass weights by metalness alone (a
 * metal's reflectance is its base colour), so dark gun metal took the bright ground whole, smeared by its half-size upsample.
 */
export const reflected = (refl: N, base: N, vel: N): N => heldOff(refl.mul(base), vel);

/** GTAO's still noise pattern, smoothed: turned each frame for the temporal anti-aliasing to blend, else blurred where depth and normals agree. */
export function occlusion(aoPass: N, depth: N, normal: N, camera: THREE.Camera, temporal: boolean): N {
  aoPass.useTemporalFiltering = temporal;
  return temporal ? aoPass.getTextureNode() : denoise(aoPass.getTextureNode(), depth, normal, camera);
}

/** Releases the render targets and materials a replaced graph's passes own: three leaves them to the caller. */
export function disposeGraph(root: THREE.Node): void {
  const seen = new Set<THREE.Node>(),
    walk = (n: THREE.Node): void => {
      if (seen.has(n)) return;
      seen.add(n);
      // Only the passes that own something: Node's own dispose only signals, and shared nodes (time, normalView) live on.
      if (n.dispose !== THREE.Node.prototype.dispose) n.dispose();
      for (const c of n.getChildren()) walk(c);
    };
  walk(root);
}

/**
 * Ambient shading (medium): a fixed 0.6 m radius spreads the samples over hundreds of pixels on a near surface, each
 * fetch a texture-cache miss, so the radius is held to AO_REACH of the screen's height from the pixel, and never under
 * AO_FLOOR, which keeps creases on hands and gun and contact shading under near feet, unless the floor itself would
 * cover more than AO_NEAR of the screen (nearer than about 0.67 m: a wall at the body's radius).
 */
export const AO_REACH = 0.05,
  AO_NEAR = 0.08;
export const AO_RADIUS = 0.6,
  AO_FLOOR = 0.08;
// GTAONode (three 0.187) marches 3 directions of ceil(samples / 3) steps.
const AO_STEPS = 3;
export const AO_SAMPLES = 3 * AO_STEPS;
/** The radius, per metre of view depth, that projects to `share` of the screen's height under projection element yy. */
export const aoReach = (projYY: number, share = AO_REACH) => (2 * share) / projYY;
/** three's sharpen takes stops below full strength (its lobe weight is 2^-sharpness); the 0..1 setting is that weight. */
export const sharpness = (setting: number) => -Math.log2(setting);

/** The ambient shading's radius node at `viewDepth`, held to the share AO_REACH gives at the set field of view, aim zoom left out. */
export function aoRadius(viewDepth: N, hfov43: () => number): N {
  const reach: N = uniform(0).onRenderUpdate(() =>
    aoReach(1 / Math.tan(THREE.MathUtils.degToRad(hfovToVfov(hfov43())) / 2)),
  );
  const share: N = viewDepth.mul(reach),
    radius: N = share.clamp(AO_FLOOR, AO_RADIUS).min(share.mul(AO_NEAR / AO_REACH));
  // GTAONode (three 0.187) puts step j at radius * ((j + 1 + jitter) / steps)², jitter 0 to 2, and a step past the radius
  // adds nothing: about 1.5 of 3 steps counted. Placed against a radius shrunk by (steps / (steps + 2))², every step lands
  // inside, and the falloff (its reciprocal) keeps the true radius.
  const placed: N = radius.mul((AO_STEPS / (AO_STEPS + 2)) ** 2);
  placed.reciprocal = () => radius.reciprocal();
  return placed;
}

/** Settings hold horizontal FOV at 4:3, which fixes the vertical FOV on any aspect. */
export function hfovToVfov(hfov43: number): number {
  return THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(hfov43) / 2) * (3 / 4)));
}
