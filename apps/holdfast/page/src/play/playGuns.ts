// What play draws: the active roster (core/guns.json), each gun with the model and hold the armoury knows it by.
import { PORT_KEYS } from "../core/loadouts.ts";
import * as THREE from "three/webgpu";
import { drawnWeapons } from "./armouryActive.ts";
import { drawable, type Armoury, type Drawable, type Fit } from "./armoury.ts";
import { lighten } from "./armouryLighter.ts";
import { joinShown } from "./onlinePlay.ts";
import { styleSights } from "./sightStyle.ts";
import type { HudSettings } from "../core/settings.ts";
import { viewByGun, type Viewmodel } from "./viewmodel.ts";

const known = drawable().models;

/** The play table: the active guns alone, by the armoury's models for them. */
export const PLAY_DRAWN: Drawable = {
  models: known,
  skins: Object.fromEntries(Object.entries(known).map(([id, m]) => [id, [m.file]])),
};
/** The model file play loads for an active gun (models/guns/<file>.glb): what the body and others carry. Any
 *  other gun is an error. */
function playFile(id: string): string {
  const m = PLAY_DRAWN.models[id];
  if (!m) throw new Error(`no model for ${id}: play draws the active guns only`);
  return m.third ?? m.file;
}
/** The model files the body and others carry for the active guns, as the armoury loads them. */
export const PLAY_FILES = drawnWeapons.map((w) => playFile(w.id));

/** Starts preparing every part a gun can show, and each gun with nothing fitted, for `warmGuns` and `warmOwn`. The function given back resolves to the sets
 *  that have come once all have come or failed, or `ms` later: one left out is asked again by the body that shows it. */
export function partKits(prepare: (id: string, keys: readonly string[]) => Promise<{ fit: Fit }>) {
  const kits: { id: string; file: string; fit: Fit }[] = [];
  const all = Promise.all(
    drawnWeapons.flatMap((w) =>
      [[], PORT_KEYS].map((keys) =>
        prepare(w.id, keys).then(
          ({ fit }) => {
            kits.push({ id: w.id, file: playFile(w.id), fit });
          },
          (e: unknown) => {
            console.warn(`no warm-up for ${w.id} ${keys.join("+")}`, e);
          },
        ),
      ),
    ),
  );
  return async (ms: number) => {
    await Promise.race([all, new Promise((r) => setTimeout(r, ms))]);
    return kits;
  };
}

/** Every active gun as play draws it, held by another player, plain, fitted and with each of `kits` (joined, as play joins them), and by the player (with the red
 *  dot), put under `into` for the warm-up draw (game.ts), which builds
 *  their pipelines and joined shapes before play needs them. */
export function warmGuns(
  armoury: Pick<Armoury, "show" | "showOther">,
  into: THREE.Object3D,
  kits: readonly { file: string; fit: Fit }[],
): void {
  for (const { file, fit } of kits) {
    const holder = new THREE.Group();
    into.add(holder);
    const sockets = armoury.show(holder, file, fit);
    lighten(holder);
    joinShown(holder, sockets);
  }
  for (const file of PLAY_FILES) {
    const holder = new THREE.Group(),
      fitted = new THREE.Group(),
      own = new THREE.Group();
    into.add(holder, fitted, own);
    joinShown(holder, armoury.showOther(holder, file));
    const sockets = armoury.show(fitted, file, { dot: true });
    lighten(fitted);
    joinShown(fitted, sockets);
    armoury.show(own, file, { dot: true });
  }
}

/** What the player's own `views` draw with each of `kits` fitted, every mesh once, in a group for the warm-up draw:
 *  the sights with the player's own `mark`, and `dress` gives a fitted view the looks play draws it in. The views are left fitted: equip the gun in hand again after. */
export function warmOwn(
  armoury: Armoury,
  views: ReadonlyMap<string, Viewmodel>,
  kits: readonly { id: string; file: string; fit: Fit }[],
  mark: Pick<HudSettings, "reticle" | "reticleSize">,
  dress: (root: THREE.Object3D) => void,
): THREE.Group {
  const into = new THREE.Group(),
    had = new Set<string>();
  into.userData.firstPerson = true;
  for (const { id, file, fit } of kits) {
    const view = views.get(id);
    if (!view) throw new Error(`no first-person view for ${id}`);
    view.equip(armoury, file, fit, file);
    styleSights(view.root, mark.reticle, mark.reticleSize);
    dress(view.root);
    view.root.updateMatrixWorld(true);
    view.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const key = [m.geometry, m.material]
        .flat()
        .map((x) => x.uuid)
        .join();
      if (had.has(key)) return;
      had.add(key);
      const copy = m.clone(false);
      copy.visible = true;
      copy.matrixAutoUpdate = false;
      copy.matrix.copy(m.matrixWorld);
      into.add(copy);
    });
  }
  return into;
}

/** One view over each active gun's first-person view, keyed by the model others see it as: the first is shown for none
 *  asked. Each view is moved on once a frame; a gun with no view is an error. */
export function playView(byId: ReadonlyMap<string, Viewmodel>): Viewmodel {
  const bySeen = Object.fromEntries(
    drawnWeapons.map((w, i) => {
      const v = byId.get(w.id);
      if (!v) throw new Error(`no first-person view for ${w.id}`);
      return [PLAY_FILES[i], v];
    }),
  );
  const [first, ...rest] = PLAY_FILES;
  // The first view is the fallback viewByGun moves on itself: named among the others too, it would be moved twice.
  const view = viewByGun(bySeen[first], Object.fromEntries(rest.map((f) => [f, bySeen[f]]))),
    equip = view.equip;
  view.equip = (armoury, file, fit, seen) => {
    if (!bySeen[seen ?? ""])
      throw new Error(`no first-person model for ${seen ?? file}: play draws the active guns only`);
    equip(armoury, file, fit, seen);
  };
  return view;
}
