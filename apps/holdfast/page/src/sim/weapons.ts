// The guns as the client names, draws and hears them, in the order the wasm numbers them (a player block's slot 44).
// The rules' own numbers live in rules/src/weapons.rs.

export const CLASSES = ["pistol", "smg", "rifle", "lmg", "marksman", "sniper", "shotgun"] as const;
type WeaponClass = (typeof CLASSES)[number];
const MODES = ["semi", "auto", "bolt", "pump"] as const;
export type FireMode = (typeof MODES)[number];

export interface WeaponDef {
  id: string;
  name: string;
  class: WeaponClass;
  mode: FireMode;
  rpm: number;
  mag: number;
  /** Seconds: topping up with a round chambered, and from empty; a pump gun's are a shell and the lead-in (fullReload). */
  reload: number;
  reloadEmpty: number;
  adsZoom: number;
}

/** Seconds to refill the magazine from empty: a pump gun loads shell by shell after its lead-in. */
const fullReload = (w: WeaponDef) => (w.mode === "pump" ? w.reloadEmpty + w.mag * w.reload : w.reloadEmpty);
/** A reload's length as others see it: a pump gun's every shell of it and its start, a magazine's the empty or the top-up one. */
export const reloadLength = (w: WeaponDef, empty: boolean) =>
  w.mode === "pump" ? fullReload(w) : empty ? w.reloadEmpty : w.reload;

export const WEAPONS: WeaponDef[] = [
  {
    id: "g17",
    name: "G18C",
    class: "pistol",
    mode: "auto",
    rpm: 1000,
    mag: 17,
    reload: 1.8,
    reloadEmpty: 2.2,
    adsZoom: 1.15,
  },
  {
    id: "rhino",
    name: "Rhino .50",
    class: "pistol",
    mode: "semi",
    rpm: 267,
    mag: 7,
    reload: 2.0,
    reloadEmpty: 2.4,
    adsZoom: 1.15,
  },
  {
    id: "vesper",
    name: "Vesper",
    class: "smg",
    mode: "auto",
    rpm: 857,
    mag: 30,
    reload: 2.0,
    reloadEmpty: 2.6,
    adsZoom: 1.2,
  },
  {
    id: "mako",
    name: "Mako",
    class: "smg",
    mode: "auto",
    rpm: 800,
    mag: 30,
    reload: 2.2,
    reloadEmpty: 2.7,
    adsZoom: 1.2,
  },
  {
    id: "warden-s",
    name: "Warden S",
    class: "rifle",
    mode: "auto",
    rpm: 600,
    mag: 20,
    reload: 2.0,
    reloadEmpty: 2.6,
    adsZoom: 1.25,
  },
  {
    id: "warden",
    name: "Warden",
    class: "rifle",
    mode: "auto",
    rpm: 667,
    mag: 30,
    reload: 2.0,
    reloadEmpty: 2.6,
    adsZoom: 1.25,
  },
  {
    id: "kestrel",
    name: "Kestrel",
    class: "rifle",
    mode: "auto",
    rpm: 600,
    mag: 30,
    reload: 2.5,
    reloadEmpty: 3.0,
    adsZoom: 1.25,
  },
  {
    id: "bulwark",
    name: "Bulwark",
    class: "lmg",
    mode: "auto",
    rpm: 800,
    mag: 100,
    reload: 5.2,
    reloadEmpty: 5.7,
    adsZoom: 1.25,
  },
  {
    id: "pathfinder",
    name: "Pathfinder",
    class: "marksman",
    mode: "bolt",
    rpm: 48,
    mag: 5,
    reload: 3.2,
    reloadEmpty: 3.7,
    adsZoom: 4,
  },
  {
    id: "longbow",
    name: "Longbow",
    class: "sniper",
    mode: "bolt",
    rpm: 41,
    mag: 5,
    reload: 3.2,
    reloadEmpty: 3.7,
    adsZoom: 8,
  },
  {
    id: "breacher",
    name: "Breacher 12",
    class: "shotgun",
    mode: "pump",
    rpm: 68,
    mag: 8,
    reload: 0.5,
    reloadEmpty: 0.4,
    adsZoom: 1.15,
  },
];

export const weaponById = (id: string): WeaponDef => {
  const w = WEAPONS.find((x) => x.id === id);
  if (!w) throw new Error(`unknown weapon ${id}`);
  return w;
};

/** Spare rounds a new life starts with. */
export const STARTING_ROUNDS = 51;

/** What a gun can carry that changes how it handles. */
export interface Fitted {
  suppressor: boolean;
  dot: boolean;
  /** The kit (attachments.rs KIT_MASK bits), none when absent. */ kit?: number;
}
