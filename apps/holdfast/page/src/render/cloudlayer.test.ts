import { describe, expect, test } from "vitest";
import { CLOUD_DETAIL, cloudShift, layerHit, type Arith } from "./cloudlayer.ts";
import { frameClock, skyClock } from "./noise.ts";
import GRADE from "./sky-grade.json";

class Num implements Arith<Num> {
  constructor(readonly v: number) {}
  private static of(b: Num | number): number {
    return typeof b === "number" ? b : b.v;
  }
  add(b: Num | number): Num {
    return new Num(this.v + Num.of(b));
  }
  sub(b: Num | number): Num {
    return new Num(this.v - Num.of(b));
  }
  mul(b: Num | number): Num {
    return new Num(this.v * Num.of(b));
  }
  div(b: Num | number): Num {
    return new Num(this.v / Num.of(b));
  }
  sqrt(): Num {
    return new Num(Math.sqrt(this.v));
  }
  max(b: number): Num {
    return new Num(Math.max(this.v, b));
  }
  negate(): Num {
    return new Num(-this.v);
  }
}
const hit = (o: number[], d: number[]): [number, number, number] => {
  const h = layerHit(
    o.map((v) => new Num(v)),
    d.map((v) => new Num(v)),
  );
  return [h.x.v, h.z.v, h.t.v];
};
const unit = (d: number[]): number[] => {
  const l = Math.hypot(...d);
  return d.map((v) => v / l);
};
// A field with cloud edges about 120 m wide, as the layer's thickness is read through its smoothstep.
const cover = (x: number, z: number): number =>
  Math.min(1, Math.max(0, (Math.sin(x / 300) * Math.cos(z / 230) + 0.2) / 0.2));

describe("the cloud layer", () => {
  test("the sun seen from the eye and the sunlight at the feet cross the layer an eye height apart, wherever the player stands", () => {
    let worst = 0;
    for (const el of [25, 48, 70])
      for (const heading of [0, 1.3, 3.8]) {
        const e = (el * Math.PI) / 180,
          sun = [Math.cos(e) * Math.cos(heading), Math.sin(e), Math.cos(e) * Math.sin(heading)];
        // The middle, the dock, the far beach, the summit and the air over the town.
        for (const [x, y, z] of [
          [0, 0, 0],
          [556, 2, 140],
          [-618, 0, 0],
          [364, 60, -354],
          [150, 400, 4],
        ]) {
          const [ex, ez] = hit([x, y + 1.6, z], sun),
            [fx, fz] = hit([x, y, z], sun);
          // Two parallel rays 1.6 m apart in height: the layer adds nothing to their own offset.
          expect(Math.hypot(ex - fx, ez - fz)).toBeLessThan(1.6 / Math.tan(e) + 0.05);
          worst = Math.max(worst, Math.abs(cover(ex, ez) - cover(fx, fz)));
        }
      }
    expect(worst).toBeLessThan(0.1);
  });

  test("the clouds overhead stay where they are as the player walks or climbs", () => {
    const up = unit([0.05, 1, 0.02]),
      [x0, z0] = hit([520, 1.6, 183], up);
    const [x1, z1] = hit([720, 1.6, 183], up),
      [x2, z2] = hit([520, 300, 183], up);
    // Within the shell's own bend: it is 12 m lower over the second place, met a little further along the tilted ray.
    expect(Math.abs(x1 - x0 - 200)).toBeLessThan(2);
    expect(Math.abs(z1 - z0)).toBeLessThan(1);
    // Climbing toward a cloud brings the point overhead in under it, not along with the eye.
    expect(Math.hypot(x2 - x0, z2 - z0)).toBeLessThan(25);
  });

  test("every point of it seen from under it is within half a tile of the middle, so no cloud is seen twice", () => {
    for (const [x, y, z] of [
      [0, 0, 0],
      [700, 60, 0],
      [-700, 0, 700],
    ])
      for (let a = 0; a < 2 * Math.PI; a += 0.5) {
        const [hx, hz, t] = hit([x, y, z], [Math.cos(a), 0, Math.sin(a)]);
        expect(t).toBeGreaterThan(0);
        expect(Math.hypot(hx, hz)).toBeLessThan(GRADE.cloudTile / 2);
      }
  });

  test("the drift is the same at the same time for every player, and goes on without a jump where it wraps", () => {
    const wind = [0.94, 0.342],
      turn = 0.37;
    expect(cloudShift(20 * 1234.5, turn, wind)).toEqual(cloudShift(20 * 1234.5, turn, wind));
    for (const s of [0, 6400, 1e5, 1.7e7]) {
      const [a, b] = cloudShift(s, turn, wind),
        [c, d] = cloudShift(s + 1, turn, wind),
        tile = GRADE.cloudTile;
      const step = (u: number, v: number): number => ((v - u + tile * 1.5) % tile) - tile / 2;
      expect(Math.hypot(step(a, c), step(b, d))).toBeCloseTo(Math.hypot(...wind), 4);
      for (const v of [a, b]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(tile);
      }
    }
  });

  test("leaving a match runs the sky on from the match's time, not the frame clock's", () => {
    frameClock.value = 12;
    skyClock.match = () => 700;
    skyClock.leave();
    expect(skyClock.now()).toBe(700);
    frameClock.value = 13;
    expect(skyClock.now()).toBe(701);
  });

  test("across a wrap the sky reads the same field texel and the same detail noise cell as the unwrapped drift would", () => {
    const wind = [0.94, 0.342],
      turn = 0.37,
      tile = GRADE.cloudTile,
      a = turn * 2 * Math.PI,
      f32 = Math.fround;
    const raw = (m: number): number[] => [
      (wind[0] * Math.cos(a) - wind[1] * Math.sin(a)) * m,
      (wind[0] * Math.sin(a) + wind[1] * Math.cos(a)) * m,
    ];
    // The field's uv repeats every 1, each detail noise (noise.ts pnoise) every CLOUD_DETAIL cells: what the shader takes of a read.
    const reads: [number, number][] = [
      [1 / tile, 1],
      ...CLOUD_DETAIL.map((cells): [number, number] => {
        expect(Number.isInteger(cells)).toBe(true);
        return [cells / tile, cells];
      }),
    ];
    let wraps = 0;
    for (let m = 20; m < 20 * 3000; m += 20 / 60) {
      const s0 = cloudShift(m, turn, wind),
        s1 = cloudShift(m + 20 / 60, turn, wind);
      if (Math.max(Math.abs(s1[0] - s0[0]), Math.abs(s1[1] - s0[1])) < tile / 2) continue;
      wraps++;
      for (const mm of [m, m + 20 / 60]) {
        const wrapped = cloudShift(mm, turn, wind),
          whole = raw(mm);
        for (const q of [
          [-4200, 900],
          [310, -2650],
          [5100, 5100],
        ])
          for (let k = 0; k < 2; k++)
            for (const [scale, period] of reads) {
              const p = f32(f32(q[k] - wrapped[k]) * f32(scale)),
                r = (q[k] - whole[k]) * scale,
                cell = (v: number): number => ((Math.floor(v) % period) + period) % period;
              expect(cell(p)).toBe(cell(r));
              expect(Math.abs(p - Math.floor(p) - (r - Math.floor(r)))).toBeLessThan(2e-3);
            }
      }
    }
    expect(wraps).toBeGreaterThan(3);
  });
});
