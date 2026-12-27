import type { Object3D, SkinnedMesh } from "three/webgpu";

const ironSets = new WeakMap<Object3D, Map<Object3D, boolean>>();
export function showOptic(root: Object3D, on: boolean) {
  let parts = ironSets.get(root);
  if (!parts) {
    const bare = new Map<Object3D, boolean>();
    root.traverse((o) => {
      const skin = o as SkinnedMesh;
      if (
        o.userData.opticOnly ||
        o.userData.withIrons ||
        (skin.isSkinnedMesh && skin.geometry.userData.hideWhenScoped) ||
        /^(sight_(front|rear)(_folded)?|Sight_Rear_part)$/.test(o.name)
      ) {
        // Cloning a fitted model copies its current hidden state. Retain
        // the original per-node choice on the clone, including folded parts.
        bare.set(o, (o.userData.bareSightVisible ??= o.visible));
      }
    });
    ironSets.set(root, (parts = bare));
  }
  for (const [o, visible] of parts) o.visible = on ? !!o.userData.opticOnly : visible;
}
