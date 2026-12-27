// Saltline's texture sets on our renderer. Its bake is GLSL, which WebGPU cannot run, so it runs once at load in a
// small off-screen WebGL2 context, in a worker (bakeWorker.ts), and the pixels are handed over as plain textures.
import * as THREE from "three/webgpu";
import {
  attribute,
  color,
  float,
  mix,
  normalMap,
  normalView,
  normalWorldGeometry,
  positionWorld,
  smoothstep,
  texture,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import { SET_DEFS } from "./glsl.ts";
import type { Baked, SetPixels } from "./bakeWorker.ts";
import type { N } from "../noise.ts";
import { codeIn, retried, unlessHung } from "../../core/download.ts";

export interface SaltSet {
  albedo: THREE.Texture;
  orm: THREE.Texture;
  normal: THREE.Texture;
  tile: [number, number];
  bytes: number;
}

function toTexture(px: Uint8Array<ArrayBuffer>, size: number, anisotropy: number): THREE.DataTexture {
  const t = new THREE.DataTexture(px, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
}

/** The baked sheets as textures. */
export const saltSets = (baked: Record<string, SetPixels>, anisotropy: number): Record<string, SaltSet> =>
  Object.fromEntries(
    Object.entries(baked).map(([name, { size, albedo, orm, normal }]) => [
      name,
      {
        albedo: toTexture(albedo, size, anisotropy),
        orm: toTexture(orm, size, anisotropy),
        normal: toTexture(normal, size, anisotropy),
        tile: SET_DEFS[name].tile,
        bytes: (3 * size * size * 4 * 4) / 3,
      },
    ]),
  );

/** Seconds with nothing arriving on any download after which the game stops waiting for the bake. */
export const BAKE_TICKS = 120;

/** The next thing a worker says; its death or an unreadable message fails it. */
const heard = (it: Worker): Promise<Baked> =>
  new Promise((ok, no) => {
    it.onmessage = ({ data }: MessageEvent<Baked>) => ok(data);
    // A module worker's error event carries no message.
    it.onerror = () => no(new Error("its worker could not start or stopped"));
    it.onmessageerror = () => no(new Error("its worker sent sheets that could not be read"));
  });

/** Bakes every set in the worker `make` starts (bakeWorker.ts). The worker starts at once, as a WebGL context waits for
 *  every pipeline the graphics process was asked for before it (4 s on a Windows PC); the bake waits for `go`, called once
 *  the graphics card has answered, so its shaders do not hold up the card's start. A worker that fails is asked for again
 *  as a download is (download.ts retried); one whose context is missing or lost, as when it started before the graphics
 *  process, is started once more. `sets` never fails: null, with the reason reported as a page error, when there is no bake. */
export function bakeIn(
  make: () => Worker,
  say: (line: string) => void = () => {},
): { go(): void; sets: Promise<Record<string, SetPixels> | null> } {
  const cut = new AbortController();
  let worker: Worker | undefined,
    again = true,
    go!: () => void;
  const asked = new Promise<void>((r) => {
    go = r;
  });
  cut.signal.addEventListener("abort", () => worker?.terminate());
  const once = async (): Promise<Record<string, SetPixels> | string> => {
    cut.signal.throwIfAborted();
    let it: Worker | undefined;
    try {
      it = worker = make();
      await codeIn(() => heard(it!));
      const answer = heard(it);
      await Promise.race([asked, answer]);
      it.postMessage(null);
      const data = await answer;
      if ("sets" in data) return data.sets;
      if (!("failed" in data)) throw new Error("its worker started twice");
      if (!data.lost || !again) return data.failed;
    } catch (e) {
      say(`the yard's texture bake: ${e instanceof Error ? e.message : e}`);
      throw e;
    } finally {
      it?.terminate();
    }
    again = false;
    say("the yard's texture bake: no graphics context, asked for once more");
    return once();
  };
  const baked = retried(once, () => cut.signal.aborted);
  const plain = (why: string) => {
    const line = `code yard and dock drawn plain: ${why}`;
    say(line);
    reportError(new Error(line));
    return null;
  };
  // Waited for from `go` on, so a failure before it is reported then.
  baked.catch(() => {});
  const sets = asked
    .then(() => unlessHung(baked, cut, BAKE_TICKS))
    .then(
      (b) => (typeof b === "string" ? plain(b) : b),
      (e: unknown) => plain(e instanceof Error ? e.message : String(e)),
    );
  return { sets, go };
}

/** Saltline's ug entry for a material: which set, paint colour and how it applies, roughness and metal multipliers. */
interface SaltLook {
  set: string;
  tint?: 0 | 1;
  color?: number;
  rough?: number;
  metal?: number;
  vertexColors?: boolean;
  paintAttribute?: boolean;
}

/** Surface nodes a wear pass may replace; `st` is the uv in repeats of the sheet, `orm` the sheet's sample there, `ribs`
 *  how much of the sheet's ribs still shows (1 near, 0 where they are too fine for the pixels). */
export interface SaltSurface {
  st: N;
  orm: N;
  ribs: N;
  col: N;
  rough: N;
  metal: N;
}

/** How much of a sheet's ribs shows at so many ribs a pixel: all from six pixels a rib, none under two and a half. In
 *  between a rib's lit edge lands on one pixel or two by turns, which draws rings; a mipmap leaves it, as the light comes after. */
export const ribsShown = (perPixel: N): N => smoothstep(0.16, 0.4, perPixel).oneMinus();

/** Roughness widened by how fast the shading normal turns across a pixel (Kaplanyan 2016, Filament's constants): a ribbed
 *  sheet's ridges are a few pixels apart, and without it their highlights crawl as the view moves.
 *  Ribs too fine to show spread the shine by the most it allows. */
function specularAA(rough: N, ribs: N): N {
  const du: N = normalView.dFdx(),
    dv: N = normalView.dFdy();
  const a2: N = rough.mul(rough).pow(2),
    kernel: N = du.dot(du).add(dv.dot(dv)).mul(0.3).add(ribs.oneMinus().mul(0.2)).min(0.2);
  return a2.add(kernel).min(1).sqrt().sqrt();
}

/** Its material in node form. Tint 1 is paint over the set's own wear: colour = wear + paint x coverage (alpha). */
export function saltMaterial(
  s: SaltSet,
  look: SaltLook,
  wear?: (k: SaltSurface) => Pick<SaltSurface, "col" | "rough" | "metal">,
): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial();
  const st = uv().div(vec2(s.tile[0], s.tile[1]));
  const a = texture(s.albedo, st),
    orm = texture(s.orm, st);
  // The bake stores colour as its square root; Saltline squares it back in a copy pass.
  const base = a.rgb.mul(a.rgb);
  const c: N = look.paintAttribute ? attribute("paint", "vec3") : color(new THREE.Color(look.color ?? 0xffffff));
  let col: N = look.tint === 1 ? base.add(c.mul(a.a)) : base.mul(c);
  if (look.vertexColors) col = col.mul(attribute("color", "vec3"));
  let k: Pick<SaltSurface, "col" | "rough" | "metal"> = {
    col,
    rough: orm.g.mul(look.rough ?? 1),
    metal: orm.b.mul(look.metal ?? 1),
  };
  const rib = SET_DEFS[look.set].ribs,
    ribs: N = rib ? ribsShown(vec2(st.x.dFdx(), st.x.dFdy()).length().mul(rib.count)) : float(1);
  if (wear) k = wear({ st, orm, ribs, ...k });
  m.colorNode = rib ? k.col.mul(mix(rib.light, 1, ribs)) : k.col;
  m.roughnessNode = specularAA(k.rough.clamp(0.03, 1), ribs);
  m.metalnessNode = k.metal;
  const bump = texture(s.normal, st).rgb;
  m.aoNode = rib ? mix(rib.ao, orm.r, ribs) : orm.r;
  m.normalNode = normalMap(rib ? vec3(mix(0.5, bump.x, ribs), bump.yz) : bump, vec2(1));
  // A sun almost along the wall stripes it with its own shadow map's texels, which the ribs hide: without them the
  // shade is looked up 20 cm out.
  if (rib)
    m.receivedShadowPositionNode = (positionWorld as N).add((normalWorldGeometry as N).mul(ribs.oneMinus().mul(0.2)));
  return m;
}
