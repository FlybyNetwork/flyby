import type { Object3D } from "three/webgpu";

// Shared visual operations. Callers resolve the approved artwork and
// layout before attaching it to an instance. No inventory or Lab data.

// Reattaching a new mesh allocates another set of uniform buffers.
// Retain only rigid artwork, per socket, source scene and slot. Its
// one-level placement group is detached by the caller on deselection.
const instances = new WeakMap<Object3D, WeakMap<Object3D, Map<string, Object3D>>>();
export function rigidCopy(socket: Object3D, scene: Object3D, slot: string, replacing?: Object3D) {
  let sources = instances.get(socket);
  if (!sources) instances.set(socket, (sources = new WeakMap()));
  let slots = sources.get(scene);
  if (!slots) sources.set(scene, (slots = new Map()));
  const copy = slots.get(slot);
  // A new layout can use the live artwork from the same slot.
  // Never take a mesh from an unrelated live wrapper.
  if (copy && (!copy.parent?.parent || (copy.parent === replacing && replacing?.parent === socket))) {
    copy.removeFromParent();
    copy.scale.copy(scene.scale);
    return copy;
  }
  const fresh = scene.clone();
  slots.set(slot, fresh);
  return fresh;
}
