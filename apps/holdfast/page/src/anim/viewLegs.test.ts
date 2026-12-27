import { describe, it, expect } from "vitest";
import * as T from "three/webgpu";
import { positionGeometry, positionWorld } from "three/tsl";
import { legPalette, viewLegs } from "./viewLegs.ts";

const KNEE = 0.5,
  WAIST = [
    [0.2, 1, 0],
    [-0.2, 1, 0],
    [0, 1, 0.16],
    [0, 1, -0.11],
  ];
function rig() {
  const bone = (name: string) => Object.assign(new T.Bone(), { name });
  const actor = new T.Group(),
    body = new T.SkinnedMesh();
  body.name = "ArberrySlim";
  const foot = bone("foot_l"),
    ankle = bone("ankle_l"),
    calf = bone("calf_l"),
    pelvis = bone("pelvis");
  actor.add(body, foot, ankle, calf, pelvis);
  body.bind(new T.Skeleton([foot, ankle, calf, pelvis]), new T.Matrix4());
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute([0, 0.12, 0.05, 0, KNEE, 0.08, ...WAIST.flat()], 3));
  geo.setAttribute(
    "skinIndex",
    new T.Uint8BufferAttribute([1, 0, 2, 2, 3, 0, 0, 0, ...WAIST.flatMap(() => [4, 0, 0, 0])], 4),
  );
  geo.setAttribute(
    "skinWeight",
    new T.Float32BufferAttribute([0.75, 0.25, 0, 0, 1, 0, 0, 0, ...WAIST.flatMap(() => [1, 0, 0, 0])], 4),
  );
  const art = new T.SkinnedMesh(geo, new T.MeshStandardMaterial());
  art.name = "ArberryLegs";
  art.bind(
    new T.Skeleton([bone("ankle_l"), bone("foot_l"), bone("unused"), bone("calf_l"), bone("pelvis")]),
    new T.Matrix4(),
  );
  return { actor, body, art, foot, ankle, calf, pelvis };
}
/** A node's value at one vertex, as its shader works it out. */
function at(n: any, known: Map<unknown, number[]>): number[] {
  // eslint-disable-line @typescript-eslint/no-explicit-any
  if (known.has(n)) return known.get(n)!;
  if (n.isVarNode || n.type === "ConvertNode") return at(n.node, known);
  if (n.isUniformNode || n.isConstNode || n.type === "ConstNode")
    return typeof n.value === "number" ? [n.value] : n.value.toArray();
  if (n.nodes) return n.nodes.flatMap((o: unknown) => at(o, known));
  if (n.components) {
    const v = at(n.node, known);
    return [...n.components].map((c: string) => v["xyzw".indexOf(c)]);
  }
  const args = [n.aNode, n.bNode, n.cNode].filter(Boolean).map((o) => at(o, known));
  const each = (f: (...v: number[]) => number) =>
    Array.from({ length: Math.max(...args.map((a) => a.length)) }, (_, i) =>
      f(...args.map((a) => a[a.length === 1 ? 0 : i])),
    );
  switch (n.op ?? n.method) {
    case "+":
      return each((a, b) => a + b);
    case "-":
      return each((a, b) => a - b);
    case "*":
      return each((a, b) => a * b);
    case "/":
      return each((a, b) => a / b);
    case "clamp":
      return each((a, b, c) => Math.min(Math.max(a, b), c));
  }
  throw Error(`Unknown node ${n.type} ${n.op ?? n.method ?? ""}`);
}
/** Where a vertex is drawn: where its bones put it, then the shader's own shift. */
function drawn(mesh: T.SkinnedMesh, i: number) {
  const world = mesh.getVertexPosition(i, new T.Vector3()).applyMatrix4(mesh.matrixWorld);
  const rest = new T.Vector3().fromBufferAttribute(mesh.geometry.getAttribute("position"), i);
  const [x, y, z] = at(
    mesh.userData.drawnShift.now,
    new Map<unknown, number[]>([
      [positionGeometry, rest.toArray()],
      [positionWorld, world.toArray()],
    ]),
  );
  return { body: world, drawn: world.clone().add(new T.Vector3(x, y, z)) };
}
describe("first-person leg surface", () => {
  it("remaps only the local surface and rejects missing weighted joints", () => {
    const { body, art } = rig();
    expect([...legPalette(body.skeleton, art).array].slice(0, 4)).toEqual([0, 1, 0, 0]);
    expect([...art.geometry.attributes.skinIndex.array].slice(0, 4)).toEqual([1, 0, 2, 2]);
    art.geometry.attributes.skinWeight.setZ(0, 0.001);
    expect(() => legPalette(body.skeleton, art)).toThrow(/unused/);
  });
  it("keeps the same boot on the same bones through camera changes without casting twice", () => {
    const { actor, body, art, foot, ankle } = rig();
    const legs = viewLegs(actor, art),
      camera = new T.PerspectiveCamera();
    const scene = new T.Scene();
    scene.add(actor, legs.mesh);
    expect(legs.mesh.visible).toBe(false);
    expect(legs.mesh.skeleton).toBe(body.skeleton);
    expect(legs.mesh.castShadow).toBe(false);
    foot.position.set(0, 0.08, 0.4);
    ankle.position.set(0, 0.1, 0.2);
    for (const yaw of [0, 1, Math.PI, -1]) {
      actor.position.set(2, -3, 7);
      actor.rotation.y = yaw;
      camera.rotation.set(-1.49, yaw, 0, "YXZ");
      scene.updateMatrixWorld(true);
      const expected = actor.localToWorld(new T.Vector3(0, 0.205, 0.4));
      const before = foot.matrixWorld.clone();
      legs.show(camera, camera.fov);
      const actual = legs.mesh.getVertexPosition(0, new T.Vector3()).applyMatrix4(legs.mesh.matrixWorld);
      expect(actual.distanceTo(expected)).toBeLessThan(1e-6);
      legs.hide();
      expect(legs.mesh.visible).toBe(false);
      expect(foot.matrixWorld.equals(before)).toBe(true);
    }
    body.bind(new T.Skeleton([ankle, foot]));
    expect(() => legs.show(camera, camera.fov)).toThrow(/palette/);
    legs.dispose();
    expect(legs.mesh.parent).toBe(null);
  });
  it("draws a raised knee where the body has it over the boot, and no higher a knee any further back", () => {
    const { actor, art, foot, ankle, calf } = rig(),
      legs = viewLegs(actor, art);
    const camera = new T.PerspectiveCamera(74),
      scene = new T.Scene();
    scene.add(actor, legs.mesh);
    camera.position.set(0, 1.65, 0.1);
    camera.rotation.set(-1.5, Math.PI, 0, "YXZ");
    const kneeAt = (up: number, out: number) => {
      for (const b of [foot, ankle, calf]) b.position.set(0, up, out);
      calf.position.z += 0.2;
      scene.updateMatrixWorld(true);
      legs.show(camera, camera.fov);
      return { boot: drawn(legs.mesh, 0), knee: drawn(legs.mesh, 1) };
    };
    const back = (v: { body: T.Vector3; drawn: T.Vector3 }) => v.body.z - v.drawn.z;
    const low = kneeAt(0, 0),
      high = kneeAt(0.5, 0.3);
    expect(back(low.knee)).toBeGreaterThan(0.02);
    expect(back(high.knee)).toBeCloseTo(back(low.knee), 6);
    expect(back(high.boot)).toBeCloseTo(0, 6);
    expect(high.knee.drawn.z, "knee ahead of the boot, as the body has it").toBeGreaterThan(high.boot.drawn.z);
  });
  it("keeps the open waist below the picture, hips low or carried forward, at every field of view", () => {
    const { actor, art, pelvis } = rig(),
      legs = viewLegs(actor, art),
      scene = new T.Scene();
    scene.add(actor, legs.mesh);
    for (const fov of [60, 74, 90])
      for (const [y, z] of [
        [0, 0],
        [-0.5, 0.1],
        [-0.7, 0.4],
        [0.1, 0.5],
      ]) {
        const camera = new T.PerspectiveCamera(fov);
        camera.position.set(0, 1.65 + Math.min(y, 0), 0.1);
        camera.rotation.set(-1.5, Math.PI, 0, "YXZ");
        pelvis.position.set(0, y, z);
        scene.updateMatrixWorld(true);
        camera.updateMatrixWorld(true);
        legs.show(camera, camera.fov);
        for (let i = 2; i < 2 + WAIST.length; i++) {
          const p = drawn(legs.mesh, i).drawn.applyMatrix4(camera.matrixWorldInverse);
          expect(p.y / -p.z, `fov ${fov}, hips ${y},${z}`).toBeLessThan(-Math.tan(T.MathUtils.degToRad(fov / 2)));
        }
      }
  });
  it("keeps the waist below the picture and no further back than that takes, however the view tips", () => {
    const { actor, art } = rig(),
      legs = viewLegs(actor, art),
      scene = new T.Scene();
    scene.add(actor, legs.mesh);
    for (const fov of [60, 74, 90]) {
      const over = (pitch: number) => {
        const camera = new T.PerspectiveCamera(fov);
        camera.position.set(0, 1.65, 0.1);
        camera.rotation.set(pitch, Math.PI, 0, "YXZ");
        scene.updateMatrixWorld(true);
        camera.updateMatrixWorld(true);
        legs.show(camera, fov);
        return Math.max(
          ...WAIST.map((_, i) => {
            const p = drawn(legs.mesh, i + 2).drawn.applyMatrix4(camera.matrixWorldInverse);
            return p.y - p.z * Math.tan(T.MathUtils.degToRad(fov / 2));
          }),
        );
      };
      for (const pitch of [-1.5, -1.3, -1, -0.5, 0]) expect(over(pitch), `fov ${fov}, pitch ${pitch}`).toBeLessThan(0);
      expect(over(-1.5), `fov ${fov}: 10 cm at most`).toBeGreaterThan(-0.1);
    }
  });
  it("holds the legs still while aiming narrows the view", () => {
    const { actor, art } = rig(),
      legs = viewLegs(actor, art),
      scene = new T.Scene();
    scene.add(actor, legs.mesh);
    const waist = (fov: number) => {
      const camera = new T.PerspectiveCamera(fov);
      camera.position.set(0, 1.65, 0.1);
      camera.rotation.set(-1.5, Math.PI, 0, "YXZ");
      scene.updateMatrixWorld(true);
      legs.show(camera, 74);
      return drawn(legs.mesh, 2).drawn;
    };
    expect(waist(74).distanceTo(waist(50))).toBeLessThan(1e-6);
  });
  // The default view, and the widest setting with a boot a full stride ahead.
  for (const [fov, ahead] of [
    [74, 0.35],
    [87, 0.8],
  ])
    it(`are not drawn on a climb, then come in from below the picture once the body has settled, fov ${fov}`, () => {
      const { actor, art, foot, ankle } = rig(),
        legs = viewLegs(actor, art),
        scene = new T.Scene(),
        camera = new T.PerspectiveCamera(fov);
      scene.add(actor, legs.mesh);
      for (const b of [foot, ankle]) b.position.set(0, 0, ahead);
      camera.position.set(0, 1.65, 0.1);
      camera.rotation.set(-1.5, Math.PI, 0, "YXZ");
      scene.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      const frame = (climbing: boolean) => {
        legs.climb(1 / 60, climbing);
        legs.show(camera, fov);
        return legs.mesh.visible;
      };
      const boot = () => drawn(legs.mesh, 0);
      expect(frame(false)).toBe(true);
      for (let i = 0; i < 30; i++) expect(frame(true)).toBe(false);
      let hidden = 0;
      while (!frame(false)) hidden++;
      expect(hidden / 60).toBeGreaterThan(0.2);
      const p = boot().drawn.applyMatrix4(camera.matrixWorldInverse);
      expect(p.y / -p.z, "first drawn out of the picture").toBeLessThan(-Math.tan(T.MathUtils.degToRad(fov / 2)));
      for (let i = 0; i < 30; i++) frame(false);
      expect(boot().drawn.distanceTo(boot().body), "then back on the body").toBeLessThan(1e-6);
    });
  it("gives the motion target this frame's shift and the last one's, and no motion on the first frame shown", () => {
    const { actor, art, pelvis } = rig(),
      legs = viewLegs(actor, art),
      scene = new T.Scene(),
      camera = new T.PerspectiveCamera(74);
    scene.add(actor, legs.mesh);
    camera.position.set(0, 1.65, 0.1);
    camera.rotation.set(-1.5, Math.PI, 0, "YXZ");
    const { now, was } = legs.mesh.userData.drawnShift;
    const waist = new Map<unknown, number[]>([[positionGeometry, WAIST[0]]]);
    const next = (z: number) => {
      pelvis.position.z = z;
      scene.updateMatrixWorld(true);
      legs.show(camera, camera.fov);
      return [at(now, waist)[2], at(was, waist)[2]];
    };
    const [first, before] = next(0);
    expect(before).toBe(first);
    const [second, last] = next(0.3);
    expect(last).toBe(first);
    expect(second).toBeLessThan(first - 0.2);
    legs.hide();
    const [again, prior] = next(0);
    expect(prior).toBe(again);
  });
});
