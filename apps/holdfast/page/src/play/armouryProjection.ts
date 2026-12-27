import { Matrix4, Vector3, type Camera, type Object3D } from "three/webgpu";

// All first-person art shares one compressed camera space. Apply any
// extra depth after alignment, uniformly about the camera centre. Moving
// an individual detail would change both its silhouette and its contact.
export class ForegroundProjection {
  private readonly centre = new Vector3();
  private readonly adjust = new Matrix4();

  clear() {}

  finish(root: Object3D, camera: Camera, scale: number, xy: number, reserve = 1) {
    this.clear();
    if (!Number.isFinite(scale * xy * reserve) || scale <= 0 || xy <= 0 || reserve < 1 || reserve > 2)
      throw Error("Invalid foreground projection");
    if (reserve !== 1) {
      if (root.matrixAutoUpdate) throw Error("Foreground requires an explicit camera transform");
      camera.getWorldPosition(this.centre);
      if (root.parent) root.parent.worldToLocal(this.centre);
      this.adjust.makeScale(reserve, reserve, reserve).setPosition(this.centre.multiplyScalar(1 - reserve));
      root.matrix.premultiply(this.adjust);
      root.updateMatrixWorld(true);
    }
  }
}
