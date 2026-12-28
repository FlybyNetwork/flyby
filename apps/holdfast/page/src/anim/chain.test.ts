import { describe, expect, it } from "vitest";
import * as THREE from "three/webgpu";
import { quickChains } from "./chain.ts";

function body() {
  const scene = new THREE.Scene(),
    root = new THREE.Group(),
    bones = Array.from({ length: 6 }, () => new THREE.Bone());
  scene.add(root);
  root.add(bones[0]);
  for (let i = 1; i < 5; i++) bones[i - 1].add(bones[i]);
  bones[1].add(bones[5]);
  return { scene, root, bones };
}
// A small fixed random walk over places, turns and sizes, the same for both bodies.
function shake(all: THREE.Object3D[], step: number) {
  let seed = step * 7919 + 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  for (const [i, o] of all.entries()) {
    if ((i + step) % 3 === 0) o.quaternion.setFromEuler(new THREE.Euler(rnd(), rnd(), rnd()));
    if ((i + step) % 4 === 0) o.position.set(rnd(), rnd(), rnd());
    if ((i + step) % 11 === 0) o.scale.setScalar(1 + 0.2 * rnd());
  }
}

describe("quickChains", () => {
  it("gives the same world matrices, to the bit, as recomputing each chain, across changes anywhere in it", () => {
    const a = body(),
      b = body();
    quickChains(b.root);
    for (let step = 0; step < 200; step++) {
      shake([a.scene, a.root, ...a.bones], step);
      shake([b.scene, b.root, ...b.bones], step);
      // Reads in an order that leaves some bones stale between changes, and some read twice.
      for (const i of [4, 5, 4, (step * 3) % 6, 2]) {
        a.bones[i].updateWorldMatrix(true, false);
        b.bones[i].updateWorldMatrix(true, false);
        expect(b.bones[i].matrixWorld.elements).toEqual(a.bones[i].matrixWorld.elements);
        expect(b.bones[i].getWorldPosition(new THREE.Vector3())).toEqual(
          a.bones[i].getWorldPosition(new THREE.Vector3()),
        );
      }
      if (step % 5 === 0) {
        a.scene.updateMatrixWorld();
        b.scene.updateMatrixWorld();
      }
    }
  });

  it("is right when a bone is moved, the scene is brought up to date, and the bone is put back", () => {
    const a = body(),
      b = body();
    quickChains(b.root);
    for (const { scene, bones } of [a, b]) {
      bones[2].quaternion.setFromEuler(new THREE.Euler(0.3, 0.1, 0));
      bones[4].updateWorldMatrix(true, false);
      const was = bones[2].quaternion.clone();
      bones[2].quaternion.setFromEuler(new THREE.Euler(1, 0.5, 0.2));
      scene.updateMatrixWorld();
      bones[2].quaternion.copy(was);
      bones[4].updateWorldMatrix(true, false);
    }
    expect(b.bones[4].matrixWorld.elements).toEqual(a.bones[4].matrixWorld.elements);
  });

  it("sees the root moved and brought up to date alone", () => {
    for (const alone of [
      (o: THREE.Object3D) => o.updateWorldMatrix(false, false),
      (o: THREE.Object3D) => o.updateMatrix(),
    ]) {
      const a = body(),
        b = body();
      quickChains(b.root);
      for (const { root, bones } of [a, b]) {
        bones[4].updateWorldMatrix(true, false);
        root.position.x = 5;
        alone(root);
        bones[4].updateWorldMatrix(true, false);
      }
      expect(b.bones[4].matrixWorld.elements).toEqual(a.bones[4].matrixWorld.elements);
      expect(b.root.matrixWorld.elements).toEqual(a.root.matrixWorld.elements);
    }
  });

  it("redoes nothing when nothing moved, and one bone when one moved", () => {
    const { bones, root } = body();
    quickChains(root);
    bones[4].updateWorldMatrix(true, false);
    let made = 0;
    for (const bone of bones) {
      const f = bone.matrixWorld.multiplyMatrices.bind(bone.matrixWorld);
      bone.matrixWorld.multiplyMatrices = (x, y) => {
        made++;
        return f(x, y);
      };
    }
    bones[4].updateWorldMatrix(true, false);
    expect(made).toBe(0);
    bones[3].position.x += 0.1;
    bones[4].updateWorldMatrix(true, false);
    expect(made).toBe(2);
  });
});
