import type * as THREE from "three/webgpu";
import { bindSupport } from "./armouryBraced.ts";
import type { Fit, Sockets } from "./armoury.ts";
import { loadRetry } from "./loadRetry.ts";

/** A body's support hand on a fitted grip (bindSupport), the player's own and each other player's: bound after the gun
 *  is shown, restored before each body update, applied after its support pass, released before the gun or body goes. */
export function fittedSupport(root: THREE.Object3D) {
  let bound: ReturnType<typeof bindSupport> | null = null,
    shown: [Sockets, Fit] | null = null,
    parked = false;
  let reloading = false,
    empty = false,
    was = -1;
  const release = () => {
    bound?.release();
    bound = null;
    reloading = false;
  };
  const bind = (sockets: Sockets, fit: Fit) => {
    release();
    shown = [sockets, fit];
    parked = false;
    const option = fit.layers?.support;
    if (option) bound = bindSupport(root, sockets, option);
  };
  return {
    bind,
    restore() {
      bound?.restore();
    },
    /** `reload` as reloadMove has it (0 to 1, or -1); `emptyNow` is read on the reload's first frame and kept to its end. */
    apply(dt: number, reload: number, emptyNow: boolean, weight: number) {
      if (!bound) return;
      // A reload's share only grows: one lower than the last frame's is a new reload begun straight after.
      if (reload < 0) {
        reloading = false;
        empty = emptyNow;
      } else if (!reloading || reload < was) {
        reloading = true;
        empty = emptyNow;
      }
      was = reload;
      bound.apply(dt, reload, empty, weight);
    },
    reset() {
      reloading = false;
      bound?.reset();
    },
    release() {
      release();
      shown = null;
    },
    /** Let go while the body is out of the scene; `unpark` binds the same gun again when it is drawn. */
    park() {
      if (bound) {
        release();
        parked = true;
      }
    },
    unpark() {
      if (parked && shown) bind(...shown);
    },
  };
}

/** The fit drawn on another player's full gun for its wire fit `bits` (2 red dot): its whole prepared kit,
 *  grip or none, else the dot while that loads; null for the slimmed gun, which draws no part. */
export const othersDrawn = (bits: number, prepared: Fit | undefined): Fit | null =>
  prepared ?? (bits & 2 ? { dot: true } : null);

const GAP = 1000;
/** Other players' prepared fits, one load for each gun and key set (`keysOf`, null for a fit with none to draw), shared by
 *  every body: undefined until ready, then each body that asked is armed again (`again`). A failed load is asked again
 *  as loadRetry allows, its run's first failure the one page error. */
export function othersFits(
  prepare: (id: string, keys: readonly string[]) => Promise<Fit>,
  keysOf: (id: string, f: number, look?: readonly number[]) => readonly string[] | null,
) {
  type Entry = { fit?: Fit; waiting: Set<() => void>; retry: ReturnType<typeof loadRetry> };
  const fits = new Map<string, Entry>();
  const load = (e: Entry, id: string, keys: readonly string[]) =>
    prepare(id, keys).then(
      (p) => {
        e.fit = p;
        e.retry.clear();
        for (const a of e.waiting) a();
        e.waiting.clear();
      },
      (err) => {
        const at = performance.now();
        if (e.retry.failed(at))
          queueMicrotask(() => {
            throw err;
          });
        setTimeout(() => {
          if (e.retry.due(at + GAP)) load(e, id, keys);
        }, GAP);
      },
    );
  return (id: string | undefined, f: number, again: () => void, look?: readonly number[]): Fit | undefined => {
    const keys = id ? keysOf(id, f, look) : null;
    if (!id || !keys) return undefined;
    const key = `${id}:${keys.join("+")}`;
    let e = fits.get(key);
    if (!e) {
      fits.set(key, (e = { waiting: new Set(), retry: loadRetry(GAP) }));
      void load(e, id, keys);
    }
    if (!e.fit) e.waiting.add(again);
    return e.fit;
  };
}
