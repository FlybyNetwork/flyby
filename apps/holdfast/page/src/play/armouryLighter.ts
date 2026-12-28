import { BufferGeometry, Mesh, type BufferAttribute, type Object3D } from "three/webgpu";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";

// An attachment's file may carry a second, shorter triangle list over the same vertices, named in its surfaces' extras.
const lists = new WeakMap<object, BufferAttribute>(),
  lighter = new WeakMap<BufferGeometry, BufferGeometry>();

/** Reads the second lists of a loaded file. The scene is drawn in full until a copy of it is lightened. */
export async function readLighter({ scene, parser }: Pick<GLTF, "scene" | "parser">): Promise<void> {
  const pending: Promise<void>[] = [];
  scene.traverse((o) => {
    const extra = o instanceof Mesh ? o.geometry.userData : undefined;
    if (Number.isInteger(extra?.lighter))
      pending.push(
        parser.getDependency("accessor", extra!.lighter).then((list: BufferAttribute) => {
          lists.set(extra!, list);
        }),
      );
  });
  await Promise.all(pending);
}

/** Draws `root` with the second lists its parts carry: other players' guns, at every distance and on every setting. */
export function lighten(root: Object3D): void {
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const full: BufferGeometry = o.geometry,
      list = lists.get(full.userData);
    if (!list) return;
    let light = lighter.get(full);
    if (!light) {
      light = new BufferGeometry();
      for (const [name, attribute] of Object.entries(full.attributes)) light.setAttribute(name, attribute);
      light.setIndex(list);
      // A folding stand's poses are morph targets.
      light.morphAttributes = full.morphAttributes;
      light.morphTargetsRelative = full.morphTargetsRelative;
      light.boundingBox = full.boundingBox;
      light.boundingSphere = full.boundingSphere;
      lighter.set(full, light);
    }
    o.geometry = light;
  });
}
