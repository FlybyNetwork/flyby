import { expect, it } from "vitest";
import { Group, Mesh, MeshBasicMaterial, PlaneGeometry } from "three/webgpu";
import { markMaker, styleSights } from "./sightStyle.ts";

const marker = (base: MeshBasicMaterial, plane: PlaneGeometry) => {
  const m = new Mesh(plane, base);
  m.name = "fit:reticle";
  return m;
};
const red = { reticle: "dot", colour: "red", brightness: 6 };

it("styles the marker on every gun model a third-person holder keeps, and puts the default back", () => {
  const base = new MeshBasicMaterial({ transparent: true }),
    plane = new PlaneGeometry(0.005, 0.005),
    holder = new Group(),
    shown = new Group(),
    hidden = new Group();
  const a = marker(base, plane),
    b = marker(base, plane);
  shown.add(a);
  hidden.add(b);
  hidden.visible = false;
  holder.add(shown, hidden);
  expect(styleSights(holder, red, 1)).toBe(true);
  expect(styleSights(holder, { reticle: "ring", colour: "cyan", brightness: 1 }, 1.5)).toBe(true);
  expect(a.material).not.toBe(base);
  expect(b.material).toBe(a.material);
  expect(a.geometry).not.toBe(plane);
  styleSights(holder, red, 1);
  expect([a.material, b.material, a.geometry, b.geometry]).toEqual([base, base, plane, plane]);
  expect(styleSights(new Group(), red, 1)).toBe(false);
});

it("sizes the mark by its plane, from half to twice, whatever its brightness", () => {
  const plane = new PlaneGeometry(0.004, 0.004),
    holder = new Group(),
    a = marker(new MeshBasicMaterial({ transparent: true }), plane);
  holder.add(a);
  for (const brightness of [1, 6, 10])
    for (const size of [0.5, 1, 2]) {
      styleSights(holder, { ...red, brightness }, size);
      a.geometry.computeBoundingBox();
      expect(a.geometry.boundingBox!.max.x, `${brightness} ${size}`).toBeCloseTo(0.002 * size, 6);
    }
});

it("keeps one plane for each step of the size slider, however finely a size is typed", () => {
  const plane = new PlaneGeometry(0.004, 0.004),
    holder = new Group(),
    a = marker(new MeshBasicMaterial({ transparent: true }), plane);
  holder.add(a);
  styleSights(holder, red, 1.5);
  const step = a.geometry;
  for (const size of [1.49, 1.5001, 1.524]) {
    styleSights(holder, red, size);
    expect(a.geometry, `${size}`).toBe(step);
  }
  styleSights(holder, red, 1.01);
  expect(a.geometry).toBe(plane);
});

it("makes a changed mark at once, each look once, as the sights will show it", () => {
  const plane = new PlaneGeometry(0.004, 0.004),
    base = new MeshBasicMaterial({ transparent: true }),
    a = marker(base, plane),
    sight = marker(base, plane);
  const made: [unknown, unknown][] = [],
    green = { reticle: { reticle: "chevron", colour: "green", brightness: 6 }, reticleSize: 1.5 };
  const make = markMaker(a, { reticle: red, reticleSize: 1 }, (m) =>
    made.push([m.geometry, (m.material as MeshBasicMaterial).map]),
  );
  make({ reticle: red, reticleSize: 1 });
  expect(made).toEqual([]);
  make(green);
  make({ ...green, reticle: { ...green.reticle } });
  styleSights(sight, green.reticle, green.reticleSize);
  expect(made).toHaveLength(1);
  expect(made[0][0]).toBe(sight.geometry);
  expect(made[0][1]).toBe((sight.material as MeshBasicMaterial).map);
  expect(made[0][1]).not.toBe(base.map);
});
