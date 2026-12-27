import { artworkLibrary } from "./armouryArtwork.ts";
import { rigidCopy } from "./armouryDetails.ts";
import { DOT_FILES } from "./armouryRuntime.ts";
import type { PreparedFit } from "./armourySelection.ts";
import { dressSupport } from "./armourySupport.ts";
import { carriedRounds } from "./infimaViewReload.ts";
import { showOptic } from "./armouryScope.ts";
// Which model each weapon shows and how it is held. Every model is laid out like the pistol (barrel along -z, the web
// of the gun hand at the same point), so one mount in the hand serves them all.
import * as THREE from "three/webgpu";
import { WeaponLoader as GLTFLoader } from "./armouryTextures.ts";

const EVERY_MODEL: Record<string, Model> = { warden: { file: "m4a1", third: "infima_rifle" } };
/** A weapon's model, its hold and, where the body and others carry another model than first person shows, that one. */
interface Model {
  file: string;
  third?: string;
}
export interface Drawable {
  models: Record<string, Model>;
  skins: Record<string, string[]>;
}
const DRAWN: Drawable = { models: EVERY_MODEL, skins: {} };
export const drawable = (): Drawable => DRAWN;
/** Whether a weapon may be put in the hands: a gun key, the address and the Welcome give only one the build draws. */
/** The model and hold a weapon is drawn with: one the build cannot draw, or an unknown one, is the rifle. */
export const modelFor = (id: string | undefined, d = DRAWN) => (id !== undefined && d.models[id]) || d.models.warden;
/** The model the body and others carry for a weapon's look: its own look is its third-person model where it has one. */
// Third-person models whose file did not load (a copy where the bake has not run): the weapon keeps its own model.
const UNBUILT = new Set<string>();
export const seenAs = (id: string | undefined, file: string, d = DRAWN, unbuilt: ReadonlySet<string> = UNBUILT) => {
  const m = id === undefined ? undefined : d.models[id];
  return m?.third && file === m.file && !unbuilt.has(m.third) ? m.third : file;
};
export interface Sockets {
  muzzle: THREE.Object3D;
  aim: THREE.Object3D;
  fore: THREE.Object3D | null;
  /** The magazine's parts and where they sit when seated. */
  mags: { part: THREE.Object3D; rest: THREE.Vector3 }[];
}

/** What is fitted to the gun in hand. */
export type Fit = PreparedFit;

export interface Armoury {
  /** Shows one model in a gun holder (the pistol's scene as mounted in a hand) and hides the rest, with what is
   *  fitted to it. Returns its sockets. */
  show(holder: THREE.Object3D, file: string, fit?: Fit): Sockets;
  /** Shows a selected model in another player's gun holder, an empty mounted as
   *  the pistol is: the shown gun is its only child, so a body carries nothing hidden. Returns its sockets. */
  showOther(holder: THREE.Object3D, file: string): Sockets;
  /** Loads a test look, which is fetched only when asked for. */
  ready(file: string): Promise<void>;
  /** Whether a look's model has arrived. */
  has(file: string): boolean;
}

/** A reload seen on the gun: the magazine drops out of the well, is away for a moment, and a fresh one is pushed home.
 *  `progress` runs 0 to 1, or is negative when no reload is under way. Returns whether the hand should be on it. */
export function reloadMove(sockets: Sockets, progress: number, empty = false): boolean {
  const out = THREE.MathUtils.smoothstep(progress, 0.14, 0.3),
    back = THREE.MathUtils.smoothstep(progress, 0.5, 0.68);
  const away = progress < 0 ? 0 : Math.min(out, 1 - back);
  for (const m of sockets.mags) {
    m.part.position.copy(m.rest).y -= 0.2 * away;
    m.part.visible = away < 0.98;
    // The old one shows a round only while it holds one, the fresh one always.
    const round = m.part.getObjectByName("loadedRound");
    if (round) round.visible = progress < 1 && progress >= (empty ? 0.4 : 0);
  }
  return progress > 0.08 && progress < 0.74 && sockets.mags.length > 0;
}

// One small linear-light texture shared by all views. A bright two-pixel
// centre stays distinct from the red falloff without a screen-space pass.
function markerMaterial() {
  const size = 64,
    pixels = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const x = (((i % size) + 0.5) * 2) / size - 1;
    const y = ((Math.floor(i / size) + 0.5) * 2) / size - 1;
    const r2 = x * x + y * y;
    const core = Math.exp(-r2 * 105);
    const red = Math.exp(-r2 * 21);
    const glow = Math.exp(-r2 * 5.5);
    pixels[i * 4] = Math.round(255 * (0.12 + 0.88 * red));
    pixels[i * 4 + 1] = Math.round(255 * (0.004 * red + 0.54 * core));
    pixels[i * 4 + 2] = Math.round(255 * (0.002 * red + 0.33 * core));
    pixels[i * 4 + 3] = Math.round(
      255 * Math.min(1, 1.5 * red + 0.45 * glow) * (1 - THREE.MathUtils.smoothstep(r2, 0.65, 1)),
    );
  }
  const map = new THREE.DataTexture(pixels, size, size);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const material = new THREE.MeshBasicMaterial({
    // Discard the transparent border before the game's other render targets
    // can write a square of normals, velocity and surface colour.
    map,
    color: new THREE.Color(9, 9, 9),
    transparent: true,
    alphaTest: 0.035,
    blending: THREE.NormalBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  material.forceSinglePass = true;
  return material;
}
const GLOW = markerMaterial();
// How far above the iron sights the red dot's window stands, metres.
const RAISED = 0.034;

// Each gun holder's mount as first shown (the pistol's), before any gun's own turn of it.
const mounted = new WeakMap<THREE.Object3D, THREE.Matrix4>();
const _mount = new THREE.Matrix4(),
  _by = new THREE.Matrix4();
/** Mounts the holder for the gun shown in it. A gun laid out with its barrel on the holder's -z but held otherwise in the
 *  hand carries that turn as `mount`: the holder takes it, so the hand holds the gun as its
 *  pack does and the holder's -z, which the aim and the watch read, stays the barrel. */
function mount(holder: THREE.Object3D, shown: THREE.Object3D): void {
  let base = mounted.get(holder);
  if (!base)
    mounted.set(holder, (base = new THREE.Matrix4().compose(holder.position, holder.quaternion, holder.scale)));
  if (shown.userData.mount === undefined) {
    let by: number[] | null = null;
    shown.traverse((o) => {
      by ??= o.userData.mount ?? null;
    });
    shown.userData.mount = by;
  }
  _mount.copy(base);
  if (shown.userData.mount) _mount.multiply(_by.fromArray(shown.userData.mount as number[]));
  _mount.decompose(holder.position, holder.quaternion, holder.scale);
}

// Surface height in socket coordinates. This is sampled on selection only.
function surfaceAt(aim: THREE.Object3D, parent: THREE.Object3D | null, z: number, clamp: boolean) {
  if (!parent) return;
  parent.updateWorldMatrix(true, true);
  // A single ray can land in the slot between rail teeth. Reuse the
  // same traversal and refreshed skin bounds for all three rays.
  const origins = (clamp ? [z, z - 0.005, z + 0.005] : [z]).map((at) =>
    new THREE.Vector3(0, RAISED, at).applyMatrix4(aim.matrixWorld),
  );
  const down = new THREE.Vector3(0, -1, 0).transformDirection(aim.matrixWorld);
  const scale = aim.getWorldScale(new THREE.Vector3()).y;
  const ray = new THREE.Raycaster(origins[0].clone(), down, 0, 0.12 * scale);
  const hits: THREE.Intersection[] = [];
  let surface: number | undefined;
  parent.traverseVisible((o) => {
    if (!(o as THREE.Mesh).isMesh || o.name.startsWith("fit:")) return;
    // Switching artwork after a seek can happen before a render. Three
    // refreshes the skin's inverse bind only through updateMatrixWorld.
    // Its ray bounds also belong to the previously drawn pose.
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) {
      const mesh = o as THREE.SkinnedMesh;
      mesh.updateMatrixWorld(true);
      mesh.computeBoundingSphere();
      if (mesh.boundingBox) mesh.computeBoundingBox();
    }
    // Shadow-only and merged source parts retain their mounting geometry.
    // Query the mesh directly without changing draw layers. Hits are unsorted.
    for (const origin of origins) {
      ray.ray.origin.copy(origin);
      hits.length = 0;
      o.raycast(ray, hits);
      for (const hit of hits)
        if (hit.distance < ray.far) {
          ray.far = hit.distance;
          surface = RAISED - hit.distance / scale;
        }
    }
  });
  return surface;
}

// A rail clamp has two low jaws. Only its inside face sits on the crest.
// Sample the centre of the actual rigid shell once on selection. A flat
// foot, open frame or unrecognised deep cavity keeps the flat datum.
const clampProfiles = new WeakMap<THREE.Object3D, number>();
function bridgeRise(shell: THREE.Object3D, box: THREE.Box3, z: number) {
  if (box.min.x > -0.01 || box.max.x < 0.01 || box.max.z - box.min.z < 0.02) return 0;
  const ray = new THREE.Raycaster(new THREE.Vector3(0, box.min.y - 0.001, z), new THREE.Vector3(0, 1, 0), 0, 0.005);
  const hits: THREE.Intersection[] = [];
  const low = (x: number) => {
    let bottom = Infinity;
    for (const offset of [0, -0.008, 0.008]) {
      ray.ray.origin.set(x, box.min.y - 0.001, z + offset);
      hits.length = 0;
      ray.intersectObject(shell, true, hits);
      if (hits.length) bottom = Math.min(bottom, hits[0].distance - 0.001);
    }
    return bottom;
  };
  const rise = low(0);
  // The long rail family has 1.8–2 mm jaws. The shallow channel in
  // the pistol plate is a relief, not a clamp on a toothed rail.
  if (rise < 0.0015 || rise > 0.0025) return 0;
  return low(-0.012) < 0.00025 && low(0.012) < 0.00025 ? rise : 0;
}

const dotShape = new THREE.PlaneGeometry(0.0052, 0.0052);
const plainMarker = new THREE.Mesh(dotShape, GLOW);
/** Each instance owns its visibility and marker. Preview clones share geometry and materials. */
export function fitTo(aim: THREE.Object3D, fit: Fit, parent = aim.parent, displayOffset = 0): THREE.Object3D {
  if (fit.dot && !fit.dotModel) throw Error("Missing selected dot artwork");
  let dot = aim.getObjectByName("fit:dot");
  // A scripted toggle must exist in the pose tape from the first sample.
  if (!fit.dotModel) {
    if (dot) dot.visible = false;
    return aim;
  }
  if (dot && dot.userData.source !== fit.dotModel.uuid) {
    dot.removeFromParent();
    aim.getObjectByName("fit:eye")?.removeFromParent();
    dot = undefined;
  }
  if (!dot) {
    dot = new THREE.Group();
    dot.name = "fit:dot";
    dot.position.set(0, RAISED, -0.07);
    const shell = rigidCopy(aim, fit.dotModel, "window");
    shell.name = "fit:preview";
    const box = new THREE.Box3().setFromObject(shell, true);
    if (box.isEmpty()) throw Error("Preview has no supporting surface");
    const z = (box.min.z + box.max.z) / 2,
      centre = dot.position.z + z;
    let rise = clampProfiles.get(fit.dotModel);
    if (rise === undefined) {
      rise = bridgeRise(shell, box, z);
      clampProfiles.set(fit.dotModel, rise);
    }
    const support = surfaceAt(aim, parent, centre, rise > 0);
    if (support === undefined) throw Error("Preview has no supporting surface");
    // The old single-ray clearance compensates for the slot under a
    // flat plate. A sampled crest already includes that clearance.
    dot.position.y = support - box.min.y + (rise ? -rise : displayOffset);
    dot.userData.source = fit.dotModel.uuid;
    dot.userData.aspect = (box.max.y - box.min.y) / Math.max(1e-6, box.max.x - box.min.x);
    dot.add(shell);
    // Clear the previous aim offset, visibility and user-selected style.
    // The caller applies current preferences after fitting the artwork.
    const point = rigidCopy(aim, plainMarker, "marker").copy(plainMarker, false);
    point.name = "fit:reticle";
    dot.add(point);
    const eye = new THREE.Object3D();
    eye.name = "fit:eye";
    eye.position.y = dot.position.y;
    aim.add(eye);
    dot.traverse((o) => {
      o.frustumCulled = false;
    });
    aim.add(dot);
  }
  dot.visible = fit.dot;
  return fit.dot ? aim.getObjectByName("fit:eye")! : aim;
}

/** Takes out the parts a model ships but does not wear (another handguard, a folded sight), marked `hidden` by its build. */
export function fitted(gun: THREE.Object3D): THREE.Object3D {
  const spare: THREE.Object3D[] = [];
  gun.traverse((o) => {
    if (o.userData.hidden) spare.push(o);
  });
  for (const o of spare) {
    // The replacement magazine reveals its contents during the exchange.
    if (o.name === "loadedRound") o.visible = false;
    else o.removeFromParent();
  }
  // The exterior cut enclosed two patches of the underlying shell.
  // These belong to the same surfaces as in the foreground. Keep them
  // on the moving host when swapping sights or joining remote meshes.
  for (const [detail, surface, parent] of [
    ["sight_front", "MI_TFA_AR_03", "handguard"],
    ["sight_rear", "MI_TFA_Pistol_01", "slide"],
  ]) {
    const part = gun
      .getObjectByName(detail)
      ?.children.find((o) => (o as THREE.Mesh<THREE.BufferGeometry, THREE.Material>).material?.name === surface);
    if (!part) continue;
    const host = gun.getObjectByName(parent);
    if (!host) throw Error("Missing support for " + surface);
    host.attach(part);
    part.name = parent + "_detail";
  }
  return gun;
}

const RIFLE = "infima_rifle";
/** Loads the long guns. The pistol is already in the holder; the others are added to it, hidden, on first use. */
export async function loadArmoury(files: string[], selected?: Promise<THREE.Group>): Promise<Armoury> {
  let rounds: THREE.Object3D | undefined;
  const loaded = new Map<string, THREE.Object3D>(),
    loading = new Map<string, Promise<void>>();
  const ready = (file: string) => {
    if (!loading.has(file)) {
      // A failed load is forgotten, so a file made later is found by the next pick; the look asked for is not shown.
      loading.set(
        file,
        new GLTFLoader().loadAsync(`/models/guns/${file}.glb`).then(
          async (g) => {
            if (file === RIFLE)
              carriedRounds(g.scene, (rounds ??= (await new GLTFLoader().loadAsync("/models/warden-round.glb")).scene));
            fitted(g.scene);
            loaded.set(file, g.scene);
            UNBUILT.delete(file);
          },
          () => {
            loading.delete(file);
            UNBUILT.add(file);
          },
        ),
      );
    }
    return loading.get(file)!;
  };
  const [artwork] = await Promise.all([selected, Promise.all(files.map(ready))]);
  const assembled = new WeakMap<THREE.Object3D, Map<string, THREE.Object3D>>();
  const variants = new WeakMap<THREE.Object3D, string>();
  const identity = (want: string, fit?: Fit) => `${want}|${fit?.dot ? "open" : "plain"}`;
  const sockets = (shown: THREE.Object3D, fit?: Fit): Sockets => {
    const active = fit?.dot && !fit.dotModel ? { ...fit, dotModel: artwork } : fit;
    showOptic(shown, !!active?.dot);
    dressSupport(shown, fit?.layers?.support);
    const socket = (name: string) => shown.getObjectByName(name) ?? null;
    const mags: Sockets["mags"] = [];
    shown.traverse((o) => {
      if (!/^(magazine|clip|mag_body|mag_plate)$/.test(o.name)) return;
      mags.push({ part: o, rest: (o.userData.rest ??= o.position.clone()) as THREE.Vector3 });
    });
    const muzzle = socket("muzzle") ?? shown,
      aim = socket("aim") ?? shown;
    const eye = active ? fitTo(aim, active, shown.userData.merged ? shown : aim.parent) : aim;
    // Only the carried exterior receives world shadows. Set this after
    // fitting so a new layer on a reused holder receives them too.
    shown.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.receiveShadow = true;
    });
    return { muzzle, aim: eye, fore: socket("fore"), mags };
  };
  return {
    ready,
    has: (file) => file === "g17" || loaded.has(file),
    showOther(holder, file) {
      const kept = (holder.userData.guns ??= new Map()) as Map<string, THREE.Object3D>;
      let shown = kept.get(file);
      if (!shown) {
        shown = loaded.get(file)!.clone();
        // A gun's parts are rigid, so each is skipped off screen by its own bounds: only a skinned part must always draw.
        shown.traverse((o) => {
          o.castShadow = true;
          o.frustumCulled = !(o as THREE.SkinnedMesh).isSkinnedMesh;
        });
        kept.set(file, shown);
      }
      if (shown.parent !== holder) {
        holder.clear();
        holder.add(shown);
        mount(holder, shown);
      }
      return sockets(shown);
    },
    show(holder, file, fit) {
      // The holder's own children are the pistol's parts; each other model sits beside them in a group named for it.
      let own = holder.getObjectByName("gun:g17");
      if (!own) {
        own = new THREE.Group();
        own.name = "gun:g17";
        for (const child of [...holder.children]) own.add(child);
        holder.add(own);
      }
      let shown = holder.getObjectByName(`gun:${file}`);
      const key = identity(file, fit);
      if (shown && variants.get(shown) !== key) {
        const cache = assembled.get(holder) ?? new Map<string, THREE.Object3D>();
        assembled.set(holder, cache);
        cache.set(variants.get(shown)!, shown);
        shown.removeFromParent();
        shown = cache.get(key);
        if (shown) {
          cache.delete(key);
          holder.add(shown);
        }
      }
      if (!shown) {
        shown = loaded.get(file)!.clone();
        variants.set(shown, key);
        shown.name = `gun:${file}`;
        // The remote renderer joins static parts once. Its fit: branches
        // stay independent even if the first selection is the bare model.
        for (const name of ["sight_front", "sight_rear", "scope_mount"]) {
          const part = shown.getObjectByName(name);
          if (!part?.parent) continue;
          const group = new THREE.Group();
          group.name = "fit:" + name;
          part.parent.add(group);
          group.add(part);
        }
        shown.traverse((o) => {
          o.castShadow = true;
          o.frustumCulled = false;
        });
        holder.add(shown);
      }
      for (const child of holder.children) child.visible = child === shown;
      mount(holder, shown);
      return sockets(shown, fit);
    },
  };
}

export async function loadPlayArmoury(files: string[]): Promise<Armoury> {
  const loader = new GLTFLoader();
  return loadArmoury(
    files,
    artworkLibrary(async (file) => (await loader.loadAsync("/models/" + file + ".glb")).scene).prepare(DOT_FILES),
  );
}
