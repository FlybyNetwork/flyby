import { describe, expect, it } from "vitest";
import * as THREE from "three/webgpu";
import { hideBones, onBone } from "./boneless.ts";

// A root, an armature, a chain of three bones and a gun (with a part) on the last, turned and moved off its origin.
function body() {
  const root = new THREE.Object3D(),
    armature = new THREE.Object3D(),
    bones = [0, 1, 2].map(() => new THREE.Bone());
  root.add(armature);
  armature.add(bones[0]);
  bones[0].add(bones[1]);
  bones[1].add(bones[2]);
  bones.forEach((b, i) => {
    b.name = `b${i}`;
    b.position.set(0.1 * i, 0.3, -0.05 * i);
    b.quaternion.setFromEuler(new THREE.Euler(0.3 * i, -0.2, 0.7 - i * 0.4));
  });
  const gun = new THREE.Object3D(),
    part = new THREE.Mesh();
  gun.name = "gun";
  part.name = "part";
  gun.position.set(0.02, -0.07, 0.11);
  gun.quaternion.setFromEuler(new THREE.Euler(0.1, 1.2, -0.3));
  part.position.set(0, 0.01, -0.12);
  gun.add(part);
  bones[2].add(gun);
  root.position.set(3.3, 0.2, -7.1);
  root.rotation.y = 2.1;
  return { root, bones, gun, part };
}
const pose = (bones: THREE.Bone[], t: number) =>
  bones.forEach((b, i) => b.quaternion.setFromEuler(new THREE.Euler(t * (i + 1), 0.5 * t, -t)));

describe("hideBones", () => {
  it("keeps every world matrix to the bit, on a pass over the body and on a read up the chain", () => {
    const a = body(),
      b = body();
    hideBones(b.root);
    expect(b.gun.parent).not.toBe(b.bones[2]);
    for (const t of [0, 0.4, -1.3]) {
      pose(a.bones, t);
      pose(b.bones, t);
      // A read up the chain before any pass: the bone's chain is brought up to date as it would be with the gun on it.
      expect(b.part.getWorldPosition(new THREE.Vector3()).toArray()).toEqual(
        a.part.getWorldPosition(new THREE.Vector3()).toArray(),
      );
      a.root.updateMatrixWorld(true);
      b.root.updateMatrixWorld(true);
      for (const k of ["gun", "part"] as const)
        expect(Array.from(b[k].matrixWorld.elements)).toEqual(Array.from(a[k].matrixWorld.elements));
      b.bones.forEach((bone, i) =>
        expect(Array.from(bone.matrixWorld.elements)).toEqual(Array.from(a.bones[i].matrixWorld.elements)),
      );
    }
  });

  it("hides only the top bone, so a renderer skips the chain; what was drawn on a bone stays visible", () => {
    const { root, bones, part } = body();
    hideBones(root);
    expect(bones.map((b) => b.visible)).toEqual([false, true, true]);
    let shown = true;
    for (let o: THREE.Object3D | null = part; o; o = o.parent) shown &&= o.visible;
    expect(shown).toBe(true);
  });

  it("gives one holder a bone, and a later thing put on the bone goes on the same one", () => {
    const { root, bones, gun } = body();
    hideBones(root);
    const later = new THREE.Object3D();
    onBone(root, bones[2]).add(later);
    expect(later.parent).toBe(gun.parent);
    expect(root.children.at(-1)).toBe(gun.parent);
  });
});
