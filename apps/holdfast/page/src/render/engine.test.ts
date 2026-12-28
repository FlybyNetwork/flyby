import { expect, test, vi } from "vitest";
import * as THREE from "three/webgpu";
import {
  pass,
  mrt,
  output,
  normalView,
  diffuseColor,
  vec4,
  float,
  sample,
  convertToTexture,
  renderOutput,
  time,
  uniform,
  vec2,
} from "three/tsl";
import { ao } from "three/addons/tsl/display/GTAONode.js";
import DenoiseNode from "three/addons/tsl/display/DenoiseNode.js";
import { ssr } from "three/addons/tsl/display/SSRNode.js";
import { traa } from "three/addons/tsl/display/TRAANode.js";
import { fxaa } from "three/addons/tsl/display/FXAANode.js";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { motionBlur } from "three/addons/tsl/display/MotionBlur.js";
import { sharpen } from "three/addons/tsl/display/SharpenNode.js";
import { chromaticAberration } from "three/addons/tsl/display/ChromaticAberrationNode.js";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  AO_FLOOR,
  AO_NEAR,
  AO_RADIUS,
  AO_REACH,
  AO_SAMPLES,
  aoRadius,
  aoReach,
  bounceLight,
  coverStrikes,
  disposeGraph,
  drawOver,
  Engine,
  FAR,
  grainFrame,
  heldOff,
  heldScale,
  hfovToVfov,
  occlusion,
  placeCovers,
  sharpness,
  trueDepth,
} from "./engine.ts";
import { runNode } from "./runNode.fixture.ts";
import { motion } from "./velocity.ts";
import { PRESETS } from "../core/settings.ts";
import * as bounce from "./SSGINode.js";
// Plain JavaScript whose types name only what the page calls.
const { default: SSGINode, fullTexel, joinTaps, reducedAt, reducedSize } = bounce as unknown as Record<string, N>;

test("the ambient shading radius per metre of depth projects to its share of the screen height", () => {
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  const yy = cam.projectionMatrix.elements[5];
  for (const depth of [1, 2.5, 10]) {
    const r = aoReach(yy) * depth;
    const ndc = new THREE.Vector3(0, r, -depth).applyMatrix4(cam.projectionMatrix).y;
    expect(ndc / 2).toBeCloseTo(AO_REACH, 6);
  }
  expect(aoReach(yy, 0.1)).toBeCloseTo(4 * aoReach(yy, 0.025), 9);
});

type N = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// The value of a graph of constants, uniforms and arithmetic, after running each node's per-render update.
const evaluate = (n: N): number => {
  if (n.isConstNode || n.isUniformNode) return Number(n.value);
  if (n.condNode) return evaluate(n.condNode) ? evaluate(n.ifNode) : evaluate(n.elseNode);
  const [a, b, c] = [n.aNode, n.bNode, n.cNode].map((x) => x && evaluate(x));
  if (n.isOperatorNode)
    return (
      {
        "*": a * b,
        "/": a / b,
        "+": a + b,
        "-": a - b,
        "%": a % b,
        ">": +(a > b),
        "<": +(a < b),
        "||": +(a || b),
      } as Record<string, number>
    )[n.op];
  if (n.isMathNode)
    return (
      {
        clamp: Math.min(Math.max(a, b), c),
        reciprocal: 1 / a,
        min: Math.min(a, b),
        floor: Math.floor(a),
        abs: Math.abs(a),
      } as Record<string, number>
    )[n.method];
  throw new Error(`unexpected ${n.type}`);
};
const update = (n: N, seen = new Set<N>()): void => {
  if (seen.has(n)) return;
  seen.add(n);
  if (n.updateType !== "none") n.update({});
  for (const c of n.getChildren()) update(c, seen);
};

test("the ambient shading radius node: its screen share near, the full radius far, the floor nearer, a larger share nearest, from the set field of view", () => {
  const depth: N = uniform(1);
  let fov = 90;
  const placed: N = aoRadius(depth, () => fov);
  const radius = (d: number, f = fov) => {
    depth.value = d;
    fov = f;
    update(placed);
    return 1 / evaluate(placed.reciprocal());
  };
  const share = (d: number, f = fov) => d * aoReach(1 / Math.tan(THREE.MathUtils.degToRad(hfovToVfov(f)) / 2));
  expect(radius(0.9)).toBeCloseTo(AO_FLOOR, 6);
  expect(share(0.9)).toBeLessThan(AO_FLOOR);
  // Nearer, the floor would grow on screen as depth shrinks: held to AO_NEAR of the screen's height instead, at any field of view.
  for (const f of [70, 90, 110])
    for (const d of [0.05, 0.3, 0.4]) expect(radius(d, f)).toBeCloseTo((share(d, f) * AO_NEAR) / AO_REACH, 6);
  expect(radius(0.3, 90)).toBeLessThan(AO_FLOOR);
  expect(radius(3)).toBeCloseTo(share(3), 6);
  expect(share(3)).toBeGreaterThan(AO_FLOOR);
  expect(share(3)).toBeLessThan(AO_RADIUS);
  expect(radius(40)).toBeCloseTo(AO_RADIUS, 6);
  // Only the setting moves it: aim zoom narrows the camera, not this.
  expect(radius(6, 70)).toBeCloseTo(share(6, 70), 6);
  expect(radius(6, 70)).toBeLessThan(share(6, 90));
  // Steps are placed against the shrunk radius so the last lands inside the true one (GTAONode: t = (j + 1 + jitter) / steps, jitter < 2).
  const steps = AO_SAMPLES / 3;
  const full = radius(3, 90);
  expect(evaluate(placed) * ((steps + 2) / steps) ** 2).toBeCloseTo(full, 6);
});

test("film grain keeps a value per pixel however long the session has run", () => {
  // interleavedGradientNoise as the GPU runs it, each step rounded to float32, at the frame offset the grain adds.
  const f = Math.fround,
    fract = (v: number) => f(v - Math.floor(v));
  const ign = (x: number, y: number) =>
    fract(f(f(52.9829189) * fract(f(f(f(x) * f(0.06711056)) + f(f(y) * f(0.00583715))))));
  const t: N = uniform(0),
    frame: N = grainFrame(t);
  for (const seconds of [60, 600, 3600, 3 * 3600, 24 * 3600]) {
    t.value = seconds;
    const k = evaluate(frame),
      row = Array.from({ length: 2560 }, (_, x) => ign(f(x + 0.5 + f(k * 47)), f(500.5 + f(k * 17))));
    expect(row.filter((v, x) => x > 0 && v === row[x - 1]).length, `${seconds} s`).toBe(0);
  }
});

/** One of three's own display passes, as installed. */
const threeFile = (name: string) =>
  readFileSync(createRequire(import.meta.url).resolve(`three/addons/tsl/display/${name}`), "utf8");

test("three's GTAO still places and fades its steps the way aoRadius relies on", () => {
  const src = threeFile("GTAONode.js");
  for (const line of [
    "const DIRECTIONS = SAMPLES < 30 ? 3 : 5;",
    "const STEPS = Math.ceil( SAMPLES / DIRECTIONS );",
    "const invRadius = radius.reciprocal().toConst();",
    "const t = float( j ).add( 1.0 ).add( stepJitter ).mul( invSteps ).toConst();",
    ".mul( radius ).toConst();",
  ])
    expect(src).toContain(line);
});

test("the sharpen setting grows the sharpening: three weighs its lobe by 2^-sharpness, and the setting is that weight", () => {
  expect(threeFile("SharpenNode.js")).toContain("const con = exp2( this.sharpness.negate() ).toConst();");
  const weight = (s: number) => 2 ** -sharpness(s);
  for (const s of [0.01, 0.2, 0.3, 0.5, 1]) expect(weight(s)).toBeCloseTo(s, 9);
  expect(weight(0.01)).toBeLessThan(weight(1));
});

// Engine.buildGraph's chains with every pass that owns targets or materials, reached the way the engine reaches them:
// through the texture nodes they hand out, not the pass nodes themselves. The bounce light is the engine's own branch,
// with and without the anti-aliasing that carries history; its pass is counted on its class.
function chains(shared: N) {
  const scene = new THREE.Scene(),
    camera = new THREE.PerspectiveCamera();
  const build = (kind: "high" | "bounce-fast" | "medium") => {
    const scenePass: N = pass(scene, camera);
    scenePass.setMRT(shared);
    const color: N = scenePass.getTextureNode("output"),
      depth: N = scenePass.getTextureNode("depth"),
      vel: N = scenePass.getTextureNode("velocity");
    const diffuse: N = scenePass.getTextureNode("diffuseColor");
    const normal: N = sample((uv: N) => scenePass.getTextureNode("normal").sample(uv).rgb);
    const owners: N[] = [scenePass];
    let hdr: N,
      bounces = 0;
    if (kind !== "medium") {
      bounces = 1;
      const refl: N = ssr(color, depth, normal, {});
      let lit: N = vec4(
        bounceLight(color, depth, normal, diffuse, camera, kind === "high", false).rgb.add(heldOff(refl.rgb, vel)),
        1,
      );
      owners.push(refl);
      if (kind === "high") {
        const t: N = traa(lit, depth, vel, camera);
        lit = t.getTextureNode();
        owners.push(t);
      }
      const src: N = convertToTexture(lit),
        b: N = bloom(src);
      hdr = chromaticAberration(src.add(b), uniform(0.1), vec2(0.5, 0.5));
      owners.push(src, b);
    } else {
      const a: N = ao(depth, normal, camera),
        src: N = convertToTexture(color.mul(a.getTextureNode().r));
      hdr = motionBlur(src, vel);
      owners.push(a, src);
    }
    const sh: N = sharpen((kind === "high" ? renderOutput(hdr) : fxaa(renderOutput(hdr))) as N, uniform(0.3));
    owners.push(sh);
    return { kind, root: vec4(sh.rgb.add(time), 1), owners, bounces };
  };
  return [build("high"), build("bounce-fast"), build("medium")];
}

test("the occlusion is denoised without the temporal anti-aliasing, and turned each frame for it with it", () => {
  const camera = new THREE.PerspectiveCamera(),
    p: N = pass(new THREE.Scene(), camera);
  const depth: N = p.getTextureNode("depth"),
    normal: N = sample((uv: N) => p.getTextureNode("normal").sample(uv).rgb);
  const still: N = ao(depth, normal, camera),
    smoothed: N = occlusion(still, depth, normal, camera, false);
  expect(still.useTemporalFiltering).toBe(false);
  expect(smoothed).toBeInstanceOf(DenoiseNode);
  expect(smoothed.textureNode).toBe(still.getTextureNode());
  const turned: N = ao(depth, normal, camera);
  expect(occlusion(turned, depth, normal, camera, true)).toBe(turned.getTextureNode());
  expect(turned.useTemporalFiltering).toBe(true);
});

test("a replaced graph releases every pass that owns something, once, and leaves the shared output description", () => {
  const shared = mrt({
    output,
    diffuseColor: vec4(diffuseColor.rgb, 1),
    normal: vec4(normalView, 1),
    velocity: motion,
  });
  // Heard, not spied: a spy is an own dispose, which the walk takes for a pass's.
  const keep = vi.fn(),
    clock = vi.fn();
  shared.addEventListener("dispose", keep);
  time.addEventListener("dispose", clock);
  for (const { kind, root, owners, bounces } of chains(shared)) {
    const spies = owners.map((o) => vi.spyOn(o, "dispose"));
    const target = vi.spyOn(owners[0].renderTarget, "dispose");
    const bounce = vi.spyOn(SSGINode.prototype, "dispose");
    disposeGraph(root);
    for (const [i, s] of spies.entries()) expect(s, `${kind} ${owners[i].constructor.name}`).toHaveBeenCalledTimes(1);
    expect(target).toHaveBeenCalledTimes(1);
    expect(bounce, `${kind} bounce light`).toHaveBeenCalledTimes(bounces);
    bounce.mockRestore();
  }
  expect(keep).not.toHaveBeenCalled();
  expect(clock).not.toHaveBeenCalled();
  expect(Object.keys(shared.outputNodes)).toEqual(["output", "diffuseColor", "normal", "velocity"]);
});

test("at half size each bounce-light texel stands for a full-size texel on screen, and that pixel takes it whole", () => {
  const t: N = uniform(0),
    p: N = uniform(0),
    full: N = uniform(0),
    half: N = uniform(0.5);
  const texel: N = fullTexel(t, full, half),
    at: N = reducedAt(p, half);
  const wrong: string[] = [];
  // Drawing-buffer heights and widths at render scales 0.5 to 1: three floors size * ratio.
  for (const size of [900, 969, 1593, 1921, 1994])
    for (let k = 50; k <= 100; k++) {
      full.value = Math.floor((size * k) / 100);
      const low = reducedSize(full.value, 0.5);
      for (let i = 0; i < low; i++) {
        t.value = i;
        const f = evaluate(texel);
        p.value = f;
        // Inside the screen, and the upsample's position for that pixel is the texel itself: no neighbour shares its weight.
        if (!(Number.isInteger(f) && f >= 0 && f < full.value && evaluate(at) === i))
          wrong.push(`${full.value}: texel ${i} -> ${f}`);
      }
      for (let q = 0; q < full.value; q++) {
        p.value = q;
        const base = Math.floor(evaluate(at));
        if (base < 0 || base >= low) wrong.push(`${full.value}: pixel ${q} -> texel ${base} of ${low}`);
      }
    }
  expect(wrong.slice(0, 5)).toEqual([]);
});

// The upsample at an odd column and even row. `left` and `right` are the depth (m) and shading of the reduced texels each
// side on the pixel's row; `other` is the rows above and below (weighted only by the wider tent). The sky is the far plane.
test("the upsample: sky takes no shading or bounce, a foreground pixel keeps its own surface, nothing crosses a depth edge", () => {
  const SKY = 30000;
  const up = (
    reach: 1 | 2,
    z: number,
    left: [number, number],
    right: [number, number],
    neutral: number,
    other: [number, number] = right,
  ) => {
    const offsets = reach === 1 ? [0, 1] : [-1, 0, 1, 2];
    const tent = (o: number, d: number) => Math.max(0, 1 - Math.abs(o - d) / reach);
    const taps = offsets.flatMap((y) =>
      offsets.map((x) => {
        const [tz, v] = y !== 0 ? other : x <= 0 ? left : right;
        return { tent: uniform(tent(x, 0.5) * tent(y, 0)), z: uniform(tz), value: uniform(v) };
      }),
    );
    return evaluate(joinTaps(uniform(z), uniform(z === SKY), taps, uniform(neutral)));
  };
  for (const reach of [1, 2] as const) {
    // A gap of sky between leaves 5 m away: no ambient shading (1) and no bounce (0), not the leaves' 0.5.
    expect(up(reach, SKY, [5, 0.5], [5, 0.5], 1), `${reach} sky shading`).toBe(1);
    expect(up(reach, SKY, [5, 0.3], [5, 0.3], 0), `${reach} sky bounce`).toBe(0);
    // A leaf pixel beside sky texels (the pass leaves them at its clear value, 1) keeps the leaves' value.
    expect(up(reach, 5, [5, 0.5], [SKY, 1], 1), `${reach} leaf beside sky`).toBeCloseTo(0.5, 6);
    // A post at 5 m in front of a wall at 8 m: each side keeps its own value.
    expect(up(reach, 5, [5, 0.4], [8, 0.9], 1), `${reach} post`).toBeCloseTo(0.4, 6);
    expect(up(reach, 8, [5, 0.4], [8, 0.9], 1), `${reach} wall`).toBeCloseTo(0.9, 6);
    // One surface: the tent's blend, as before.
    expect(up(reach, 5, [5, 0.2], [5, 0.6], 1, [5, 0.4]), `${reach} flat`).toBeCloseTo(0.4, 6);
    // A slant: the far tap 20% deeper weighs less than the near one, and still counts.
    expect(up(reach, 5, [5, 0.2], [6, 0.6], 1)).toBeGreaterThan(0.2);
    // A wire one pixel wide with no texel of its own, against the sky or a far wall: neutral, not what is behind it.
    expect(up(reach, 5, [SKY, 1], [SKY, 1], 0), `${reach} wire on sky`).toBe(0);
    expect(up(reach, 5, [20, 0.3], [20, 0.3], 1), `${reach} wire on wall`).toBe(1);
  }
  // A tap the tent gives nothing does not count as near: the bilinear tent's row beside sits at the wire's depth.
  expect(up(1, 5, [20, 0.3], [20, 0.3], 1, [5, 0.6])).toBe(1);
});

test("a resize after a browser zoom renders at the new device pixel ratio", () => {
  vi.stubGlobal("innerWidth", 1600);
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("devicePixelRatio", 1);
  const setPixelRatio = vi.fn();
  const e = Object.assign(Object.create(Engine.prototype), {
    camera: new THREE.PerspectiveCamera(),
    renderer: { setPixelRatio, setSize: vi.fn() },
    settings: { value: { video: { fov: 90, renderScale: 0.75 } } },
    ratio: 2 * 0.75,
  }) as Engine;
  try {
    e.resize();
    expect(setPixelRatio).toHaveBeenCalledWith(0.75);
    e.resize();
    expect(setPixelRatio).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a warm-up in play is drawn into a target never shown; the frame after it shows none of what it put out, and draws its passes afresh", () => {
  let target: unknown = null,
    shown = false;
  const frame = {
      frameId: 7,
      update() {
        this.frameId++;
      },
    },
    restart = vi.fn();
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget: (t: unknown) => {
      target = t;
    },
    getDrawingBufferSize: (v: THREE.Vector2) => v.set(1600, 900),
    _nodes: { nodeFrame: frame },
  };
  const draws: { target: unknown; shown: boolean; frame: number; restarted: number }[] = [];
  const e = Object.assign(Object.create(Engine.prototype), {
    renderer,
    camera: new THREE.PerspectiveCamera(),
    sky: new THREE.Object3D(),
    flashCam: new THREE.PerspectiveCamera(),
    aaNode: { restart },
    pipeline: {
      render: () => draws.push({ target, shown, frame: frame.frameId, restarted: restart.mock.calls.length }),
    },
  }) as Engine;
  // A warm-up that draws its own picture and leaves the screen as the target.
  e.renderUnseen(
    () => {
      shown = true;
      renderer.setRenderTarget(null);
    },
    () => {
      shown = false;
    },
  );
  e.render();
  expect(draws).toHaveLength(2);
  expect(draws[0].target).toBeInstanceOf(THREE.RenderTarget);
  expect(draws[0].shown).toBe(true);
  expect(
    draws[1],
    "the screen, with the warm-up put away, its passes drawn again and the anti-aliasing's history of it dropped",
  ).toEqual({ target: null, shown: false, frame: 8, restarted: 1 });
});

test("the waterline is seen from no eye higher than WATERLINE_REACH, at any field of view, and that is under a floating swimmer's eye", async () => {
  const { WATERLINE, WATERLINE_REACH } = await import("./engine.ts");
  const { SWIM_DEPTH } = await import("../sim/island.ts");
  const { EYE } = await import("../sim/numbers.ts");
  // The shader's line, at its lowest: the plane's point on each ray under the eye, the swell and the spread looking up all
  // at their troughs, drawn while it is under `soft`. Over the settings slider's fields of view (80 to 103), every pitch and row.
  const swell = WATERLINE.swell.reduce((a, b) => a + b, 0),
    deg = Math.PI / 180;
  let top = 0;
  for (let fov = 80; fov <= 103; fov++) {
    const tan = Math.tan((hfovToVfov(fov) * deg) / 2);
    for (let p = -89.5; p <= 89.5; p += 0.25) {
      const forward = new THREE.Vector3(0, Math.sin(p * deg), -Math.cos(p * deg)),
        up = new THREE.Vector3(0, Math.cos(p * deg), Math.sin(p * deg));
      const reach = Math.max(WATERLINE.lens * (1 - forward.y ** 2), WATERLINE.lensMin);
      for (let row = -1; row <= 1; row += 0.01) {
        const dir = forward
          .clone()
          .addScaledVector(up, row * tan)
          .normalize();
        const below = (-dir.y * reach) / Math.max(dir.dot(forward), WATERLINE.lensDot);
        top = Math.max(top, below + swell + WATERLINE.upSpread * forward.y ** 2 + WATERLINE.soft);
      }
    }
  }
  expect(top).toBeLessThanOrEqual(WATERLINE_REACH);
  expect(WATERLINE_REACH).toBeLessThan(EYE.stand - SWIM_DEPTH);
});

test("the waterline's eye eases toward the eye at 0.8 m/s and never lags it by more than 0.25 m", async () => {
  const { followWaterline, waterlineEye } = await import("./engine.ts");
  const camera = new THREE.PerspectiveCamera();
  waterlineEye.value = 0;
  followWaterline(camera, 0.1);
  expect(waterlineEye.value).toBeCloseTo(0, 6);
  camera.position.y = 1;
  followWaterline(camera, 0.1);
  expect(waterlineEye.value).toBeCloseTo(0.75, 6);
  followWaterline(camera, 0.1);
  expect(waterlineEye.value).toBeCloseTo(0.83, 6);
  camera.position.y = 0.85;
  followWaterline(camera, 0.1);
  expect(waterlineEye.value).toBeCloseTo(0.85, 6);
  camera.position.y = -1;
  followWaterline(camera, 1 / 60);
  expect(waterlineEye.value).toBeCloseTo(-0.75, 6);
});

test("drawn over the world, first person has its own looks: third person keeps its own, play still reaches both", () => {
  const look = new THREE.MeshStandardNodeMaterial({ transparent: true });
  const held = new THREE.Mesh(new THREE.BoxGeometry(), look),
    third = new THREE.Mesh(held.geometry, look);
  const mount = new THREE.Group().add(held);
  drawOver(mount);
  const twin = held.material as THREE.MeshStandardNodeMaterial;
  expect(third.material).toBe(look);
  expect(twin).not.toBe(look);
  expect(twin.setupModelViewProjection).not.toBe(look.setupModelViewProjection);
  const v = twin.version;
  look.opacity = 0.25;
  look.needsUpdate = true;
  expect([twin.opacity, twin.version]).toEqual([0.25, v + 1]);
  drawOver(mount);
  expect(held.material).toBe(twin);
});

test("the shading reads the held gun at its true distance and the world where it is", () => {
  const near = 0.02,
    reach = FAR / (FAR - near),
    at = (d: number) => reach * (1 - near / d);
  heldScale.value = 0.3;
  const read = (raw: number) => (runNode(trueDepth(float(raw)), {}) as number[])[0];
  expect(read(at(0.27) / 16), "drawn 0.27 m off at 0.3 of its depth").toBeCloseTo(at(0.9), 6);
  expect(read(at(0.1)), "a wall 0.1 m off").toBeCloseTo(at(0.1), 6);
  heldScale.value = 1;
});

// What `mesh` writes for a point its camera puts at `clip`.
const clipOf = (mesh: THREE.Mesh, clip: [number, number, number, number]) => {
  const base = vi
    .spyOn(
      THREE.NodeMaterial.prototype as unknown as { setupModelViewProjection(): unknown },
      "setupModelViewProjection",
    )
    .mockReturnValue(vec4(...clip));
  try {
    const out = (
      mesh.material as unknown as { setupModelViewProjection(b: object): THREE.Node }
    ).setupModelViewProjection({});
    out.traverse((n) => {
      (n as unknown as { update?(f: object): void }).update?.({ object: mesh });
    });
    return runNode(out, {}) as number[];
  } finally {
    base.mockRestore();
  }
};
test("drawn over the world, a part is put in the front sixteenth of the depth where it stood on screen; let go, back where it is", () => {
  const part = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial()),
    beside = new THREE.Mesh(part.geometry, part.material);
  drawOver(part);
  drawOver(beside, false);
  expect(clipOf(part, [0.1, 0.2, 0.8, 0.9])).toEqual([0.1, 0.2, 0.8 / 16, 0.9]);
  expect(clipOf(beside, [0.1, 0.2, 0.8, 0.9])).toEqual([0.1, 0.2, 0.8, 0.9]);
  drawOver(part, false);
  expect(clipOf(part, [0.1, 0.2, 0.8, 0.9])).toEqual([0.1, 0.2, 0.8, 0.9]);
});

test("the anti-aliasing is given the depth as drawn, and what puts the held gun back at its true distance", () => {
  vi.stubGlobal("location", { search: "" });
  const settings = { value: { video: { ...PRESETS.high, fov: 90 } } },
    scene = () => new THREE.Scene();
  const e = Object.assign(Object.create(Engine.prototype), {
    settings,
    scene: scene(),
    flashes: scene(),
    strikes: scene(),
    camera: new THREE.PerspectiveCamera(),
    flashCam: new THREE.PerspectiveCamera(),
    sun: new THREE.Object3D(),
    renderer: { domElement: { height: 900 } },
    mrt: mrt({ output, normal: normalView, diffuseColor, velocity: motion }),
    u: {
      bloom: uniform(1),
      grain: uniform(0),
      vignette: uniform(0),
      ca: uniform(0),
      sharpen: uniform(0),
      blur: uniform(0),
    },
  }) as unknown as {
    buildGraph(v: object): unknown;
    aaNode: {
      depthNode: { isPassTextureNode?: boolean; referenceNode?: unknown; value: { isDepthTexture?: boolean } };
      trueDepth: unknown;
      scaleNode: unknown;
    };
  };
  try {
    e.buildGraph(settings.value.video);
  } finally {
    vi.unstubAllGlobals();
  }
  expect([e.aaNode.trueDepth, e.aaNode.scaleNode]).toEqual([trueDepth, heldScale]);
  expect([e.aaNode.depthNode.value.isDepthTexture, e.aaNode.depthNode.referenceNode ?? null]).toEqual([true, null]);
});

test("draws a mark's cover in the loading screen with none fitted, so the first strike behind one builds nothing", () => {
  const cover = coverStrikes(() => undefined),
    shown = (warm?: boolean) => {
      placeCovers(warm);
      return cover.visible;
    };
  expect([shown(), shown(true), shown()]).toEqual([false, true, false]);
});
