import { WEAPONS, type WeaponDef } from "../sim/weapons.ts";

/** The gun play is played with, whose files alone are loaded. */
const PORT_GUNS: readonly string[] = ["warden"];
/** What every gun here carries. */
export const PORT_KEYS: readonly string[] = ["dot", "grip-vertical"];
export const PORT_WEAPONS: readonly WeaponDef[] = WEAPONS.filter((w) => PORT_GUNS.includes(w.id));
