// The saved red dot on the player's own gun in both views: the workshop's mark at the player's shape, colour,
// brightness and size.
import type { BufferGeometry, Mesh, Object3D } from "three/webgpu";
import type { HudSettings, ReticlePref } from "../core/settings.ts";
import { styleReticle } from "./armouryReticle.ts";

const sized = new WeakMap<BufferGeometry, Map<number, BufferGeometry>>(),
  own = new WeakMap<BufferGeometry, BufferGeometry>();
function resize(shape: BufferGeometry, typed: number): BufferGeometry {
  // To the menu's 0.05 step, so typed sizes share a plane and the kept planes stay few.
  const size = Math.round(typed * 20) / 20;
  if (size === 1) return shape;
  let sizes = sized.get(shape);
  if (!sizes) sized.set(shape, (sizes = new Map()));
  let made = sizes.get(size);
  if (!made) {
    made = shape.clone().scale(size, size, 1);
    sizes.set(size, made);
    own.set(made, shape);
  }
  return made;
}

/** Styles every fitted reflex marker under `root` (a holder keeps each gun model it has shown, hidden ones too);
 *  whether there was one. */
export function styleSights(root: Object3D, style: ReticlePref, size: number): boolean {
  let found = false;
  root.traverse((o) => {
    if (o.name !== "fit:reticle") return;
    const point = o as Mesh;
    // The workshop also sizes its plane by brightness: its plane is put back, so the size setting alone sizes the dot
    // and brightness only its light. The view writes the transform, so size is the plane's.
    const plane = own.get(point.geometry) ?? point.geometry;
    styleReticle(point, style);
    point.geometry = resize(plane, size);
    found = true;
  });
  return found;
}

/** Calls `make` with the mark `point` (every sight's shares its plane and look) styled as the settings now ask, once for
 *  each change from `from`: a mark is drawn only in a raised sight, which would otherwise be the first to build it. */
export function markMaker(point: Mesh, from: Pick<HudSettings, "reticle" | "reticleSize">, make: (mark: Mesh) => void) {
  const keyOf = (h: typeof from) => [h.reticle.reticle, h.reticle.colour, h.reticle.brightness, h.reticleSize].join();
  let made = keyOf(from);
  return (h: typeof from): void => {
    const key = keyOf(h);
    if (key === made) return;
    made = key;
    styleSights(point, h.reticle, h.reticleSize);
    make(point);
  };
}
