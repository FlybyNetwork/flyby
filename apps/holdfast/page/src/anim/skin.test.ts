import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { trimSkins } from "./skin.ts";

describe("trimSkins", () => {
  it("drops unweighted bones and skins every vertex to the same place", () => {
    const bones = [0, 1, 2, 3].map((i) => {
      const b = new THREE.Bone();
      b.name = `b${i}`;
      b.position.set(i * 0.3, 0.1 * i, 0);
      return b;
    });
    for (let i = 1; i < bones.length; i++) bones[i - 1].add(bones[i]);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    // Bone 2 is named under a zero weight only; bone 0 has no weight anywhere.
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute([1, 2, 0, 0, 3, 1, 0, 0, 1, 2, 0, 0], 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute([1, 0, 0, 0, 0.25, 0.75, 0, 0, 1, 0, 0, 0], 4));
    const mesh = new THREE.SkinnedMesh(g, new THREE.MeshBasicMaterial()),
      root = new THREE.Group();
    root.add(bones[0], mesh);
    root.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(bones));
    bones[1].quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.7);
    bones[3].position.y += 0.2;
    root.updateMatrixWorld(true);
    const skinned = () => {
      mesh.skeleton.update();
      return [0, 1, 2].map((i) => mesh.applyBoneTransform(i, new THREE.Vector3()).toArray());
    };
    const before = skinned();
    trimSkins(root);
    expect(mesh.skeleton.bones.map((b) => b.name)).toEqual(["b1", "b3"]);
    expect(skinned()).toEqual(before);
  });
});

describe("dropIdleBones", () => {
  it("takes out bones that carry no skin and have none under them that does, with their tracks, and keeps the rest", async () => {
    const { dropIdleBones } = await import("./skin.ts");
    const names = ["pelvis", "spine", "hand", "ik_root", "ik_hand", "twist", "holder"],
      bones = names.map((n) => Object.assign(new THREE.Bone(), { name: n }));
    const [pelvis, spine, hand, ikRoot, ikHand, twist, holder] = bones;
    pelvis.add(spine, ikRoot, holder);
    spine.add(hand, twist);
    ikRoot.add(ikHand);
    // The skin is on pelvis and hand only: spine stays as the way to hand, holder for what hangs on it.
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute([0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
    const mesh = new THREE.SkinnedMesh(g, new THREE.MeshBasicMaterial()),
      root = new THREE.Group();
    root.add(pelvis, mesh);
    mesh.bind(new THREE.Skeleton([pelvis, hand]));
    holder.add(new THREE.Mesh());
    const track = (n: string) => new THREE.QuaternionKeyframeTrack(`${n}.quaternion`, [0], [0, 0, 0, 1]);
    const clips = new Map([
      ["a", new THREE.AnimationClip("a", 1, names.map(track))],
      ["b", new THREE.AnimationClip("b", 1, [track("pelvis")])],
    ]);
    const kept = dropIdleBones(root, clips),
      left: string[] = [];
    root.traverse((o) => {
      if ((o as THREE.Bone).isBone) left.push(o.name);
    });
    expect(left.sort()).toEqual(["hand", "holder", "pelvis", "spine"]);
    expect(
      kept
        .get("a")!
        .tracks.map((t) => t.name)
        .sort(),
    ).toEqual(["hand.quaternion", "holder.quaternion", "pelvis.quaternion", "spine.quaternion"]);
    expect(kept.get("b")).toBe(clips.get("b"));
    expect(clips.get("a")!.tracks.length).toBe(7);
  });

  it("keeps a bone named to it though nothing is skinned to it, with the way to it", async () => {
    const { dropIdleBones } = await import("./skin.ts");
    const [pelvis, ikRoot, ikHand, twist] = ["pelvis", "ik_root", "ik_hand", "twist"].map((n) =>
      Object.assign(new THREE.Bone(), { name: n }),
    );
    pelvis.add(ikRoot, twist);
    ikRoot.add(ikHand);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Array(12).fill(0), 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
    const mesh = new THREE.SkinnedMesh(g, new THREE.MeshBasicMaterial()),
      root = new THREE.Group();
    root.add(pelvis, mesh);
    mesh.bind(new THREE.Skeleton([pelvis]));
    dropIdleBones(root, new Map(), ["ik_hand"]);
    const left: string[] = [];
    root.traverse((o) => {
      if ((o as THREE.Bone).isBone) left.push(o.name);
    });
    expect(left.sort()).toEqual(["ik_hand", "ik_root", "pelvis"]);
  });
});
