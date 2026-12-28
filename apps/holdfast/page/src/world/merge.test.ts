import * as THREE from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { describe, expect, it } from "vitest";
// @ts-expect-error three ships no types for its render list
import RenderList from "three/src/renderers/common/RenderList.js";
import { SunLight } from "three/addons/lights/SunLight.js";
import { castStatic, drawShared, mergeSkinnedCasters, mergeStatic, type Part } from "./merge.ts";
import { CASCADE_ONLY } from "../render/engine.ts";

const box = (m: THREE.Material, x: number, z: number, turns = 0) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 3), m);
  mesh.position.set(x, 1, z);
  mesh.rotation.y = (turns * Math.PI) / 2;
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
};
// Every triangle's corners in world space, rounded and sorted: what the frame draws for these meshes, whatever their order.
const drawn = (scene: THREE.Object3D) => {
  const tris: string[] = [],
    v = new THREE.Vector3();
  scene.updateMatrixWorld(true);
  scene.traverseVisible((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const pos = m.geometry.getAttribute("position"),
      index = m.geometry.getIndex(),
      n = index ? index.count : pos.count;
    for (let i = 0; i < n; i += 3) {
      const corners = [0, 1, 2].map((k) =>
        v
          .fromBufferAttribute(pos, index ? index.getX(i + k) : i + k)
          .applyMatrix4(m.matrixWorld)
          .toArray()
          .map((c) => c.toFixed(4))
          .join(","),
      );
      tris.push(`${(m.material as THREE.Material).uuid} ${corners.join(" ")}`);
    }
  });
  return tris.sort();
};

// The meshes three's renderer draws from `camera`, in its order: its own projection and opaque sort, as Renderer runs them.
const drawOrder = (scene: THREE.Scene, camera: THREE.Camera) => {
  const pipeline = new THREE.StandardDrawingPipeline(),
    list = new RenderList({ getNode: () => ({ setLights() {} }), enabled: true }, scene, camera);
  pipeline.renderer = { sortObjects: true } as THREE.Renderer;
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  pipeline.begin(camera, { frustumArray: null });
  pipeline.beginRenderList(list);
  pipeline.project(scene, camera, 0, list, null as never);
  pipeline.finishRenderList(list);
  list.sort(null, null);
  return (list.opaque as { object: THREE.Mesh }[]).map((item) => item.object);
};

describe("mergeStatic", () => {
  it("draws pieces sharing a material, a place in their order and an area as one mesh, the same triangles in the same places", () => {
    const scene = new THREE.Scene(),
      a = new THREE.MeshStandardMaterial(),
      b = new THREE.MeshStandardMaterial();
    const house = (x: number, z: number) => {
      const g = new THREE.Group().add(box(a, 0, 0), box(b, 2, 0, 1));
      g.position.set(x, 3, z);
      g.rotation.y = Math.PI / 2;
      return g;
    };
    // Two houses in the square (100..200, 0..100), one beyond it, and a b-piece standing first in its own order.
    const roots = [house(150, 5), house(160, 20), house(130, -20), box(b, 140, 30)];
    scene.add(...roots);
    const before = drawn(scene);
    const merged = mergeStatic(scene, roots);
    expect(
      merged.map((m) => [m.material === a ? "a" : "b", m.geometry.getAttribute("position").count / 24, m.renderOrder]),
    ).toEqual([
      ["a", 2, 0],
      ["b", 2, 1],
      ["a", 1, 0],
      ["b", 1, 1],
      ["b", 1, 0],
    ]);
    expect(drawn(scene)).toEqual(before);
    expect(scene.children).toEqual(merged);
    for (const m of merged) expect([m.castShadow, m.receiveShadow]).toEqual([true, true]);
  });

  it("keeps each root's own draw order from wherever the camera stands: a window's glass after its wall", () => {
    const scene = new THREE.Scene(),
      wall = new THREE.MeshStandardMaterial(),
      glass = new THREE.MeshStandardMaterial();
    const piece = (m: THREE.Material, w: number, d: number, x: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, 6, d), m);
      mesh.position.set(x, 3, z);
      return mesh;
    };
    // Two houses with a pane 2 cm proud of the wall and a shed without one: the merged glass and wall have centres apart.
    const house = (x: number, pane: boolean) => {
      const g = new THREE.Group().add(piece(wall, 8, 8, 0, 0));
      if (pane) g.add(piece(glass, 1, 0.02, 0, 4.01));
      g.position.set(x, 0, 10);
      return g;
    };
    const roots = [house(10, true), house(40, true), house(90, false)];
    scene.add(...roots);
    expect(mergeStatic(scene, roots)).toHaveLength(2);
    const camera = new THREE.PerspectiveCamera(74, 16 / 9, 0.02, 30000);
    for (let turn = 0; turn < 16; turn++) {
      const a = (turn / 16) * 2 * Math.PI;
      camera.position.set(50 + 150 * Math.cos(a), 2, 10 + 150 * Math.sin(a));
      camera.lookAt(50, 3, 10);
      expect(
        drawOrder(scene, camera).map((m) => (m.material === wall ? "wall" : "glass")),
        `camera at ${camera.position.toArray().map(Math.round)}`,
      ).toEqual(["wall", "glass"]);
    }
  });

  it("leaves alone what cannot be drawn merged, and keeps shadowless apart from shadowed", () => {
    const scene = new THREE.Scene(),
      a = new THREE.MeshStandardMaterial(),
      glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
    const hidden = box(a, 0, 0),
      plain = [box(a, 1, 0), box(a, 1.5, 0)],
      lit = [box(a, 2, 0), box(a, 2.5, 0)],
      clear = [box(glass, 3, 0), box(glass, 4, 0)];
    const many = new THREE.InstancedMesh(new THREE.BoxGeometry(), a, 2);
    hidden.visible = false;
    for (const m of lit) m.castShadow = false;
    const roots = [hidden, ...plain, ...lit, ...clear, many];
    scene.add(...roots);
    expect(mergeStatic(scene, roots).map((m) => m.castShadow)).toEqual([true, false]);
    expect(scene.children.slice(0, 4)).toEqual([hidden, ...clear, many]);
  });
});

describe("mergeSkinnedCasters", () => {
  /** A box skinned to two bones, bound with `bind` (its geometry laid where that binding puts it on the bones). */
  const part = (skeleton: THREE.Skeleton, material: THREE.Material, bind: THREE.Matrix4, y: number) => {
    const g = new THREE.BoxGeometry(0.2, 0.6, 0.2, 1, 3, 1).translate(0, y, 0),
      n = g.attributes.position.count;
    const index: number[] = [],
      weight: number[] = [];
    for (let i = 0; i < n; i++) {
      const w = Math.min(1, Math.max(0, g.attributes.position.getY(i)));
      index.push(0, 1, 0, 0);
      weight.push(1 - w, w, 0, 0);
    }
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(index, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weight, 4));
    g.applyMatrix4(bind.clone().invert());
    const mesh = new THREE.SkinnedMesh(g, material);
    mesh.castShadow = true;
    mesh.bind(skeleton, bind);
    return mesh;
  };
  /** Every vertex of a skinned mesh where its bones put it, in the world. */
  const posed = (m: THREE.SkinnedMesh) =>
    Array.from({ length: m.geometry.attributes.position.count }, (_, i) =>
      m
        .getVertexPosition(i, new THREE.Vector3())
        .applyMatrix4(m.matrixWorld)
        .toArray()
        .map((x) => Math.round(x * 1e4) / 1e4 + 0),
    );

  it("casts from the same places as the parts did, in any pose, whatever each part was bound with", () => {
    const root = new THREE.Group(),
      hip = new THREE.Bone(),
      knee = new THREE.Bone();
    root.position.set(3, 0, -2);
    root.rotation.y = 0.7;
    knee.position.y = 0.5;
    hip.add(knee);
    root.add(hip);
    root.updateWorldMatrix(true, true);
    const skeleton = new THREE.Skeleton([hip, knee]),
      material = new THREE.MeshStandardNodeMaterial();
    const a = part(skeleton, material, new THREE.Matrix4(), 0.2);
    const b = part(skeleton, material, new THREE.Matrix4().makeRotationZ(0.4).setPosition(0.3, -0.1, 0.2), 0.6);
    root.add(a, b);
    const [caster] = mergeSkinnedCasters(root, 3);
    expect([a.castShadow, b.castShadow, caster.castShadow, caster.layers.mask]).toEqual([false, false, true, 1 << 3]);
    for (const pose of [
      [0, 0, 0],
      [0.9, 0.3, -1.2],
    ]) {
      hip.rotation.set(pose[0], 0, pose[1]);
      knee.rotation.x = pose[2];
      hip.position.x = pose[0];
      root.updateMatrixWorld(true);
      skeleton.update();
      expect(posed(caster)).toEqual([...posed(a), ...posed(b)]);
    }
  });
});

describe("drawShared", () => {
  // A one-sided place (the dock): two painted boxes 30 m apart and a floor that casts no shadow.
  const place = () => {
    const box = (x: number) => {
      const g = new THREE.BoxGeometry(1, 1, 1).toNonIndexed().translate(x, 0.5, 0);
      g.computeBoundingBox();
      return g;
    };
    const paint = new THREE.MeshStandardMaterial(),
      floor = new THREE.MeshStandardMaterial(),
      parts = [box(0), box(30)],
      under = box(15);
    const pieces: [THREE.Material, THREE.BufferGeometry, Part[]][] = [
      [paint, mergeGeometries(parts)!, parts.map((part) => ({ part, box: part.boundingBox!, from: 0 }))],
      [floor, under, []],
    ];
    const scene = new THREE.Scene(),
      views = drawShared(scene, "dock", pieces, new SunLight(), THREE.FrontSide, (m) => m !== floor);
    return {
      views,
      casters: scene.children.filter(
        (o): o is THREE.Mesh => (o as THREE.Mesh).isMesh && !views.includes(o as THREE.Mesh),
      ),
    };
  };

  it("casts a one-sided place by cell, one-sided, and leaves out what does not cast", () => {
    const { views, casters } = place();
    expect(views.map((v) => v.castShadow)).toEqual([false, false]);
    // A mesh a cell for each of the two cascades, drawing nothing until the cascades are fitted.
    expect(casters).toHaveLength(4);
    expect(casters.map((c) => c.geometry.drawRange.count)).toEqual([0, 0, 0, 0]);
    // Together they index the two painted boxes and not the floor.
    const index = casters[0].geometry.getIndex()!,
      x = casters[0].geometry.getAttribute("position");
    expect(index.count).toBe(72);
    expect(new Set(Array.from(index.array, (i) => Math.round(x.getX(i) / 10)))).toEqual(new Set([0, 3]));
    for (const c of casters)
      expect([c.castShadow, (c.material as THREE.Material).side, c.layers.isEnabled(0)]).toEqual([
        true,
        THREE.FrontSide,
        false,
      ]);
    expect([...views, ...casters].map((m) => m.name)).toEqual([
      "dock",
      "dock",
      "dock:cast",
      "dock:cast",
      "dock:cast",
      "dock:cast",
    ]);
  });
});

describe("castStatic", () => {
  it("casts plain merged scenery from one buffer by cell, the same triangles, and leaves a cut-out material casting itself", () => {
    const scene = new THREE.Scene(),
      plain = new THREE.MeshStandardMaterial(),
      cut = new THREE.MeshStandardMaterial({ alphaTest: 0.5 });
    // Two plain boxes 40 m apart and so in cells apart, and a cut-out one between them.
    const roots = [box(plain, 0, 0), box(plain, 40, 0, 1), box(cut, 20, 0)];
    scene.add(...roots);
    const merged = mergeStatic(scene, roots),
      shown = new THREE.Scene().add(...merged.filter((m) => m.material === plain).map((m) => m.clone()));
    castStatic(scene, new SunLight());
    expect(merged.map((m) => [m.material === plain, m.castShadow])).toEqual([
      [true, false],
      [false, true],
    ]);
    const casters = scene.children.filter((o): o is THREE.Mesh => o.name === "static:cast");
    // A mesh a cell for each of the two cascades, one shared index over the plain boxes' corners in the world.
    expect(casters).toHaveLength(4);
    const g = casters[0].geometry,
      index = g.getIndex()!,
      at = g.getAttribute("position"),
      v = new THREE.Vector3();
    const corners = (i: number) =>
      [0, 1, 2]
        .map((k) =>
          v
            .fromBufferAttribute(at, index.getX(i + k))
            .toArray()
            .map((c) => c.toFixed(4))
            .join(","),
        )
        .join(" ");
    const tris = Array.from({ length: index.count / 3 }, (_, t) => `${plain.uuid} ${corners(t * 3)}`).sort();
    expect(tris).toEqual(drawn(shown));
    for (const c of casters)
      expect([c.castShadow, (c.material as THREE.Material).side, c.layers.mask]).toEqual([true, THREE.FrontSide, 0]);
  });
  it("draws a high two-sided piece behind the view when its shadow lands ahead on the level the one-sided scenery stands on", () => {
    const scene = new THREE.Scene(),
      wall = new THREE.MeshStandardMaterial(),
      glass = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
    // A pane 10 to 12 m up, 15 m behind the eye; the only ground-level scenery is a wall far off to the side.
    const pane = box(glass, 0, 15),
      roots = [box(wall, 300, 300), pane];
    pane.position.y = 11;
    scene.add(...roots);
    mergeStatic(scene, roots);
    const sun = new SunLight(),
      view = new THREE.PerspectiveCamera(74, 16 / 9, 0.02, 30000);
    sun.shadow.camera.far = 140;
    castStatic(scene, sun);
    // The sun low behind the eye: the pane's shadow falls 30 to 40 m on, ahead of the view, only if swept down to the wall's feet.
    sun.position.set(0, 0.3, 1);
    view.position.set(0, 1.7, 0);
    view.updateMatrixWorld();
    sun.updateMatrixWorld();
    sun.shadow.updateMatrices(sun, view);
    const panes = scene.children.filter(
      (o): o is THREE.Mesh =>
        o.name === "static:cast" && ((o as THREE.Mesh).material as THREE.Material).side === THREE.DoubleSide,
    );
    const drawn = panes.filter(
      (c) => c.geometry.drawRange.count > 0 && [0, 1].some((i) => c.layers.isEnabled(CASCADE_ONLY + i)),
    );
    expect(drawn.map((c) => c.geometry.drawRange.count)).toEqual([36]);
  });
});
