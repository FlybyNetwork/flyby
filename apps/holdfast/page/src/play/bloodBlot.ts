// The picture of blood on the ground: how much of it lies at each point, a ragged pool, soft at its edge and thin in
// places, with drops thrown off it. Drawn once a session; the ground's blots (range.ts) share the few of them.
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, SRGBColorSpace } from "three/webgpu";

const BLOT_PX = 128;
const RED = [0x4a, 0x05, 0x05],
  THICK = 0.9;

/** Cover 0..1 at each of `n` by `n` points for blot `seed`; none at the border, so its square never shows. */
export function blotCover(seed: number, n = BLOT_PX): Float32Array {
  let s = ((seed + 1) * 0x9e3779b1) >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  // x, y and radius in halves of the square: lobes that run together, then drops, smaller the further out.
  const lobes = Array.from({ length: 9 }, () => {
    const a = rnd() * 2 * Math.PI,
      d = 0.3 * Math.sqrt(rnd());
    return [Math.cos(a) * d, Math.sin(a) * d, 0.1 + 0.13 * rnd()];
  });
  const drops = Array.from({ length: 26 }, () => {
    const a = rnd() * 2 * Math.PI,
      d = 0.45 + 0.43 * rnd();
    return [Math.cos(a) * d, Math.sin(a) * d, 0.02 + 0.05 * rnd() * (1.1 - d)];
  });
  const waves = Array.from({ length: 6 }, (_, i) => [3 + 2.2 * i, rnd() * 7, rnd() * 7, rnd() * 2 * Math.PI]);
  const step = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const out = new Float32Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = ((i + 0.5) / n) * 2 - 1,
        y = ((j + 0.5) / n) * 2 - 1;
      let rough = 0;
      for (const [f, px, py, turn] of waves)
        rough +=
          (Math.sin((x * Math.cos(turn) + y * Math.sin(turn)) * f * 2 + px) *
            Math.sin((y * Math.cos(turn) - x * Math.sin(turn)) * f * 2 + py)) /
          6;
      let pool = 0,
        drop = 0;
      for (const [cx, cy, r] of lobes) pool += Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (r * r));
      for (const [cx, cy, r] of drops) drop = Math.max(drop, 1 - step(0.2, 1.8, Math.hypot(x - cx, y - cy) / r));
      const body = step(0.42, 0.95, pool + rough * 1.2) * (0.8 + 0.2 * step(0.9, 2.4, pool));
      out[j * n + i] = Math.max(body, drop * 0.85) * (1 - step(0.88, 0.97, Math.hypot(x, y)));
    }
  return out;
}

export function blotMap(seed: number): DataTexture {
  const cover = blotCover(seed),
    px = new Uint8Array(cover.length * 4);
  cover.forEach((c, k) => {
    px.set(RED, k * 4);
    px[k * 4 + 3] = Math.round(255 * THICK * c);
  });
  const map = new DataTexture(px, BLOT_PX, BLOT_PX, RGBAFormat);
  map.colorSpace = SRGBColorSpace;
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return map;
}
