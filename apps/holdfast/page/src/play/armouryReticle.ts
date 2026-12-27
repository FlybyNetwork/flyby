import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
} from "three/webgpu";

// Viewer preferences only. The renderer owns the actual sight, its
// projection and visibility. Keep its depth, alignment and sight housing fixed.
export const reticles = ["dot", "ring", "cross", "diamond", "chevron"] as const;
export const reticleColours = ["red", "green", "cyan"] as const;
export const reticleLevels = [1, 10] as const;
export const defaultReticle = { reticle: "dot", colour: "red", brightness: 6 };
export type ReticleStyle = typeof defaultReticle;

export function validateReticle(s: ReticleStyle) {
  if (
    !reticles.some((v) => v === s.reticle) ||
    !reticleColours.some((v) => v === s.colour) ||
    !Number.isInteger(s.brightness) ||
    s.brightness < reticleLevels[0] ||
    s.brightness > reticleLevels[1]
  )
    throw Error("Invalid reticle preference");
}

// The caller owns input priority. Pass the local sight being used, never
// the weapon class or the magnification at the current zoom position.
export type SightWheelMode = "reflex" | "variable" | "fixed" | "none";
export function sightWheel() {
  let lastTime = -Infinity,
    lastDelta = 0,
    coasting = false;
  return (
    mode: SightWheelMode,
    e: Pick<WheelEvent, "deltaY" | "deltaX" | "deltaMode" | "timeStamp" | "ctrlKey" | "metaKey">,
    physicalCtrlDown = false,
  ) => {
    // A browser pinch can set ctrlKey without any real key being down.
    const vertical = Number.isFinite(e.deltaY) && e.deltaY !== 0 && Math.abs(e.deltaX) <= Math.abs(e.deltaY);
    const allowed = vertical && !e.metaKey && (!e.ctrlKey || physicalCtrlDown);
    if (!allowed || mode !== "reflex") {
      lastTime = -Infinity;
      coasting = false;
      if (allowed && mode === "variable") return { action: "zoom" as const };
      return;
    }
    const direction = -Math.sign(e.deltaY);
    if (e.deltaMode !== 0) {
      lastTime = -Infinity;
      coasting = false;
      return { action: "brightness" as const, steps: direction };
    }
    // A single detent may be only a few CSS pixels. Apply it immediately.
    // Dense pixel events identify a continuous gesture. Treat its decaying
    // tail as part of the same gesture until a pause or direction reversal.
    const elapsed = e.timeStamp - lastTime;
    if (elapsed < 0 || elapsed >= 160 || lastDelta * e.deltaY < 0) coasting = false;
    else if (elapsed < 40) coasting = true;
    lastTime = e.timeStamp;
    lastDelta = e.deltaY;
    return { action: "brightness" as const, steps: coasting ? 0 : direction };
  };
}
export function stepReticle(name: string, direction: 1 | -1) {
  const index = reticles.findIndex((k) => k === name);
  if (index < 0) throw Error("Unknown reticle");
  return reticles[(index + direction + reticles.length) % reticles.length];
}
export const stepBrightness = (level: number, steps: number) =>
  Math.min(reticleLevels[1], Math.max(reticleLevels[0], level + steps));

const textures = new Map<string, DataTexture>();
function graphic(style: ReticleStyle) {
  const key = style.reticle + "-" + style.colour;
  const existing = textures.get(key);
  if (existing) return existing;
  const size = 64,
    pixels = new Uint8Array(size * size * 4);
  const dotOnly = style.reticle === "dot";
  const rgb =
    style.colour === "green" ? [0.002, 1, 0.018] : style.colour === "cyan" ? [0.002, 0.29, 1] : [1, 0.004, 0.002];
  for (let i = 0; i < size * size; i++) {
    const up = ((Math.floor(i / size) + 0.5) * 2) / size - 1;
    const x = Math.abs((((i % size) + 0.5) * 2) / size - 1),
      y = Math.abs(up);
    const r = Math.hypot(x, y),
      a = Math.min(x, y),
      b = Math.max(x, y);
    let trace = 2;
    if (style.reticle === "ring") trace = Math.abs(r - 0.62);
    if (style.reticle === "diamond") trace = Math.abs(x + y - 0.73) * Math.SQRT1_2;
    if (style.reticle === "cross") trace = Math.hypot(a, Math.max(0.38 - b, 0, b - 0.75));
    // The aiming point is the apex. Reflect only across the vertical
    // axis and measure distance to the two finite downward strokes.
    const chevron = style.reticle === "chevron";
    if (chevron) {
      const along = Math.max(0, Math.min(0.56, (x - up) * 0.5));
      trace = Math.hypot(x - along, up + along);
    }
    // Match the installed red dot's coverage, keeping a bright point
    // within the selected colour. The chevron aims with its apex.
    const r2 = r * r;
    const spot = Math.exp(-r2 * (dotOnly ? 21 : 48));
    const tip = chevron ? 0 : spot;
    const stroke = Math.exp(-trace * trace * (chevron ? 165 : 575));
    const ink = Math.max(tip, stroke);
    const glow = Math.max(
      chevron ? 0 : Math.exp(-r2 * (dotOnly ? 5.5 : 17)),
      chevron ? Math.exp(-trace * trace * 41) : 0.7 * Math.exp(-trace * trace * 110),
    );
    // Keep a distinct coloured shoulder either side of the narrow
    // inner stroke. The white aim point has a wider core for small sights.
    const core = Math.max(Math.exp(-r2 * 105), 0.51 * Math.exp(-trace * trace * 910));
    for (let c = 0; c < 3; c++) {
      const hue = rgb[c] * (0.12 + 0.88 * ink);
      pixels[4 * i + c] = Math.round(255 * Math.min(1, hue + 0.43 * core));
    }
    const border = b > 0.98 ? 0 : Math.max(0, Math.min(1, (1 - r2) / 0.35));
    pixels[4 * i + 3] = Math.round(255 * Math.min(1, 1.5 * ink + 0.45 * glow) * border * border * (3 - 2 * border));
  }
  const map = new DataTexture(pixels, size, size);
  map.magFilter = map.minFilter = LinearFilter;
  if (!dotOnly && style.reticle !== "chevron") {
    // Filter the fine outline over the pixel footprint at small sizes.
    map.minFilter = LinearMipmapLinearFilter;
    map.generateMipmaps = true;
  }
  map.needsUpdate = true;
  textures.set(key, map);
  return map;
}

// Resize just the luminous artwork. The view writes the mesh transform
// every frame. The shared base plane and its other instances stay intact.
const basePlanesForClone = new WeakMap<Mesh["geometry"], Mesh["geometry"]>();
const scaledPlanes = new WeakMap<Mesh["geometry"], Map<number, Mesh["geometry"]>>();
function sizeMark(point: Mesh, brightness: number) {
  const base = basePlanesForClone.get(point.geometry) ?? point.geometry;
  const steps = brightness - defaultReticle.brightness;
  if (steps === 0) {
    point.geometry = base;
    return;
  }
  let sizes = scaledPlanes.get(base);
  if (!sizes) {
    sizes = new Map();
    scaledPlanes.set(base, sizes);
  }
  let plane = sizes.get(steps);
  if (!plane) {
    const k = 1 + 0.05 * steps;
    plane = base.clone().scale(k, k, 1);
    sizes.set(steps, plane);
    basePlanesForClone.set(plane, base);
  }
  point.geometry = plane;
}

const originals = new WeakMap<Mesh, MeshBasicMaterial>();
const shared = new WeakMap<MeshBasicMaterial, Map<string, MeshBasicMaterial>>();
export function styleReticle(point: Object3D | undefined, style: ReticleStyle) {
  if (!point) return;
  if (!(point instanceof Mesh) || point.name !== "fit:reticle" || !(point.material instanceof MeshBasicMaterial))
    throw Error("Expected a fitted reflex marker");
  validateReticle(style);
  sizeMark(point, style.brightness);
  let base = originals.get(point);
  if (!base) {
    base = point.material as MeshBasicMaterial;
    originals.set(point, base);
  }
  const plain = style.reticle === "dot" && style.colour === "red";
  if (plain && style.brightness === 6) {
    point.material = base;
    return;
  }
  let family = shared.get(base);
  if (!family) shared.set(base, (family = new Map()));
  const key = style.reticle + "-" + style.colour + "-" + style.brightness;
  let material = family.get(key);
  if (!material) {
    material = base.clone();
    if (!plain) {
      material.map = graphic(style);
      material.color.setScalar(style.reticle === "dot" ? 9 : 6.5);
    }
    // Preserve the level-six red material. Reduce the exposure range
    // so minimum stays readable and maximum retains its coloured rim.
    // A filled spot and a thin line have different area at pistol size.
    // Drive the two response curves separately at the same wheel step.
    const dim = style.brightness < defaultReticle.brightness;
    const rate = style.reticle === "dot" ? (dim ? 0.375 : 0.44) : dim ? 0.31 : 0.5;
    const gain = 2 ** ((style.brightness - defaultReticle.brightness) * rate);
    material.color.multiplyScalar(gain);
    // The bright centre is already near white in the standard red dot.
    // Attenuate its opacity too, so dim levels work in a dark interior.
    material.opacity *= Math.min(1, Math.sqrt(gain));
    family.set(key, material);
  }
  point.material = material;
}
