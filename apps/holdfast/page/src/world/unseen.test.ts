import * as THREE from "three/webgpu";
import { describe, expect, it } from "vitest";
import type { Grid } from "../sim/terrain.ts";
import { areaOver, hiddenFrom, skipInside, viewStretch } from "./unseen.ts";

// Flat ground at 0 with a 20 m ridge along x = 100..120; the eyes stand on 0..40 square, up to 5 m.
const ridge = (x: number) => (x >= 100 && x <= 120 ? 20 : 0);
const area = areaOver([{ min: [0, 0, 0], max: [40, 2, 40] }], 5);
const box = (x: number, z: number, h: number) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(4, h, 4), new THREE.MeshBasicMaterial());
  m.position.set(x, h / 2, z);
  m.updateMatrixWorld();
  return m;
};
// Each 4 m cell's lowest ground, exact for grounds that change on half metres.
const cells = (ground: (x: number, z: number) => number): Grid => {
  const g = { minX: -80, minZ: -40, cell: 4, nx: 90, nz: 30 },
    h = new Float64Array(g.nx * g.nz);
  for (let j = 0; j < g.nz; j++)
    for (let i = 0; i < g.nx; i++) {
      let m = Infinity;
      for (let z = 0; z <= 8; z++)
        for (let x = 0; x <= 8; x++) m = Math.min(m, ground(g.minX + i * 4 + x / 2, g.minZ + j * 4 + z / 2));
      h[j * g.nx + i] = m;
    }
  return { ...g, h };
};
// A sun straight overhead whose shadows reach 140 m from the eye.
const sun = new THREE.DirectionalLight();
sun.shadow.camera.far = 140;

describe("hiddenFrom", () => {
  it("lists what the ground hides from every eye in the area and nothing it does not", () => {
    const behind = box(200, 20, 4),
      tall = box(200, 20, 60),
      open = box(-60, 20, 4),
      inside = box(20, 20, 4);
    expect(hiddenFrom([behind, tall, open, inside], cells(ridge), area, sun, 1)).toEqual([behind]);
  });

  it("keeps a root seen from the highest eye only", () => {
    // Over the ridge's far edge from a 5 m eye; from far under the ground, no line clears it. No shadow reach: it is 88 m away.
    const peeks = box(130, 20, 30),
      shadowless = { position: sun.position, shadow: { camera: { far: 0 } } };
    expect(hiddenFrom([peeks], cells(ridge), area, shadowless, 1)).toEqual([]);
    expect(hiddenFrom([peeks], cells(ridge), { ...area, top: -100 }, shadowless, 1)).toEqual([peeks]);
  });

  it("keeps a root seen only through a notch in the ridge narrower than a cell", () => {
    // A 2 m notch wherever it is, while some straight line along x through it joins an eye to the box's footprint.
    for (let k = 0; k < 240; k++) {
      const n = 17.1 + (3.8 * k) / 240,
        notched = (x: number, z: number) => (z >= n && z <= n + 2 ? 0 : ridge(x));
      expect(hiddenFrom([box(200, 20, 4)], cells(notched), area, sun, 1), `notch at z ${n}`).toEqual([]);
    }
  });

  it("keeps a hidden root whose shadow could reach the shadow range from the area", () => {
    // 158 m from the area's edge: hidden under an overhead sun with a 140 m reach, kept with 160 m, a low sun, or a
    // view whose corner is 1.2 times as far as its depth.
    const behind = box(200, 20, 4),
      low = new THREE.DirectionalLight();
    expect(hiddenFrom([behind], cells(ridge), area, sun, 1)).toEqual([behind]);
    expect(hiddenFrom([behind], cells(ridge), area, sun, 1.2)).toEqual([]);
    low.position.set(0, 1, 6);
    low.shadow.camera.far = 140;
    expect(hiddenFrom([behind], cells(ridge), area, low, 1)).toEqual([]);
    low.position.set(0, 1, 0);
    low.shadow.camera.far = 160;
    expect(hiddenFrom([behind], cells(ridge), area, low, 1)).toEqual([]);
  });

  it("measures how far the corner of a view is against its depth", () => {
    // Field of view 90 on a 4:3 basis: 1.83 on a 16:9 screen, 2.15 on 21:9.
    const cam = new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(2 * Math.atan(0.75)), 16 / 9, 0.1, 100);
    expect(viewStretch(cam)).toBeCloseTo(1.83, 2);
    cam.aspect = 21 / 9;
    cam.updateProjectionMatrix();
    expect(viewStretch(cam)).toBeCloseTo(2.15, 2);
  });

  it("skips the meshes only while the eye is inside the area and under its top", () => {
    const m = box(200, 20, 4),
      skip = skipInside(area, [m]),
      drawn = () => m.layers.isEnabled(0);
    skip(new THREE.Vector3(20, 1.7, 20));
    expect(drawn()).toBe(false);
    skip(new THREE.Vector3(20, 8, 20));
    expect(drawn()).toBe(true);
    skip(new THREE.Vector3(20, 1.7, 20));
    skip(new THREE.Vector3(60, 1.7, 20));
    expect(drawn()).toBe(true);
  });
});
