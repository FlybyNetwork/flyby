import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import * as THREE from "three/webgpu";
import { modelViewMatrix, modelWorldMatrix, positionLocal, positionPrevious, uniform, vec4 } from "three/tsl";
import { motion } from "./velocity.ts";
import { heldOff, kept, reflected } from "./engine.ts";

type N = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const ids = (n: N, seen = new Set<number>()): Set<number> => {
  if (seen.has(n.id)) return seen;
  seen.add(n.id);
  for (const c of n.getChildren()) ids(c, seen);
  return seen;
};

// A one-bone body under a parent that carries it, as the camera carries the first-person arms.
function body() {
  const carrier = new THREE.Group(),
    bone = new THREE.Bone();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([0.1, 0.2, -0.3], 3));
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute([0, 0, 0, 0], 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute([1, 0, 0, 0], 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicNodeMaterial());
  mesh.add(bone);
  carrier.add(mesh);
  carrier.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton([bone]));
  return { carrier, bone, mesh };
}

test("a carried skinned body's previous position: last frame's bones taken through its current world matrix", () => {
  const { carrier, bone, mesh } = body();
  const p = new THREE.Vector3(0.1, 0.2, -0.3),
    world = () => mesh.applyBoneTransform(0, p.clone()).applyMatrix4(mesh.matrixWorld);
  mesh.skeleton.update();
  const was = world(),
    previousBones = new THREE.Matrix4().fromArray(mesh.skeleton.boneMatrices!),
    previousWorld = mesh.matrixWorld.clone();
  // The next frame: the carrier moves and turns, and the bone bends.
  carrier.position.set(1, 0.2, -2);
  carrier.rotation.set(0.1, 0.7, 0);
  bone.rotation.set(0.3, 0, 0.2);
  carrier.updateMatrixWorld(true);
  mesh.skeleton.update();
  // What the skinning gives as the previous position: in the mesh's frame as it is now (attached: bindMatrixInverse follows it).
  const skinned = p
    .clone()
    .applyMatrix4(mesh.bindMatrix)
    .applyMatrix4(previousBones)
    .applyMatrix4(mesh.bindMatrixInverse);
  expect(skinned.clone().applyMatrix4(mesh.matrixWorld).distanceTo(was)).toBeLessThan(1e-6);
  expect(skinned.clone().applyMatrix4(previousWorld).distanceTo(was)).toBeGreaterThan(0.5);
  // And the motion node takes that matrix for an attached skinned mesh, last frame's for anything else.
  const then = (o: THREE.Object3D) => ids(motion.setup({ object: o } as N));
  const previous = (motion as N).previousModelWorldMatrix.id,
    current = (modelWorldMatrix as N).id;
  expect(then(mesh).has(current) && !then(mesh).has(previous)).toBe(true);
  const plain = new THREE.Mesh(),
    detached = body().mesh;
  detached.bindMode = THREE.DetachedBindMode;
  for (const o of [plain, detached]) expect(then(o).has(previous) && !then(o).has(current), o.type).toBe(true);
});

test("what a material moves its vertices by on the way to the screen counts in the motion, this frame and the last", () => {
  const { mesh } = body(),
    now = vec4(0.1, 0, 0, 0),
    was = vec4(0.2, 0, 0, 0);
  const has = (n: N) => ids(motion.setup({ object: mesh } as N)).has(n.id);
  expect(has(now) || has(was)).toBe(false);
  mesh.userData.drawnShift = { now, was };
  expect(has(now) && has(was)).toBe(true);
});

test("what is drawn for the first time says so in the motion target's w, and the frame blend takes no history there", () => {
  const { mesh } = body(),
    fresh = uniform(-1),
    vel = vec4(0, 0, 0, fresh),
    has = (n: N) => ids(motion.setup({ object: mesh } as N)).has(n.id);
  expect(has(fresh)).toBe(false);
  mesh.userData.drawnNew = fresh;
  expect(has(fresh)).toBe(true);
  expect(ids(kept(vel)).has(fresh.id)).toBe(true);
  expect(readFileSync(new URL("./engine.ts", import.meta.url), "utf8")).toMatch(
    /traa\(hazed, drawn, vel, camera, kept\(/,
  );
});

// Worked out on the CPU, `given` standing in for what the graphics card holds. Points and directions are Vector4s.
const work = (n: N, given: Map<N, N>): N => {
  if (given.has(n)) return given.get(n);
  if (n.isUniformNode || n.isConstNode) return n.value;
  if (n.isSplitNode) {
    const v = work(n.node, given),
      c = [...n.components].map((k: string) => v.getComponent("xyzw".indexOf(k)));
    return c.length > 1 ? new THREE.Vector4(c[0], c[1], c[2] ?? 1, c[3] ?? 1) : c[0];
  }
  if (n.type === "JoinNode") {
    const c = n.nodes.flatMap((m: N) => {
      const v = work(m, given);
      return typeof v === "number" ? [v] : v.toArray().slice(0, 2);
    });
    return new THREE.Vector4(...c);
  }
  if (n.type === "ConditionalNode" || n.isConditionalNode)
    return work(work(n.condNode, given) ? n.ifNode : n.elseNode, given);
  if (n.isOperatorNode) {
    const a = work(n.aNode, given),
      b = work(n.bNode, given);
    if (n.op === "<") return a < b;
    if (a.isMatrix4) return b.isMatrix4 ? a.clone().multiply(b) : new THREE.Vector4(b.x, b.y, b.z, 1).applyMatrix4(a);
    if (typeof a === "number" && typeof b === "number")
      return ({ "*": a * b, "/": a / b, "-": a - b, "+": a + b } as Record<string, number>)[n.op];
    const v = typeof b === "number" ? new THREE.Vector4(b, b, b, b) : b;
    return new THREE.Vector4(
      ...a
        .toArray()
        .map(
          (x: number, i: number) =>
            (
              ({ "/": x / v.getComponent(i), "-": x - v.getComponent(i), "+": x + v.getComponent(i) }) as Record<
                string,
                number
              >
            )[n.op],
        ),
    );
  }
  if (n.node) return work(n.node, given);
  throw new Error(`unexpected ${n.type}`);
};

test("a mark in its first frame leaves the wall's motion under it, whatever its place in the pool held before", () => {
  const camera = new THREE.PerspectiveCamera(80, 1.6, 0.1, 100),
    wall = new THREE.Mesh(),
    marks = new THREE.Mesh(),
    fresh = uniform(-1),
    m = motion as N;
  camera.updateMatrixWorld();
  marks.userData.drawnNew = fresh;
  for (const o of [wall, marks]) motion.update({ frameId: 10, camera, object: o } as N);
  camera.position.set(0.05, 0.02, 0);
  camera.rotation.y = 0.03;
  camera.updateMatrixWorld();
  for (const o of [wall, marks]) motion.update({ frameId: 11, camera, object: o } as N);
  const at = new THREE.Vector3(0.2, 0.1, -2);
  const seen = (o: THREE.Object3D, was: THREE.Vector3) => {
    motion.update({ frameId: 11, camera, object: o } as N);
    return work(
      motion.setup({ object: o } as N),
      new Map<N, N>([
        [positionLocal, at],
        [positionPrevious, was],
        [modelViewMatrix, camera.matrixWorldInverse],
        [m.currentProjectionMatrix, camera.projectionMatrix],
        [m.previousProjectionMatrix, camera.projectionMatrix],
      ]),
    ) as THREE.Vector4;
  };
  const under = seen(wall, at),
    mark = seen(marks, new THREE.Vector3(3, -900, 1));
  expect(Math.hypot(under.x, under.y)).toBeGreaterThan(0.01);
  expect(mark.w).toBe(-1);
  // As the motion target blends: by the source's alpha, here -1, over what is there.
  const left = (["x", "y"] as const).map((k) => mark[k] * mark.w + under[k] * (1 - mark.w));
  expect(left[0]).toBeCloseTo(under.x, 6);
  expect(left[1]).toBeCloseTo(under.y, 6);
  // A frame on it moves by its own place, as anything else.
  fresh.value = 0;
  expect(seen(marks, at).x).toBeCloseTo(under.x, 6);
  expect(seen(marks, new THREE.Vector3(0.3, 0.1, -2)).x).not.toBeCloseTo(under.x, 3);
});

test("the motion target carries 1 in z on anything under a first-person root, 0 elsewhere", () => {
  const camera = new THREE.PerspectiveCamera(),
    root = new THREE.Group(),
    gun = new THREE.Mesh(),
    ground = new THREE.Mesh();
  root.add(new THREE.Group().add(gun));
  root.userData.firstPerson = true;
  const out: N = motion.setup({ object: gun } as N);
  expect(out.nodes).toHaveLength(3);
  const z = () => out.nodes[1].value;
  motion.update({ frameId: 1, camera, object: gun } as N);
  expect(z()).toBe(1);
  motion.update({ frameId: 2, camera, object: ground } as N);
  expect(z()).toBe(0);
});

test("reflections are kept off what the motion target flags first person, and tinted by the surface they lie on", () => {
  const v = (z: number): N => uniform(new THREE.Vector4(0.02, -0.01, z, 0));
  const evaluate = (n: N): number => {
    if (n.isUniformNode || n.isConstNode) return n.value;
    if (n.isSplitNode) return n.node.value.getComponent("xyzw".indexOf(n.components));
    const [a, b] = [n.aNode, n.bNode].map((x) => x && evaluate(x));
    if (n.isOperatorNode) return ({ "*": a * b, "-": a - b } as Record<string, number>)[n.op];
    if (n.isMathNode && n.method === "oneMinus") return 1 - a;
    throw new Error(`unexpected ${n.type}`);
  };
  expect(evaluate(heldOff(uniform(0.8), v(1)))).toBe(0);
  expect(evaluate(heldOff(uniform(0.8), v(0)))).toBeCloseTo(0.8, 6);
  // The pass weights a reflection by metalness alone: bright ground in a dark metal gun comes back at full strength.
  // Taken by the surface's own base colour, a dark metal reflects a dark copy and a bright one keeps its shine.
  expect(evaluate(reflected(uniform(0.8), uniform(0.05), v(0)))).toBeCloseTo(0.04, 6);
  expect(evaluate(reflected(uniform(0.8), uniform(0.9), v(0)))).toBeCloseTo(0.72, 6);
  expect(evaluate(reflected(uniform(0.8), uniform(0.9), v(1)))).toBe(0);
});
