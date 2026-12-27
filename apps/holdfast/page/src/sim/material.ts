// What a solid is made of: rules/src/material.rs's list, in its order. The
// baked world names one for every box; the rules report it for what a bullet strikes (hf_advance's io[9]).
export const MATERIALS = [
  "concrete",
  "stone",
  "brick",
  "plaster",
  "wood",
  "sheet_metal",
  "plate_metal",
  "glass",
  "earth",
  "foliage",
  "fabric",
] as const;
export type Material = (typeof MATERIALS)[number];
