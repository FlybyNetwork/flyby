import { describe, expect, it } from "vitest";
import * as THREE from "three/webgpu";
import { SET_DEFS } from "../render/saltline/glsl.ts";
import { LAYOUT, Lays, NEAR, Parts, SHEET, bevelBox, noise, placeItem } from "./codeYard.ts";

type Mat = keyof typeof SHEET;

/** True when two pieces of the same shape lay their sheet on alike: the same flip, and a shift (in repeats of the
 *  sheet, wrapped) under a fifth of a repeat. */
function sameLay(a: THREE.BufferGeometry, b: THREE.BufferGeometry, mat: Mat): boolean {
  const ua = a.attributes.uv,
    ub = b.attributes.uv;
  if (!ua || !ub || ua.count !== ub.count) return false;
  const du = ua.getX(0) - ub.getX(0),
    dv = ua.getY(0) - ub.getY(0);
  for (let i = 1; i < ua.count; i++)
    if (Math.abs(ua.getX(i) - ub.getX(i) - du) > 1e-3 || Math.abs(ua.getY(i) - ub.getY(i) - dv) > 1e-3) return false;
  const [tu, tv] = SET_DEFS[SHEET[mat]].tile,
    wrap = (t: number) => t - Math.round(t);
  return Math.hypot(wrap(du / tu), wrap(dv / tv)) < 0.2;
}

describe("code yard wear", () => {
  const lays = new Lays(),
    items = LAYOUT.map((item, i) => {
      const parts = new Parts(lays);
      placeItem(parts, item, i, () => 0);
      return { item, i, parts };
    });

  it("no two copies within 15 m lay a shared sheet alike on any two pieces of one shape", () => {
    const alike: string[] = [];
    for (const A of items)
      for (const B of items) {
        if (
          B.i <= A.i ||
          Math.hypot(A.item[1] - B.item[1], (A.item[4] ?? 0) - (B.item[4] ?? 0), A.item[2] - B.item[2]) > NEAR
        )
          continue;
        for (const [mat, ga] of A.parts.buckets) {
          const gb = B.parts.buckets.get(mat) ?? [];
          ga.forEach((g, j) =>
            gb.forEach((h, k) => {
              if (sameLay(g, h, mat))
                alike.push(`${A.item[0]} #${A.i} piece ${j} and ${B.item[0]} #${B.i} piece ${k}: ${mat}`);
            }),
          );
        }
      }
    expect(alike).toEqual([]);
  });

  it("no copy lays a shared sheet alike on two of its own pieces of one shape", () => {
    const alike: string[] = [];
    for (const A of items)
      for (const [mat, geos] of A.parts.buckets)
        geos.forEach((a, j) =>
          geos.forEach((b, k) => {
            if (k > j && sameLay(a, b, mat)) alike.push(`${A.item[0]} #${A.i}: ${mat} piece ${j} and ${k}`);
          }),
        );
    expect(alike).toEqual([]);
  });
});

describe("the yard's cheaper arithmetic", () => {
  it("gives the same noise at a point however many cells were asked for between", () => {
    const at = [
        [0.3, 0.7],
        [-12.4, 88.1],
        [4096.5, 1.2],
        [-0.5, -0.5],
      ],
      hash = (x: number, y: number) => {
        const t = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
        return t - Math.floor(t);
      };
    const plain = (x: number, y: number) => {
      const i = Math.floor(x),
        j = Math.floor(y),
        s = x - i,
        o = y - j,
        r = s * s * (3 - 2 * s),
        a = o * o * (3 - 2 * o);
      const l = hash(i, j),
        c = hash(i + 1, j),
        u = hash(i, j + 1),
        f = hash(i + 1, j + 1);
      return l + (c - l) * r + (u - l) * a + (l - c - u + f) * r * a;
    };
    for (let k = 0; k < 20000; k++) at.push([((k * 7.31) % 900) - 450, ((k * 3.77) % 500) - 250]);
    for (const [x, y] of [...at, ...at])
      if (noise(x, y) !== plain(x, y)) expect([x, y, noise(x, y)]).toEqual([x, y, plain(x, y)]);
  });

  it("lays a softened box out to its own sizes, every face turned outward, a box all cut included", () => {
    for (const [w, h, d, r] of [
      [2, 1, 3, 0.1],
      [0.05, 4, 0.05, 0.01],
      [1, 1, 1, 0.5],
      [1, 2, 1, 0],
    ]) {
      const g = bevelBox(w, h, d, r),
        p = g.attributes.position,
        n = g.attributes.normal,
        half = [w / 2, h / 2, d / 2];
      for (let i = 0; i < p.count; i++)
        for (let k = 0; k < 3; k++) {
          const v = Math.abs(p.getComponent(i, k));
          expect(Math.min(Math.abs(v - half[k]), Math.abs(v - (half[k] - r)))).toBeLessThan(1e-6);
        }
      const v = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number) =>
        new THREE.Vector3().fromBufferAttribute(a, i);
      for (let i = 0; i < p.count; i += 3) {
        const face = v(p, i + 1)
          .sub(v(p, i))
          .cross(v(p, i + 2).sub(v(p, i)));
        expect(
          face.dot(
            v(n, i)
              .add(v(n, i + 1))
              .add(v(n, i + 2)),
          ),
        ).toBeGreaterThanOrEqual(-1e-9);
      }
    }
  });
});
