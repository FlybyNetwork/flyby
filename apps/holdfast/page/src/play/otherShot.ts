import type * as THREE from "three";

/** What playMode hands Range.fire for another's shot (onlinePlay's fire). In the death cam with the killer's gun drawn in
 *  first person it leaves from that gun, flashed as the player's own; otherwise from their body: seen from their eye its
 *  line is drawn as they saw it. `marks` is passed on whichever way it leaves: false for a replayed shot. */
export function otherShot(
  view: { hit: THREE.Vector3 | null; arrive?: number } | null,
  killerGun: boolean,
  marks: boolean,
) {
  if (view && killerGun)
    return { killer: true, quiet: false, streak: view.hit ?? true, line: undefined, arrive: view.arrive, marks };
  return {
    killer: false,
    quiet: !!view,
    streak: view ? (view.hit ?? true) : undefined,
    line: true,
    arrive: view?.arrive,
    marks,
  };
}
