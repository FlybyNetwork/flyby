import type { Object3D, Group, AnimationClip } from "three/webgpu";
import type { SupportArt } from "./armourySupport.ts";

export type DisplaySource = {
  scene: (path: string) => Promise<Group>;
  clips: (path: string) => Promise<ReadonlyMap<string, AnimationClip>>;
};
export type PreparedFit = { dot: boolean; dotModel?: Object3D; layers?: { support?: SupportArt } };
