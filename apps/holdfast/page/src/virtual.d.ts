declare module "virtual:notices" {
  const files: { id: string; title: string; licence: string; text: string }[];
  export default files;
}
declare module "virtual:packs" {
  export const standIns: boolean;
  export const packs: string[];
  const pin: import("./core/packs.ts").PackPin;
  export default pin;
}
