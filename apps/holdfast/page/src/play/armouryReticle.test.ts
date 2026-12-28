import { it, expect } from "vitest";
import { LinearFilter, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry } from "three/webgpu";
import {
  defaultReticle,
  reticleLevels,
  reticles,
  reticleColours,
  sightWheel,
  stepBrightness,
  styleReticle,
  validateReticle,
} from "./armouryReticle.ts";

function point(base: MeshBasicMaterial) {
  const p = new Mesh(new PlaneGeometry(0.0052, 0.0052), base);
  p.name = "fit:reticle";
  p.visible = false;
  p.position.set(0.0001, 0.002, -0.55);
  p.updateMatrix();
  return p;
}

it("keeps the centre, plane, visibility and the material on other copies", () => {
  const base = new MeshBasicMaterial({ transparent: true, alphaTest: 0.035, depthWrite: false });
  const a = point(base),
    b = point(base),
    c = point(base),
    matrix = a.matrix.clone(),
    shape = a.geometry;
  const maps = new Set();
  for (const reticle of reticles)
    for (const colour of reticleColours) {
      let last = 0;
      for (let brightness = 1; brightness <= 10; brightness++) {
        const style = { reticle, colour, brightness };
        styleReticle(a, style);
        styleReticle(b, style);
        expect(a.material).toBe(b.material);
        expect(c.material).toBe(base);
        expect(a.material.depthWrite).toBe(false);
        expect(a.material.alphaTest).toBe(0.035);
        const light = a.material.opacity * a.material.color.r;
        expect(light).toBeGreaterThan(last);
        last = light;
        if (reticle === "dot" && colour === "red") {
          expect(a.material.map).toBe(base.map);
          continue;
        }
        const map = a.material.map!;
        if (maps.has(map)) continue;
        maps.add(map);
        const fine = reticle === "ring" || reticle === "diamond" || reticle === "cross";
        expect(map.generateMipmaps).toBe(fine);
        expect(map.minFilter).toBe(fine ? LinearMipmapLinearFilter : LinearFilter);
        expect(map.magFilter).toBe(LinearFilter);
        const { width, height, data } = map.image as { width: number; height: number; data: Uint8Array };
        expect(width).toBe(64);
        expect(height).toBe(width);
        let total = 0,
          x = 0,
          y = 0,
          border = 0;
        for (let i = 0; i < width * height; i++) {
          const u = i % width,
            v = Math.floor(i / width),
            alpha = data[4 * i + 3];
          total += alpha;
          x += alpha * (u + 0.5);
          y += alpha * (v + 0.5);
          if (!u || !v || u === 63 || v === 63) border += alpha;
        }
        expect(border).toBe(0);
        expect(x / total).toBeCloseTo(32, 6);
        if (reticle === "chevron") {
          const alpha = (x: number, y: number) => data[4 * (y * 64 + x) + 3];
          // Texture row zero is at the bottom. Both arms must start at
          // centre, with clear space above the tip and between the legs.
          expect(y / total).toBeLessThan(26);
          for (const d of [0, 6, 12, 17]) {
            expect(alpha(32 + d, 31 - d)).toBe(255);
            expect(alpha(31 - d, 31 - d)).toBe(255);
          }
          expect(alpha(32, 15)).toBeLessThan(2);
          expect(alpha(32, 46)).toBeLessThan(2);
        } else expect(y / total).toBeCloseTo(32, 6);
        expect(data[4 * (32 * 64 + 32) + 3]).toBe(255);
      }
    }
  expect(maps.size).toBe(14);
  styleReticle(a, defaultReticle);
  a.updateMatrix();
  expect(a.material).toBe(base);
  expect(a.geometry).toBe(shape);
  expect(a.matrix.equals(matrix)).toBe(true);
  expect(a.visible).toBe(false);
  expect(() => styleReticle(new Mesh(), defaultReticle)).toThrow();
  for (const patch of [
    { brightness: 0 },
    { brightness: 11 },
    { brightness: NaN },
    { brightness: 2.3 },
    { reticle: "bad" },
    { colour: "toString" },
  ])
    expect(() => validateReticle({ ...defaultReticle, ...patch })).toThrow();
});

it("routes vertical wheel input with a red dot up and by the actual modifier keys", () => {
  const route = sightWheel(),
    e = { deltaY: -100, deltaX: 0, deltaMode: 0, ctrlKey: false, metaKey: false, timeStamp: 100 };
  expect(route("reflex", e)).toEqual({ action: "brightness", steps: 1 });
  expect(route("reflex", { ...e, deltaY: 3, deltaMode: 1 })).toEqual({ action: "brightness", steps: -1 });
  expect(route("none", e)).toBeUndefined();
  for (const mode of ["reflex", "none"] as const) {
    expect(route(mode, { ...e, ctrlKey: true })).toBeUndefined();
    expect(route(mode, { ...e, metaKey: true }, true)).toBeUndefined();
    expect(route(mode, { ...e, deltaX: 140 })).toBeUndefined();
    expect(route(mode, { ...e, deltaY: NaN })).toBeUndefined();
  }
  expect(route("reflex", { ...e, ctrlKey: true }, true)).toEqual({ action: "brightness", steps: 1 });
  expect(reticleLevels).toEqual([1, 10]);
  expect(stepBrightness(10, 1)).toBe(10);
  expect(stepBrightness(1, -1)).toBe(1);
});

it("responds to isolated small clicks and counts a coasting pixel gesture once", () => {
  const route = sightWheel();
  const pixel = (timeStamp: number, deltaY: number) => ({
    timeStamp,
    deltaY,
    deltaMode: 0,
    deltaX: 0,
    ctrlKey: false,
    metaKey: false,
  });
  const step = (t: number, y: number) => route("reflex", pixel(t, y))?.steps;
  expect([step(0, -2), step(350, -2), step(800, -2)]).toEqual([1, 1, 1]);
  expect([step(1000, 100), step(1060, 100), step(1120, 100)]).toEqual([-1, -1, -1]);
  const stream = [3, 21, 92, 138, 156, 120, 75, 40, 24, 12, 7, 5, 3, 2, 1, 0.25];
  expect(stream.map((y, i) => step(1500 + i * 16, -y))).toEqual([1, ...stream.slice(1).map(() => 0)]);
  expect(step(1820, -0.1)).toBe(0);
  expect(step(1825, 4)).toBe(-1);
  expect(step(2030, 24)).toBe(-1);
  expect(step(2040, 24)).toBe(0);
  for (let f = 0; f < 4; f++) expect(route("none", pixel(2041 + f, 24))).toBeUndefined();
  expect(step(2046, 3)).toBe(-1);
  expect(step(100, 3)).toBe(-1);
});

it("scales all brightness steps without moving the aim or resizing other sights", () => {
  const base = new MeshBasicMaterial(),
    a = point(base),
    b = point(base),
    other = point(base);
  b.geometry = other.geometry = a.geometry;
  const plane = a.geometry,
    matrix = a.matrix.clone();
  const width = (m: typeof a) => m.geometry.attributes.position.getX(1) - m.geometry.attributes.position.getX(0);
  const normal = width(a);
  const seen = new Set();
  for (const reticle of reticles)
    for (const colour of reticleColours) {
      let previous = 0;
      for (let brightness = 1; brightness <= 10; brightness++) {
        const style = { reticle, colour, brightness };
        styleReticle(a, style);
        styleReticle(b, style);
        expect(a.geometry).toBe(b.geometry);
        seen.add(a.geometry);
        expect(width(a)).toBeGreaterThan(previous);
        previous = width(a);
        if (brightness === 6) expect(a.geometry).toBe(plane);
        expect(width(other)).toBe(normal);
        a.updateMatrix();
        expect(a.matrix.equals(matrix)).toBe(true);
      }
    }
  expect(seen.size).toBe(10);
  const clone = a.clone();
  styleReticle(clone, defaultReticle);
  expect(clone.geometry).toBe(plane);
  styleReticle(a, defaultReticle);
  expect(a.geometry).toBe(plane);
  expect(a.material).toBe(base);
});

it("keeps a light aim point, a coloured edge and a visible shoulder on every generated mark", () => {
  const mesh = point(new MeshBasicMaterial());
  for (const reticle of reticles)
    for (const colour of reticleColours) {
      if (reticle === "dot" && colour === "red") continue;
      styleReticle(mesh, { reticle, colour, brightness: 6 });
      const { data } = mesh.material.map!.image as { data: Uint8Array };
      const pixel = (x: number, y: number) => data.slice(4 * (64 * y + x), 4 * (64 * y + x) + 4);
      expect(Math.min(...pixel(32, 32).slice(0, 3))).toBeGreaterThan(88);
      const edge = pixel(35, 32);
      expect(Math.max(...edge.slice(0, 3)) - Math.min(...edge.slice(0, 3))).toBeGreaterThan(90);
      if (reticle === "dot") continue;
      const [x, y, dx, dy] =
        reticle === "chevron"
          ? [42, 21, 2, 2]
          : reticle === "cross"
            ? [32, 48, 1, 0]
            : reticle === "diamond"
              ? [43, 43, 1, 1]
              : [51, 32, 2, 0];
      const centre = pixel(x, y),
        rim = pixel(x + dx, y + dy),
        halo = pixel(x + 2 * dx, y + 2 * dy);
      expect(Math.min(...centre.slice(0, 3))).toBeGreaterThan(Math.min(...rim.slice(0, 3)) + 15);
      expect(halo[3]).toBeGreaterThan(10);
      expect(halo[3]).toBeLessThan(rim[3]);
    }
});
