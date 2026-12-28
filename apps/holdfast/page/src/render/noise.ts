import {
  Fn,
  float,
  vec2,
  vec3,
  floor,
  fract,
  sin,
  dot,
  mix,
  mod,
  min,
  length,
  smoothstep,
  abs,
  uniform,
  renderGroup,
  mx_noise_float,
} from "three/tsl";
// TSL's typings cannot follow graph code that mixes vector widths, so shader-graph modules use this loose alias; the GPU compile is the real check.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type N = any;
type V = N | number;

/** The game's frame clock, s, for moving noise (sea, shore, grain): advanced by each frame's step, so stepped captures repeat. */
export const frameClock = uniform(0).setGroup(renderGroup);
/** The one wind the cloud, its shadow, the grass, the leaves and the sea all go with: its heading on the ground (x, z). */
export const WIND = [0.94, 0.342] as const;
export const wind = vec2(...WIND);
/** Seconds the clouds have drifted: an online match's synced clock while one is joined, so every player sees one sky; else the frame
 *  clock, run on from where the last match left it (leave()) so leaving does not jump the sky. */
export const skyClock: { match: (() => number | null) | null; rest: number; now(): number; leave(): void } = {
  match: null,
  rest: 0,
  now() {
    return this.match?.() ?? frameClock.value + this.rest;
  },
  leave() {
    this.rest = this.now() - frameClock.value;
    this.match = null;
  },
};
/** How far the wind has carried something going `speed` metres a second. */
export const drift = (speed: number): N => wind.mul(frameClock.mul(speed));
/** The wind's strength at ground point `p`, 0.3 to 1: gusts about 18 m apart running downwind at 4.6 m/s, broken by a noise. */
export const gust = (p: N): N =>
  dot(p, wind)
    .mul(0.35)
    .sub(frameClock.mul(1.6))
    .add(mx_noise_float(p.mul(0.05)).mul(3))
    .sin()
    .mul(0.35)
    .add(0.65);

export const hash21 = Fn(([p]: N[]) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453)));

const hash22 = Fn(([p]: N[]) =>
  fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))).mul(43758.5453)),
);

/** Gradient noise in 0..1 that repeats every `period` cells. */
export const pnoise = Fn(([p, period]: N[]) => {
  const i = floor(p);
  const f = fract(p);
  const u: N = f
    .mul(f)
    .mul(f)
    .mul(f.mul(f.mul(6).sub(15)).add(10));
  const g = (ox: number, oy: number): N => {
    const o = vec2(ox, oy);
    const grad = hash22(mod(i.add(o), period))
      .mul(2)
      .sub(1);
    return dot(grad, f.sub(o));
  };
  const n = mix(mix(g(0, 0), g(1, 0), u.x), mix(g(0, 1), g(1, 1), u.x), u.y);
  return n.mul(0.7071).add(0.5);
});

/** Fractal noise in 0..1; `p` is uv * period so the result tiles over uv 0..1. */
export function fbm(p: N, period: V, octaves = 5, gain = 0.5): N {
  let sum: N = float(0);
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  const per = typeof period === "number" ? float(period) : period;
  for (let o = 0; o < octaves; o++) {
    const shift = vec2(o * 17, o * 9);
    sum = sum.add(pnoise(p.mul(freq).add(shift), per.mul(freq)).mul(amp));
    norm += amp;
    amp *= gain;
    freq *= 2;
  }
  return sum.div(norm);
}

/** Cellular noise: x = distance to nearest point, y = second nearest, z = random id of the nearest cell. */
export const worley = Fn(([p, period]: N[]) => {
  const i = floor(p);
  const f = fract(p);
  const f1 = float(8).toVar();
  const f2 = float(8).toVar();
  const id = float(0).toVar();
  for (let y = -1; y <= 1; y++) {
    for (let x = -1; x <= 1; x++) {
      const o = vec2(x, y);
      const cell = mod(i.add(o), period);
      const pt = hash22(cell);
      const d = length(o.add(pt).sub(f));
      const closer = d.lessThan(f1);
      f2.assign(closer.select(f1, min(f2, d)));
      id.assign(closer.select(hash21(cell.add(3.7)), id));
      f1.assign(min(f1, d));
    }
  }
  return vec3(f1, f2, id);
});

/** 0 on a crack line, 1 away from it; cracks follow cell borders of `worley`. */
export function cracks(p: N, period: V, width = 0.04): N {
  const w = worley(p, float(period));
  return smoothstep(0, width, w.y.sub(w.x));
}

/** Thin straight scratches along x, in 0..1 (1 = scratch). */
export function scratches(p: N, period: V, density = 0.5): N {
  const row = floor(p.y);
  const r = hash21(vec2(mod(row, float(period)), 7));
  const along = pnoise(vec2(p.x.mul(0.25).add(r.mul(31)), row), vec2(float(period).mul(0.25), float(period)));
  const line = abs(fract(p.y).sub(0.5)).mul(2).oneMinus();
  return smoothstep(0.75, 1, line).mul(smoothstep(1 - density * 0.5, 1, along.mul(0.6).add(r.mul(0.4))));
}
