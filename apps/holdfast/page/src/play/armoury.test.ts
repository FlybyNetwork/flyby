import * as THREE from "three/webgpu";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import { describe, expect, it, vi } from "vitest";
import { fitTo, loadArmoury, loadPlayArmoury, fitted, reloadMove, seenAs } from "./armoury.ts";

describe("selected player models", () => {
  it("the body and others carry the warden's own look as the third-person rifle, other looks as they are", () => {
    expect(seenAs("warden", "m4a1")).toBe("infima_rifle");
    expect(seenAs("warden", "test/m4")).toBe("test/m4");
    expect(seenAs(undefined, "m4a1")).toBe("m4a1");
  });
  it("a third-person model whose file did not load leaves the weapon its own model", () => {
    expect(seenAs("warden", "m4a1", undefined, new Set(["infima_rifle"]))).toBe("m4a1");
  });
  it("a loaded gun loses the spare parts its build marked hidden, and keeps the rest", () => {
    const gun = new THREE.Group(),
      worn = new THREE.Mesh(),
      spare = new THREE.Mesh(),
      inner = new THREE.Mesh();
    worn.name = "handguard_default";
    spare.name = "handguard_short";
    spare.userData.hidden = true;
    inner.name = "bolt";
    spare.add(inner);
    gun.add(worn, spare);
    const names: string[] = [];
    fitted(gun).traverse((o) => names.push(o.name));
    expect(names).toEqual(["", "handguard_default"]);
  });
});

it("moves only the magazine through the reload and restores its seated pose", () => {
  const body = new THREE.Group(),
    mag = new THREE.Group();
  body.add(mag);
  mag.position.set(0, -2, 0);
  const sockets = {
    muzzle: body,
    aim: body,
    fore: null,
    slide: null,
    mags: [{ part: mag, rest: mag.position.clone() }],
  };
  for (const progress of [-1, 0.1, 0.22, 0.4, 0.9, -1]) {
    const working = reloadMove(sockets, progress);
    expect(working).toBe(progress > 0.08 && progress < 0.74);
    expect(body.visible).toBe(true);
    expect(mag.visible).toBe(progress !== 0.4);
    expect(mag.position.y).toBeCloseTo(progress === 0.4 ? -2.2 : progress === 0.22 ? -2.1 : -2);
  }
});

describe("the red dot on the gun", () => {
  it("refuses a sight with nothing under it rather than let it float", () => {
    const aim = new THREE.Group(),
      model = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.02));
    new THREE.Group().add(aim);
    expect(() => fitTo(aim, { dot: true, dotModel: model })).toThrow("Preview has no supporting surface");
    expect(aim.getObjectByName("fit:dot")).toBeUndefined();
    expect(model.parent).toBeNull();
  });
  it("sits on the skin where it is now after a hidden rig is moved before its next draw", () => {
    const plane = new THREE.PlaneGeometry(0.2, 0.2).rotateX(-Math.PI / 2);
    plane.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(16), 4));
    plane.setAttribute(
      "skinWeight",
      new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4),
    );
    const mesh = new THREE.SkinnedMesh(plane, new THREE.MeshBasicMaterial());
    const bone = new THREE.Bone(),
      aim = new THREE.Group();
    const root = new THREE.Group().add(mesh);
    mesh.add(bone);
    bone.add(aim);
    mesh.bind(new THREE.Skeleton([bone]));
    root.updateMatrixWorld(true);
    mesh.computeBoundingSphere();
    root.position.set(2, 3, 4);
    bone.position.x = 0.7;
    const dotModel = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.02));
    const eye = fitTo(aim, { dotModel, dot: true }, root);
    expect(eye.position.y).toBeCloseTo(0.01, 6);
  });
  it("is made hidden before it is asked for, shown and swapped in place, its shared model untouched", () => {
    const aim = new THREE.Group();
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
    const root = new THREE.Group().add(aim, plane);
    root.position.set(0.3, 0.4, 1.2);
    root.rotation.set(0.3, 0.4, -0.8);
    const shell = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.02));
    const fit = { dotModel: shell, dot: false };
    expect(fitTo(aim, fit)).toBe(aim);
    const dot = aim.getObjectByName("fit:dot")!;
    expect(dot.visible).toBe(false);
    expect(dot.getObjectByName("fit:preview")).not.toBe(shell);
    expect(shell.parent).toBe(null);
    fit.dot = true;
    expect(fitTo(aim, fit).position.y).toBeCloseTo(0.01);
    expect(dot.visible).toBe(true);
    expect(aim.getObjectByName("fit:dot")).toBe(dot);
    expect(() => fitTo(aim, { dot: true })).toThrow("Missing selected dot artwork");
    expect(aim.getObjectByName("fit:dot")).toBe(dot);
    fitTo(aim, { dot: false });
    expect(dot.visible).toBe(false);
    const other = shell.clone();
    fitTo(aim, { dot: true, dotModel: other });
    expect(aim.getObjectByName("fit:dot")?.userData.source).toBe(other.uuid);
    expect(dot.parent).toBeNull();
    expect(aim.children.filter((o) => o.name === "fit:eye")).toHaveLength(1);
  });
});

describe("a gun in the hands", () => {
  it("receives the world's shadows on every part, its sight too, and leaves the loaded models as they were", async () => {
    const model = new THREE.Group();
    const shape = new THREE.BoxGeometry(0.04, 0.04, 0.2),
      material = new THREE.MeshStandardMaterial();
    const shell = new THREE.Mesh(shape, material),
      detail = new THREE.Mesh(shape, material);
    const muzzle = new THREE.Group(),
      aim = new THREE.Group();
    muzzle.name = "muzzle";
    aim.name = "aim";
    model.add(shell, detail, muzzle, aim);
    const mock = vi.spyOn(GLTFLoader.prototype, "loadAsync").mockResolvedValue({ scene: model } as GLTF);
    try {
      const library = await loadArmoury(["m4a1"]),
        dotModel = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.02), material);
      const own = new THREE.Group(),
        other = new THREE.Group();
      const parts = (root: THREE.Group) => {
        const all: THREE.Object3D[] = [];
        root.traverseVisible((o) => {
          if ((o as THREE.Mesh).isMesh) all.push(o);
        });
        expect(all.every((o) => o.receiveShadow)).toBe(true);
        return all.length;
      };
      library.show(own, "m4a1");
      library.showOther(other, "m4a1");
      expect([parts(own), parts(other)]).toEqual([2, 2]);
      // The sight and its mark.
      library.show(own, "m4a1", { dot: true, dotModel });
      expect(parts(own)).toBe(4);
      expect([shell.receiveShadow, dotModel.receiveShadow]).toEqual([false, false]);
    } finally {
      mock.mockRestore();
    }
  });
});

describe("shared artwork loading", () => {
  it("propagates an artwork failure even when prop loading succeeds", async () => {
    const mock = vi.spyOn(GLTFLoader.prototype, "loadAsync").mockRejectedValue(new Error("Missing display"));
    try {
      await expect(loadPlayArmoury([])).rejects.toThrow("Missing display");
    } finally {
      mock.mockRestore();
    }
  });
});
