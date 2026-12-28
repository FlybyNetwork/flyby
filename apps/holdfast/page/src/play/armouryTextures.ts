// For static embedded model textures only. Materials and their uniforms
// remain independent. Do not use with textures animated or edited at runtime.
import { Texture, UVMapping, type MeshStandardMaterial } from "three/webgpu";
import { GLTFLoader, type GLTFParser } from "three/addons/loaders/GLTFLoader.js";
import { readLighter } from "./armouryLighter.ts";

const surfaces = ["map", "normalMap", "aoMap", "roughnessMap", "metalnessMap", "emissiveMap"] as const;
type Surface = Partial<Record<(typeof surfaces)[number], Texture | null>>;

function signature(t: Texture, digest: string) {
  const { width, height } = t.image as { width: number; height: number };
  return JSON.stringify([
    digest,
    width,
    height,
    t.channel,
    t.mapping,
    t.wrapS,
    t.wrapT,
    t.magFilter,
    t.minFilter,
    t.anisotropy,
    t.format,
    t.internalFormat,
    t.type,
    t.colorSpace,
    t.generateMipmaps,
    t.premultiplyAlpha,
    t.flipY,
    t.unpackAlignment,
    t.matrixAutoUpdate,
    t.offset.toArray(),
    t.repeat.toArray(),
    t.center.toArray(),
    t.rotation,
    t.matrix.toArray(),
  ]);
}

// Only keep weak references across loads. Disposal must retire the entry
// even if an old scene is still reachable from an in-flight render.
export class WeaponTextures {
  private readonly known = new Map<string, WeakRef<Texture>>();

  share(t: Texture, digest: string): Texture {
    if (!digest || t.mapping !== UVMapping || !t.image || t.isRenderTargetTexture || t.onUpdate || t.mipmaps.length)
      return t;
    const key = signature(t, digest);
    const entry = this.known.get(key)?.deref();
    if (entry && signature(entry, digest) === key && !entry.onUpdate) return entry;
    const ref = new WeakRef(t);
    this.known.set(key, ref);
    const retire = () => {
      if (this.known.get(key) === ref) this.known.delete(key);
      t.removeEventListener("dispose", retire);
    };
    t.addEventListener("dispose", retire);
    return t;
  }

  async collect(parser: GLTFParser) {
    // Neutralise the blue cast of the original steel maps once at load.
    // Keep the colour on the material, never on a shared texture. Only
    // untinted maps are eligible, so a painted variant keeps its finish.
    for (const [object, reference] of parser.associations) {
      if (reference?.materials === undefined) continue;
      const m = object as MeshStandardMaterial;
      if (!m.isMeshStandardMaterial || !m.map || m.color.r !== 1 || m.color.g !== 1 || m.color.b !== 1) continue;
      switch (m.name.replace(/\.001$/, "")) {
        case "MI_TFA_Pistol_01":
          m.color.setRGB(1.085, 1, 0.92);
          break;
        case "MI_TFA_AR_01":
          m.color.setRGB(0.69, 0.71, 0.75);
          break;
        case "MI_TFA_AR_02":
          m.color.setRGB(0.81, 0.82, 0.84);
          break;
        case "MI_TFA_AR_03":
          m.color.setRGB(0.63, 0.66, 0.69);
          // Raise the sampled roughness on polished rail edges. Leave
          // untextured and already adjusted materials alone.
          if (m.roughnessMap && m.roughness === 1) m.roughness = 1.45;
          break;
        case "SM_Muzzle_Suppressor_RifleCompact":
          m.color.setRGB(1.035, 0.99, 0.935);
          break;
        case "M_Sniper_02":
          m.color.setRGB(1.05, 1, 0.945);
          break;
        case "M_Sniper_03":
          m.color.setRGB(0.72, 0.64, 0.545);
          break;
        case "SM_Optic_LPVO_1_6x":
          m.color.setRGB(1.09, 1, 0.85);
          break;
      }
    }
    if (!globalThis.crypto?.subtle) return;
    const hashes = new Map<number, Promise<string>>();
    const pending: Promise<void>[] = [];
    for (const [material, reference] of parser.associations) {
      if (reference?.materials === undefined) continue;
      const m = material as Surface;
      for (const slot of surfaces) {
        const t = m[slot];
        if (!t?.isTexture) continue;
        const index = parser.associations.get(t)?.textures;
        if (index === undefined) continue;
        const spec = parser.json.textures[index];
        // Do not guess which image the decoder selected for a fallback.
        if (
          spec.extensions &&
          (spec.source !== undefined || Object.keys(spec.extensions).some((k) => k !== "EXT_texture_webp"))
        )
          continue;
        const image = parser.json.images?.[spec.source ?? spec.extensions?.EXT_texture_webp?.source];
        const view = image?.bufferView;
        if (!Number.isInteger(view) || image.uri || !["image/png", "image/jpeg", "image/webp"].includes(image.mimeType))
          continue;
        if (!hashes.has(view))
          hashes.set(
            view,
            parser
              .getDependency("bufferView", view)
              .then((bytes: ArrayBuffer) => crypto.subtle.digest("SHA-256", bytes))
              .then((d: ArrayBuffer) => Array.from(new Uint8Array(d)).join(".")),
          );
        pending.push(
          hashes.get(view)!.then((hash) => {
            if (m[slot] === t) m[slot] = this.share(t, image.mimeType + "/" + hash);
          }),
        );
      }
    }
    await Promise.all(pending);
  }
}

const library = new WeaponTextures();
export class WeaponLoader extends GLTFLoader {
  constructor() {
    super(undefined);
    this.register((parser) => ({
      name: "HoldfastWeaponTextures",
      afterRoot: async (gltf) => {
        await Promise.all([library.collect(parser), readLighter(gltf)]);
      },
    }));
  }
}
