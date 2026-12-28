declare module "virtual:notices" {
  const files: { id: string; title: string; licence: string; text: string }[];
  export default files;
}
declare module "virtual:climbs" {
  /** By climb kind and evenly in its time: end a, end b and radius of each shape, as rules/src/hitbox.rs CLIMBS. */
  const poses: number[][][][];
  export default poses;
}
declare module "virtual:packs" {
  export const standIns: boolean;
  export const packs: string[];
  const pin: import("./core/packs.ts").PackPin;
  export default pin;
}
