import { terrainHeight, type TerrainSpec } from "../sim/terrain.ts";

/** What the ground material is given at a point (src/render/ground.ts): the numbers the picture is painted from. */
export interface GroundSample {
  slope: number;
  bed: number;
  path: number;
  litter: number;
  shore: number;
  hollow: number;
  flow: number;
  y: number;
}
export type GroundKind = "grass" | "gravel" | "rock" | "pebbles" | "sand" | "mud" | "water";

const step = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The surface a foot meets at a point of the land, in the order the ground material lays its layers (the last to
 *  cover wins) with its noise at rest: what is heard and kicked up is what is seen. `sea` is the sea's level, and
 *  `water` the level of water standing over the land here (a stream), if any. */
export function groundKind(g: GroundSample, sea: number, water: number | null = null): GroundKind {
  const above = g.y - Math.max(sea, water ?? sea);
  if (above < -0.05) return "water";
  let kind: GroundKind = "grass";
  if (step(8, 12, g.flow + 1 + g.hollow * 0.5) * step(0.5, 0.25, g.slope) > 0.5) kind = "mud";
  if (g.slope > 0.56 || g.path > 0.5) kind = "gravel";
  if (step(4.5, 2, g.y - sea) * step(90, 40, g.shore) * step(0.6, 0.35, g.slope) > 0.5) kind = "sand";
  if (g.slope + step(70, 105, g.y) * 0.35 + step(-1.5, -4, g.hollow) * 0.3 > 0.885) kind = "rock";
  if (g.bed > 0.5) kind = "pebbles";
  return kind;
}

/** The level of the stream's water at a point, or null where it has none: a ribbon along the bed, level across, a
 *  little under half the channel's depth over the middle of the bed. The picture is drawn from this too. */
export function streamWater(spec: TerrainSpec, x: number, z: number): number | null {
  const s = spec.stream,
    edge = Math.min(z - spec.minZ, spec.maxZ - z);
  // The channel is cut in the patch only: past its ends the stream's line runs on over land that has no water.
  if (!s || edge < 0) return null;
  const mid = s.x + s.wander * Math.sin((z / s.wavelength) * 2 * Math.PI);
  if (Math.abs(x - mid) > s.width * 1.5) return null;
  return terrainHeight(spec, mid, z) + s.depth * 0.45 * step(0, spec.fade, edge);
}

/** Whether fallen leaves lie on the ground here. They are not a surface of their own: a foot goes through them to
 *  the grass or mud beneath, and they are heard over it. */
export const leafLitter = (g: GroundSample, sea: number, water: number | null = null): boolean => {
  const k = groundKind(g, sea, water);
  return g.litter > 0.5 && (k === "grass" || k === "mud");
};
