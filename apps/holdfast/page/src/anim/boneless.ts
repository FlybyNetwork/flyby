import * as THREE from "three/webgpu";

/** Stands at the body's root in a bone's place: its world matrix is the bone's, taken on every pass and every read, so
 *  what hangs from it is where it would be on the bone, to the bit. */
class OnBone extends THREE.Object3D {
  constructor(readonly bone: THREE.Object3D) {
    super();
    this.name = `onBone:${bone.name}`;
    this.matrixAutoUpdate = false;
    this.matrixWorldAutoUpdate = false;
  }

  // Reached after the bones in a pass over the body: it is the root's last child, the bones come before it.
  override updateMatrixWorld(): void {
    this.matrixWorld.copy(this.bone.matrixWorld);
    for (const child of this.children) child.updateMatrixWorld(true);
  }

  override updateWorldMatrix(updateParents: boolean, updateChildren: boolean): void {
    this.bone.updateWorldMatrix(updateParents, false);
    this.matrixWorld.copy(this.bone.matrixWorld);
    if (updateChildren) for (const child of this.children) child.updateWorldMatrix(false, true);
  }
}

/** The holder at `root` for what is drawn on `bone` (made once). */
export function onBone(root: THREE.Object3D, bone: THREE.Object3D): THREE.Object3D {
  const held = root.children.find((o) => o instanceof OnBone && o.bone === bone);
  if (held) return held;
  const holder = new OnBone(bone);
  root.add(holder);
  return holder;
}

/** Takes a body's bones out of the renderer's passes, which skip a hidden object and all under it: bones draw nothing,
 *  and every pass visited each one. Their matrices are still updated. Whatever drawn hangs from a bone moves onto its
 *  holder, with its own transform unchanged. */
export function hideBones(root: THREE.Object3D): void {
  const bones: THREE.Object3D[] = [];
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.push(o);
  });
  for (const bone of bones) {
    for (const child of bone.children.filter((c) => !(c as THREE.Bone).isBone)) onBone(root, bone).add(child);
    if (!(bone.parent as THREE.Bone | null)?.isBone) bone.visible = false;
  }
}
