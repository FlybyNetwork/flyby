import * as THREE from "three/webgpu";
import {
  texture,
  attribute,
  positionWorld,
  cameraPosition,
  normalWorldGeometry,
  transformNormalToView,
  vec2,
  vec3,
  float,
  int,
  mix,
  smoothstep,
  mx_noise_float,
  dot,
  dFdx,
  dFdy,
  select,
} from "three/tsl";
import type { N } from "./noise.ts";
import { SEA } from "../sim/island.ts";
import { swash } from "./sea.ts";
import { earlyFetches } from "../core/early.ts";

/** The ground's surfaces, with each set's size in metres, how it lies and how its normals are packed. */
const LAYERS = {
  grass: { set: "leafy_grass", nrm: "jpg", size: 2.6, rough: 0.95, bump: 0.8, tone: 1 },
  litter: { set: "dry_decay_leaves", nrm: "jpg", size: 2, rough: 0.9, bump: 1, tone: 0.9 },
  path: { set: "rocky_trail", nrm: "webp", size: 2, rough: 0.95, bump: 0.9, tone: 1 },
  rock: { set: "cliff_side", nrm: "webp", size: 7, rough: 0.85, bump: 1.4, tone: 1 },
  bed: { set: "ganges_river_pebbles", nrm: "webp", size: 2.16, rough: 0.5, bump: 1.2, tone: 0.9 },
  sand: { set: "coast_sand_01", nrm: "jpg", size: 3, rough: 0.9, bump: 0.6, tone: 1 },
};

/** The files the ground material reads, built from the raw sets. */
const GROUND_FILES = Object.values(LAYERS).flatMap(({ set, nrm }) => [`${set}-col.webp`, `${set}-nrm.${nrm}`]);

/** Fetches a built file, refusing anything the server sends that is not `kind` (a missing file comes back as the page), so a
 *  copy without it stops at start-up naming the file. */
export async function fetchBuilt(path: string, kind: string): Promise<Response> {
  const res = await fetch(path),
    type = res.headers.get("content-type") ?? "nothing";
  if (!res.ok || !type.startsWith(kind)) throw new Error(`${path} is missing (the server sent ${res.status} ${type})`);
  return res;
}

const builtPictures = earlyFetches<Blob>();
const builtPicture = (path: string) => () => fetchBuilt(path, "image/").then((r) => r.blob());
/** Starts fetching a built picture that loadBuiltTexture will be asked for. */
export const fetchBuiltEarly = (path: string): void => builtPictures.start(path, builtPicture(path));

/** A built picture as a texture (`fetchBuilt` says what is missing). */
export async function loadBuiltTexture(path: string): Promise<THREE.Texture> {
  // Unpremultiplied, so colour under no alpha survives (the hole atlas's normal half has none). The bitmap is flipped
  // as it is made: WebGL ignores a texture's flipY for a bitmap, so leaving it to the upload turns it upside down there.
  const texture = new THREE.Texture(
    await createImageBitmap(await builtPictures.take(path, builtPicture(path)), {
      premultiplyAlpha: "none",
      imageOrientation: "flipY",
    }),
  );
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

/** One ground picture: a layer of the array its kind and size share. */
export type GroundMap = { array: THREE.DataArrayTexture; layer: number };

/** Loads the ground's textures, so a copy without them stops at start-up instead of drawing black ground. They go into one
 *  array per kind and size: twelve textures in one material and its lights pass WebGPU's 16 a shader stage. */
export async function loadGroundTextures(): Promise<Map<string, GroundMap>> {
  const pictures = await Promise.all(
    GROUND_FILES.map(async (file) => (await loadBuiltTexture(`/textures/ground/${file}`)).image as ImageBitmap),
  );
  const groups = new Map<string, number[]>();
  pictures.forEach((p, i) => {
    const key = `${GROUND_FILES[i].endsWith("-col.webp")} ${p.width}x${p.height}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const maps = new Map<string, GroundMap>();
  for (const [key, of] of groups) {
    const { width: w, height: h } = pictures[of[0]],
      data = new Uint8Array(w * h * 4 * of.length),
      ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;
    const array = new THREE.DataArrayTexture(data, w, h, of.length);
    of.forEach((i, layer) => {
      ctx.drawImage(pictures[i], 0, 0);
      data.set(ctx.getImageData(0, 0, w, h).data, layer * w * h * 4);
      pictures[i].close();
      maps.set(GROUND_FILES[i], { array, layer });
    });
    array.wrapS = array.wrapT = THREE.RepeatWrapping;
    array.magFilter = THREE.LinearFilter;
    array.minFilter = THREE.LinearMipmapLinearFilter;
    array.generateMipmaps = true;
    array.anisotropy = 8;
    if (key.startsWith("true")) array.colorSpace = THREE.SRGBColorSpace;
    // The pixels are on the card once sent; nothing sends them again.
    array.onUpdate = () => {
      array.image.data = null;
    };
    array.needsUpdate = true;
  }
  return maps;
}

const sat = (x: N) => x.clamp(0, 1);
const ROT = [Math.cos(0.65), Math.sin(0.65)];
const turn = (x: N, y: N): N => vec2(x.mul(ROT[0]).sub(y.mul(ROT[1])), x.mul(ROT[1]).add(y.mul(ROT[0])));
const LUMA = vec3(0.3, 0.59, 0.11);

/** The island's one ground material. What lies where is read from the land's shape: steepness, stream bed, path and litter
 *  from the `ground` attribute; distance to the sea, hollowness and gathered rain from `land`; height from the position. */
export function groundMaterial(textures: Map<string, GroundMap>): THREE.MeshStandardNodeMaterial {
  const load = (file: string): GroundMap => textures.get(file)!;
  const at = (m: GroundMap, uv: N, level?: number): N => texture(m.array, uv, level).depth(int(m.layer));
  const p = positionWorld.xz,
    y = positionWorld.y,
    g: N = attribute("ground", "vec4"),
    land: N = attribute("land", "vec3");
  const slope: N = g.x,
    shore: N = land.x,
    hollow: N = land.y,
    flow: N = land.z,
    above: N = y.sub(SEA);
  const dist = positionWorld.distance(cameraPosition);
  const noise = (scale: number, seed: number): N =>
    mx_noise_float(vec3(p.mul(scale), seed))
      .mul(0.5)
      .add(0.5);
  // Two scales of the same set, the second turned and four times larger, mixed by a slow noise: no repeat a player can count.
  const n1 = noise(0.045, 0),
    n2 = noise(0.23, 3.1);
  // Patches a field, a hillside and a stretch of coast wide, so the island from the air is a patchwork and not one tone.
  const m1 = noise(0.0025, 11),
    m2 = noise(0.009, 5),
    m3 = noise(0.03, 9);
  const far = sat(
    n1
      .sub(0.4)
      .mul(0.5)
      .add(smoothstep(15, 50, dist)),
  );
  // Past this the set's average colour stands in, so the far ground neither shimmers nor shows the tiling.
  const flat = smoothstep(90, 260, dist);
  const big = turn(p.x, p.y);

  // A read whose result is mixed in at weight zero where `skip` holds samples the set's smallest mip there instead: one
  // cached texel in place of an anisotropic footprint, and the picture is the same.
  const read = (t: GroundMap, uv: N, skip: N | null): N => {
    if (!skip) return at(t, uv);
    const k = select(skip, float(4096), float(1));
    return at(t, uv).grad(dFdx(uv).mul(k), dFdy(uv).mul(k));
  };
  const gone = flat.greaterThanEqual(1),
    either = (x: N | undefined, y: N): N => (x ? x.or(y) : y);

  type Layer = { col: N; n: N; h: N; rough: N };
  // `off`: where the layer's weight is zero, so none of its reads are seen.
  const sample = (l: (typeof LAYERS)[keyof typeof LAYERS], off?: N): Layer => {
    const col = load(`${l.set}-col.webp`),
      nrm = load(`${l.set}-nrm.${l.nrm}`);
    // (x, -z) so the map's right and up are the world's east and north: a right-handed frame about +y.
    const a = vec2(p.x, p.y.negate()).div(l.size),
      b = vec2(big.x, big.y.negate()).div(l.size * 4.2);
    // The colour is the set's average past `flat`; the normal and height are read there still.
    const nA = either(off, far.greaterThanEqual(1)),
      nB = either(off, far.lessThanEqual(0));
    const c: N = mix(read(col, a, nA.or(gone)).rgb, read(col, b, nB.or(gone)).rgb, far);
    const ta: N = read(nrm, a, nA).rgb,
      tb: N = read(nrm, b, nB).rgb,
      sa: N = ta.xy.mul(2).sub(1),
      sb: N = tb.xy.mul(2).sub(1);
    // `b`'s map lies turned, so its slope is turned the same way to lean in `a`'s frame.
    const t: N = mix(sa, turn(sb.x, sb.y), far);
    return {
      col: mix(c, at(col, vec2(0.5), 10).rgb, flat).mul(l.tone),
      n: vec3(t.x, 0, t.y.negate()).mul(l.bump),
      h: mix(ta.z, tb.z, far),
      rough: float(l.rough),
    };
  };
  // Rock is cast from the three axes, so a cliff is not one stretched sheet; on its sides the set's beds lie level.
  const triplanar = (l: typeof LAYERS.rock, off: N): Layer => {
    const col = load(`${l.set}-col.webp`),
      nrm = load(`${l.set}-nrm.${l.nrm}`),
      q: N = positionWorld.div(l.size);
    const w0: N = normalWorldGeometry.abs().pow(vec3(4)),
      w: N = w0.div(w0.x.add(w0.y).add(w0.z));
    const uvx = vec2(q.z, q.y),
      uvz = vec2(q.x, q.y),
      uvy = vec2(q.x, q.z.negate());
    const offC = off.or(gone),
      cr = (uv: N) => read(col, uv, offC).rgb,
      nr = (uv: N) => read(nrm, uv, off).rgb.mul(2).sub(1);
    const c: N = cr(uvx).mul(w.x).add(cr(uvz).mul(w.z)).add(cr(uvy).mul(w.y));
    const tx: N = nr(uvx),
      tz: N = nr(uvz),
      ty: N = nr(uvy);
    const n = vec3(0, tx.y, tx.x)
      .mul(w.x)
      .add(vec3(tz.x, tz.y, 0).mul(w.z))
      .add(vec3(ty.x, 0, ty.y.negate()).mul(w.y));
    const h = tx.z.mul(w.x).add(tz.z.mul(w.z)).add(ty.z.mul(w.y)).mul(0.5).add(0.5);
    return { col: mix(c, at(col, vec2(0.5), 10).rgb, flat), n: n.mul(l.bump), h, rough: float(l.rough) };
  };

  const ragged = n2.sub(0.5).mul(0.5);
  // Grass is lush in hollows, along where rain gathers and low down; it dries on crests and high ground, in drifts.
  const grass = sample(LAYERS.grass);
  const lush = sat(
    hollow
      .mul(0.3)
      .add(flow.sub(3).mul(0.06))
      .sub(y.div(220))
      .add(m2.sub(0.5).mul(1.1))
      .add(m1.sub(0.5).mul(0.7))
      .add(n1.sub(0.5).mul(0.4))
      .add(0.62),
  );
  let col: N = mix(grass.col.mul(vec3(0.98, 0.93, 0.62)), grass.col.mul(vec3(0.5, 0.9, 0.4)), lush);
  col = col.mul(mix(0.84, 1.1, m3));
  let nrm: N = grass.n,
    h: N = grass.h,
    rough: N = grass.rough;
  // Each layer covers what is under it where its weight and its own height say so: stones and leaves poke through first.
  const over = (l: Layer, w: N, sharp = 1) => {
    const t = sat(w.mul(2).sub(1).add(l.h).sub(h.mul(0.3)).mul(sharp));
    col = mix(col, l.col, t);
    nrm = mix(nrm, l.n, t);
    h = mix(h, l.h, t);
    rough = mix(rough, l.rough, t);
  };

  // Damp ground where water gathers on the flat: the gully floor, the valley's foot, the bay head.
  const damp = sat(smoothstep(8, 12, flow.add(n1.mul(2)).add(hollow.mul(0.5))).mul(smoothstep(0.5, 0.25, slope)));
  col = mix(col, col.mul(vec3(0.6, 0.64, 0.56)), damp.mul(0.85));
  rough = mix(rough, float(0.7), damp);

  // Each layer's weights first, so its reads are skipped where they are all zero (`read`).
  const none = (...ws: N[]) => ws.map((w) => w.lessThanEqual(0)).reduce((x, y) => x.and(y));
  const wLitter = sat(g.w.add(smoothstep(0.7, 0.85, n1).mul(0.6)).add(ragged));
  const wScree = sat(smoothstep(0.42, 0.7, slope.add(ragged.mul(0.5)).add(m3.sub(0.5).mul(0.25)))),
    wPath = sat(smoothstep(0.25, 0.75, g.z.add(ragged)));
  const tide = above.sub(1.1).add(n1.sub(0.5).mul(0.9)).add(m3.sub(0.5).mul(0.6));
  const beach = sat(
    smoothstep(4.5, 2, above.add(n1.sub(0.5).mul(2.5)).add(ragged.mul(2)))
      .mul(smoothstep(90, 40, shore))
      .mul(smoothstep(0.6, 0.35, slope)),
  );
  const wShingle = sat(
      smoothstep(0.35, 0, tide.abs())
        .mul(smoothstep(0.5, 0.7, n2.add(m2.mul(0.3))))
        .mul(beach),
    ),
    wBed = sat(g.y.add(ragged.mul(0.6)));

  over(sample(LAYERS.litter, none(wLitter)), wLitter);
  const path = sample(LAYERS.path, none(wScree, wPath)),
    bed = sample(LAYERS.bed, none(wScree, wShingle, wBed));
  // Scree and bare earth on the steeper slopes: the trail's grit with the pebbles, greyed.
  const scree: Layer = {
    col: mix(path.col, bed.col, smoothstep(0.35, 0.75, n2)).mul(vec3(0.93, 0.94, 0.98)),
    n: mix(path.n, bed.n, n2),
    h: path.h,
    rough: float(0.9),
  };
  over(scree, wScree);
  over(path, wPath);

  // The shore: dry sand above the tide, a strand of shingle and wrack at the tide line, wet dark sand below it.
  const sand = sample(LAYERS.sand, none(beach));
  const wet = smoothstep(0.15, -0.25, tide);
  sand.col = mix(sand.col.mul(vec3(1.4, 1.33, 1.16)), sand.col.mul(vec3(0.66, 0.62, 0.56)), wet);
  sand.rough = mix(float(0.92), float(0.38), wet);
  over(sand, beach);
  over(bed, wShingle, 2);
  col = mix(col, col.mul(vec3(0.55, 0.5, 0.42)), smoothstep(0.12, 0, tide.sub(0.25).abs()).mul(beach).mul(0.7));
  // The strip the sea's breath has just left: darker and glossy, up to where the foam reaches.
  const film = smoothstep(0.5, 0, above.div(slope.max(0.012)).sub(swash(p).mul(3))).mul(smoothstep(0.6, 0.35, slope));
  col = mix(col, col.mul(vec3(0.6, 0.6, 0.62)), film.mul(0.8));
  rough = mix(rough, float(0.32), film);

  // Rock on cliffs, the summit and bare crests, in beds of warm and grey stone; grass keeps the cracks where it thins out.
  const bare = slope
    .add(ragged.mul(0.6))
    .add(m2.sub(0.5).mul(0.3))
    .add(smoothstep(70, 105, y).mul(0.35))
    .add(smoothstep(-1.5, -4, hollow).mul(0.3));
  const wRock = sat(smoothstep(0.72, 1.05, bare)),
    rock = triplanar(LAYERS.rock, none(wRock));
  const beds: N = mx_noise_float(vec3(p.mul(0.006), y.mul(0.32)))
    .mul(0.5)
    .add(0.5);
  const stone = mix(vec3(dot(rock.col, LUMA)), rock.col, mix(0.06, 0.38, m1));
  rock.col = stone
    .mul(vec3(1.22, 1.28, 1.4))
    .mul(mix(0.74, 1.14, beds))
    .mul(mix(0.85, 1.08, m2));
  over(rock, wRock, 2.5);
  over(bed, wBed);

  const m = new THREE.MeshStandardNodeMaterial();
  m.colorNode = col;
  m.roughnessNode = rough;
  m.aoNode = mix(0.55, 1, sat(h.mul(1.6)));
  const bump = mix(1, 0.25, smoothstep(20, 90, dist));
  m.normalNode = transformNormalToView(normalWorldGeometry.add(nrm.mul(bump)).normalize());
  return m;
}
