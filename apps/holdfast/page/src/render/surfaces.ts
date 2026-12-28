import { float, vec2, vec3, floor, fract, mix, mod, min, max, smoothstep, abs, step } from "three/tsl";
import { fbm, worley, cracks, scratches, hash21, type N } from "./noise.ts";
import type { SurfaceDef } from "./bake.ts";

const sat = (x: N) => x.clamp(0, 1);

const concrete: SurfaceDef = {
  tile: 3,
  relief: 0.006,
  height(uv) {
    const pores = worley(uv.mul(56), float(56));
    const pore = smoothstep(0.16, 0.02, pores.x).mul(step(0.72, pores.z));
    const seam = smoothstep(0.012, 0, abs(fract(uv.y.mul(2)).sub(0.5)));
    return sat(
      fbm(uv.mul(6), 6, 5)
        .mul(0.55)
        .add(fbm(uv.mul(72), 72, 3).mul(0.3))
        .add(0.15)
        .sub(pore.mul(0.5))
        .sub(seam.mul(0.4)),
    );
  },
  shade(uv, h) {
    const tone = fbm(uv.mul(4).add(3), 4, 4);
    const stain = smoothstep(0.52, 0.72, fbm(uv.mul(3).add(11), 3, 5));
    const salt = smoothstep(0.6, 0.8, fbm(uv.mul(5).add(23), 5, 4)).mul(0.25);
    let c: N = mix(vec3(0.44, 0.43, 0.41), vec3(0.6, 0.59, 0.56), tone);
    c = mix(c, c.mul(vec3(0.7, 0.68, 0.64)), stain.mul(0.7));
    c = mix(c, vec3(0.74, 0.73, 0.7), salt);
    const cav = smoothstep(0.1, 0.45, h);
    return { color: c.mul(mix(0.6, 1, cav)), rough: mix(0.92, 0.78, tone).sub(stain.mul(0.08)), ao: mix(0.7, 1, cav) };
  },
};

const plaster: SurfaceDef = {
  tile: 3,
  relief: 0.009,
  height(uv) {
    const chip = smoothstep(0.68, 0.7, fbm(uv.mul(3).add(7), 3, 5));
    const trowel = fbm(uv.mul(vec2(5, 14)), vec2(5, 14), 4).mul(0.35);
    const grain = fbm(uv.mul(96), 96, 2).mul(0.12);
    const hair = cracks(uv.mul(5), 5, 0.012)
      .oneMinus()
      .mul(smoothstep(0.58, 0.7, fbm(uv.mul(2).add(31), 2, 3)));
    const coat = trowel.add(grain).add(0.5).sub(hair.mul(0.25));
    const under = fbm(uv.mul(40), 40, 3).mul(0.25);
    return sat(mix(coat, under, chip));
  },
  shade(uv, h) {
    const chip = smoothstep(0.68, 0.7, fbm(uv.mul(3).add(7), 3, 5));
    const edge = smoothstep(0.65, 0.68, fbm(uv.mul(3).add(7), 3, 5)).sub(chip);
    const tone = fbm(uv.mul(3).add(5), 3, 4);
    const hair = cracks(uv.mul(5), 5, 0.012)
      .oneMinus()
      .mul(smoothstep(0.58, 0.7, fbm(uv.mul(2).add(31), 2, 3)));
    let coat: N = vec3(0.86, 0.85, 0.83).mul(mix(0.88, 1.04, tone));
    coat = coat.mul(hair.mul(0.22).oneMinus());
    coat = mix(coat, vec3(0.93, 0.92, 0.9), edge.mul(0.6));
    const render = mix(vec3(0.5, 0.44, 0.38), vec3(0.62, 0.57, 0.5), fbm(uv.mul(30), 30, 3));
    return {
      color: mix(coat, render, chip),
      rough: mix(float(0.82), float(0.95), chip),
      ao: mix(0.8, 1, smoothstep(0.1, 0.5, h)),
      tintMask: chip.oneMinus(),
    };
  },
};

function brickCell(uv: N) {
  const cols = 8;
  const rows = 24;
  const row = floor(uv.y.mul(rows));
  const p = vec2(uv.x.mul(cols).add(mod(row, 2).mul(0.5)), uv.y.mul(rows));
  const f = fract(p);
  const id = hash21(mod(floor(p), vec2(cols, rows)));
  const wob = fbm(uv.mul(48), 48, 2).sub(0.5).mul(0.04);
  const ex = smoothstep(0.022, 0.05, min(f.x, f.x.oneMinus()).add(wob));
  const ey = smoothstep(0.07, 0.15, min(f.y, f.y.oneMinus()).add(wob.mul(3)));
  return { mask: ex.mul(ey), id };
}

const brick: SurfaceDef = {
  tile: 2,
  relief: 0.012,
  height(uv) {
    const b = brickCell(uv);
    const face = fbm(uv.mul(64), 64, 3).mul(0.2).add(0.7).add(b.id.mul(0.1));
    const mortar = fbm(uv.mul(96), 96, 2).mul(0.15).add(0.25);
    return sat(mix(mortar, face, b.mask));
  },
  shade(uv, h) {
    const b = brickCell(uv);
    const n = fbm(uv.mul(32), 32, 3);
    let face: N = mix(vec3(0.5, 0.2, 0.13), vec3(0.62, 0.3, 0.19), b.id);
    face = mix(face, vec3(0.34, 0.17, 0.13), step(0.85, b.id).mul(0.7));
    face = face.mul(mix(0.75, 1.1, n));
    const mortar = vec3(0.62, 0.6, 0.55).mul(mix(0.8, 1.05, n));
    return {
      color: mix(mortar, face, b.mask),
      rough: mix(float(0.95), float(0.86), b.mask),
      ao: mix(0.65, 1, smoothstep(0.2, 0.6, h)),
    };
  },
};

const asphalt: SurfaceDef = {
  tile: 4,
  relief: 0.005,
  height(uv) {
    const agg = worley(uv.mul(128), float(128));
    const crack = cracks(uv.mul(3), 3, 0.01)
      .oneMinus()
      .mul(smoothstep(0.6, 0.72, fbm(uv.mul(2).add(4), 2, 4)));
    return sat(
      agg.x
        .oneMinus()
        .mul(0.5)
        .add(fbm(uv.mul(8), 8, 4).mul(0.4))
        .sub(crack.mul(0.6)),
    );
  },
  shade(uv, h) {
    const agg = worley(uv.mul(128), float(128));
    const crack = cracks(uv.mul(3), 3, 0.01)
      .oneMinus()
      .mul(smoothstep(0.6, 0.72, fbm(uv.mul(2).add(4), 2, 4)));
    const tone = fbm(uv.mul(3).add(9), 3, 5);
    const stone = smoothstep(0.25, 0.05, agg.x).mul(agg.z);
    let c: N = mix(vec3(0.085, 0.085, 0.09), vec3(0.16, 0.155, 0.15), tone);
    c = mix(c, vec3(0.42, 0.4, 0.37), stone.mul(0.45));
    c = c.mul(crack.mul(0.7).oneMinus());
    return { color: c, rough: mix(0.95, 0.8, tone), ao: mix(0.75, 1, smoothstep(0.1, 0.5, h)) };
  },
};

const paintedMetal: SurfaceDef = {
  tile: 2,
  relief: 0.0012,
  height(uv) {
    const chip = smoothstep(
      0.6,
      0.63,
      fbm(uv.mul(6).add(2), 6, 5)
        .mul(0.75)
        .add(fbm(uv.mul(48), 48, 2).mul(0.25)),
    );
    return sat(
      float(0.8)
        .sub(chip.mul(0.5))
        .add(fbm(uv.mul(96), 96, 2).mul(0.08))
        .sub(scratches(uv.mul(vec2(6, 90)), 90, 0.3).mul(0.2)),
    );
  },
  shade(uv) {
    const m = fbm(uv.mul(6).add(2), 6, 5)
      .mul(0.75)
      .add(fbm(uv.mul(48), 48, 2).mul(0.25));
    const chip = smoothstep(0.6, 0.63, m);
    const bare = smoothstep(0.585, 0.6, m).sub(chip);
    const halo = smoothstep(0.5, 0.6, m).sub(chip).mul(0.35);
    const scr = scratches(uv.mul(vec2(6, 90)), 90, 0.3);
    const dust = fbm(uv.mul(4).add(40), 4, 4);
    let paint: N = vec3(0.8, 0.8, 0.8).mul(mix(0.9, 1.03, dust));
    paint = mix(paint, vec3(0.45, 0.24, 0.12), halo);
    paint = mix(paint, vec3(0.95, 0.95, 0.95), scr.mul(0.3));
    const rust = mix(vec3(0.3, 0.13, 0.06), vec3(0.16, 0.08, 0.05), fbm(uv.mul(40), 40, 3));
    let c: N = mix(paint, rust, chip);
    c = mix(c, vec3(0.55, 0.55, 0.56), bare);
    return {
      color: c,
      rough: mix(mix(float(0.42), float(0.6), dust), float(0.92), chip).sub(bare.mul(0.4)),
      metal: bare,
      tintMask: sat(chip.add(bare).add(halo).oneMinus()),
    };
  },
};

const wood: SurfaceDef = {
  tile: 2,
  relief: 0.006,
  height(uv) {
    const planks = 10;
    const fy = fract(uv.y.mul(planks));
    const gap = smoothstep(0, 0.05, min(fy, fy.oneMinus()));
    const id = hash21(vec2(mod(floor(uv.y.mul(planks)), planks), 5));
    const grain = fbm(vec2(uv.x.mul(3).add(id.mul(20).floor()), uv.y.mul(120)), vec2(3, 120), 4);
    return sat(grain.mul(0.4).add(0.45).add(id.mul(0.1)).mul(gap));
  },
  shade(uv, h) {
    const planks = 10;
    const id = hash21(vec2(mod(floor(uv.y.mul(planks)), planks), 5));
    const grain = fbm(vec2(uv.x.mul(3).add(id.mul(20).floor()), uv.y.mul(120)), vec2(3, 120), 4);
    const weather = fbm(uv.mul(5).add(17), 5, 4);
    let c: N = mix(vec3(0.33, 0.21, 0.12), vec3(0.52, 0.37, 0.22), grain);
    c = c.mul(mix(0.8, 1.1, id));
    c = mix(c, vec3(0.5, 0.48, 0.44), smoothstep(0.45, 0.75, weather).mul(0.55));
    const gapAo = smoothstep(0.02, 0.3, h);
    return { color: c.mul(mix(0.35, 1, gapAo)), rough: mix(0.88, 0.7, grain), ao: mix(0.5, 1, gapAo) };
  },
};

const sand: SurfaceDef = {
  tile: 4,
  relief: 0.02,
  height(uv) {
    const peb = worley(uv.mul(40), float(40));
    const stone = smoothstep(0.3, 0.1, peb.x).mul(step(0.8, peb.z));
    return sat(
      fbm(uv.mul(5), 5, 5)
        .mul(0.6)
        .add(fbm(uv.mul(80), 80, 2).mul(0.15))
        .add(stone.mul(0.3)),
    );
  },
  shade(uv, h) {
    const peb = worley(uv.mul(40), float(40));
    const stone = smoothstep(0.3, 0.1, peb.x).mul(step(0.8, peb.z));
    const tone = fbm(uv.mul(3).add(2), 3, 5);
    let c: N = mix(vec3(0.5, 0.42, 0.3), vec3(0.68, 0.6, 0.45), tone);
    c = mix(c, vec3(0.8, 0.78, 0.72), smoothstep(0.6, 0.8, fbm(uv.mul(6).add(50), 6, 4)).mul(0.4));
    c = mix(c, vec3(0.45, 0.43, 0.4).mul(peb.z.add(0.3)), stone);
    return {
      color: c.mul(mix(0.7, 1, smoothstep(0.1, 0.6, h))),
      rough: max(float(0.9), 0.95),
      ao: mix(0.75, 1, smoothstep(0.1, 0.5, h)),
    };
  },
};

export const SURFACES = { concrete, plaster, brick, asphalt, paintedMetal, wood, sand };
export type SurfaceName = keyof typeof SURFACES;
