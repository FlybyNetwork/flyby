import selection from "../core/guns.json" with { type: "json" };

export const activeWeapons = selection.weapons;
/** The port draws one gun. */
export const drawnWeapons = activeWeapons.filter((w) => w.id === "warden");
