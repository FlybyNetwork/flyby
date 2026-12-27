// The first-person view of each gun that is drawn, on the player's own arms.
import type { Object3D, Scene } from "three/webgpu";
import { drawnWeapons } from "./armouryActive.ts";
import { createInfimaView } from "./infimaView.ts";
import type { Viewmodel } from "./viewmodel.ts";

export async function createActiveViews(scene: Scene, actor: Object3D, worn?: Object3D) {
  const views = new Map<string, Viewmodel>();
  for (const w of drawnWeapons) views.set(w.id, await createInfimaView(scene, actor, worn));
  return Object.assign(views, { physicalViews: [...views.values()] });
}
