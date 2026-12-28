// The player's own state as the HUD reads it (visorHud.ts draws it): what one frame shows, the word on the ammo
// figure, and the sweep across a reload.

/** What one frame shows. The caller fills `view` in place and calls draw(). */
export interface Status {
  /** The piece is shown: alive and in play. */
  up: boolean;
  name: string;
  mag: number;
  ammo: number;
  /** Rounds outside the magazine; Infinity on an endless pool. */
  spare: number;
  /** Time left on a reload, 0 when none runs (any unit: only its fall is read). */
  reloading: number;
  health: number;
  armor: number;
  /** The armour vest's slots. */
  carrier: number;
}

/** At or under this much health the bar turns red. */
export const LOW_HEALTH = 30;
/** A magazine at or under this share of its size reads low. */
const LOW_MAG = 0.25;
/** The word on the ammo figure, or '' for none. */
export function ammoTag(v: Status): string {
  if (v.reloading > 0) return "Reloading";
  if (v.ammo <= 0) return Number.isNaN(v.spare) ? "" : v.spare > 0 ? "Reload" : "No ammo";
  return v.ammo <= v.mag * LOW_MAG ? "Low" : "";
}

/** Whether the hands are on something, by the word shown: a bar stands in the fire mode's place. */
export const isBusy = (t: string) => t === "Reloading";
/** The seconds the bar shows left of what the word names, NaN for one that shows none. */
export const secondsLeft = (v: Status, t: string) => (t === "Reloading" ? v.reloading : NaN);

/** The sweep across a reload, 0 to 1: call once a frame with the status and its ammoTag. */
export function sweeper(): (v: Status, t: string) => number {
  let reloadFrom = 0;
  return (v, t) => {
    if (!v.up) {
      reloadFrom = 0;
      return 0;
    }
    // A reload's length is not passed: it is read as the first time left seen, so a reload of any gun sweeps 0 to 1.
    if (v.reloading <= 0) reloadFrom = 0;
    else if (v.reloading > reloadFrom) reloadFrom = v.reloading;
    return isBusy(t) ? Math.min(1, Math.max(0, 1 - v.reloading / reloadFrom)) : 0;
  };
}
