import * as THREE from "three/webgpu";
import {
  cameraViewMatrix,
  modelViewMatrix,
  modelWorldMatrix,
  nodeObject,
  positionLocal,
  positionPrevious,
  uniform,
  vec4,
} from "three/tsl";

type Frame = Parameters<THREE.VelocityNode["update"]>[0];
const firstPerson = (o: THREE.Object3D | null | undefined): boolean => {
  for (; o; o = o.parent) if (o.userData.firstPerson) return true;
  return false;
};

/**
 * Screen motion in xy, as three's velocity, and 1 in z on anything under an object marked `userData.firstPerson`.
 * The reflections march the screen from the near, camera-held gun into the world behind it and paint the bright ground
 * on its metal, worst while it sways: they leave those pixels to the environment light, as medium draws them.
 * In w, an object's own `userData.drawnNew` node: -1 where it was not there last frame, so the frame blend's history, the
 * surface behind it, is not taken. Its last place is then taken as its present one: a pool's instance held another's.
 */
class Motion extends THREE.VelocityNode {
  private held = uniform(0);

  override update(frame: Frame): undefined {
    super.update(frame);
    this.held.value = firstPerson(frame.object) ? 1 : 0;
    return undefined;
  }

  override setup(builder: THREE.NodeBuilder): THREE.Node {
    const o = builder.object as THREE.SkinnedMesh;
    // three skins the previous position into the mesh's current frame for an attached skeleton; taken on through the
    // previous world matrix too, a moving mesh's own motion counts twice and the camera-held arms read as the world's.
    const then =
      o.isSkinnedMesh && o.bindMode === THREE.AttachedBindMode ? modelWorldMatrix : this.previousModelWorldMatrix;
    // What a material's vertexNode moves by, in the world, this frame and the last (anim/viewLegs.ts): not in positionLocal.
    const shift = o.userData.drawnShift as { now: THREE.Node<"vec4">; was: THREE.Node<"vec4"> } | undefined;
    const born = o.userData.drawnNew as THREE.Node<"float"> | undefined,
      last = born ? born.lessThan(-0.5).select(positionLocal, positionPrevious) : positionPrevious;
    const seen = modelViewMatrix.mul(positionLocal),
      seenWas = this.previousCameraViewMatrix.mul(then).mul(last);
    const now = this.currentProjectionMatrix.mul(shift ? seen.add(cameraViewMatrix.mul(shift.now)) : seen);
    const was = this.previousProjectionMatrix.mul(
      shift ? seenWas.add(this.previousCameraViewMatrix.mul(shift.was)) : seenWas,
    );
    return vec4(now.xy.div(now.w).sub(was.xy.div(was.w)), this.held, born ?? 0);
  }
}

export const motion = nodeObject(new Motion());
