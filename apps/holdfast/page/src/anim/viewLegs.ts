// Optional first-person trouser surface. The actor still owns every joint
// and casts the only shadow. Install after palette trimming and vest setup.
import * as T from "three/webgpu";
import { cameraProjectionMatrix, cameraViewMatrix, positionView, positionGeometry, uniform, vec4 } from "three/tsl";

export function legPalette(body: T.Skeleton, source: T.SkinnedMesh) {
  const target = new Map(body.bones.map((b, i) => [b.name, i]));
  const input = source.geometry.getAttribute("skinIndex"),
    weights = source.geometry.getAttribute("skinWeight");
  const ids = new T.Uint16BufferAttribute(new Uint16Array(input.count * 4), 4);
  const slots = source.skeleton.bones.map((b) => target.get(b.name));
  for (let i = 0; i < ids.count; i++)
    for (let k = 0; k < 4; k++) {
      const index = input.getComponent(i, k),
        slot = slots[index];
      if (slot === undefined && weights.getComponent(i, k) > 0)
        throw Error("Missing leg joint " + source.skeleton.bones[index]?.name);
      ids.setComponent(i, k, slot ?? 0);
    }
  return ids;
}

// How much of the hips' shift each part takes, by its height on the body at
// rest, never where a move carries it: none in the boot, all at the waist.
// The knee moves as one piece, and so does all above the crotch: cloth at a bent
// joint would turn inside out.
const BOOT = 0.15,
  KNEE = [0.45, 0.55],
  KNEE_SHARE = 0.3,
  WAIST = 0.85;
const ramp = (y: T.Node<"float">, from: number, to: number) =>
  y
    .sub(from)
    .div(to - from)
    .clamp(0, 1);
const hipShare = (y: T.Node<"float">) =>
  ramp(y, BOOT, KNEE[0])
    .mul(KNEE_SHARE)
    .add(ramp(y, KNEE[1], WAIST).mul(1 - KNEE_SHARE));
// The farthest down the view looks (controls.ts LOOK_LIMIT), and the room
// that covers the waist between the eight points measured.
const STEEPEST = -1.5,
  RIM_ROOM = 0.07;
// After a climb: the wait for its clip to fade out, then the time the legs take to come in from below the picture.
const SETTLE = 0.25,
  COME_IN = 0.3,
  AWAY = 2.4;

/** The waist's outermost vertices in eight directions, in the bind pose. */
function waistRim(geometry: T.BufferGeometry) {
  const p = geometry.getAttribute("position"),
    rim = new Set<number>();
  for (let a = 0; a < 8; a++) {
    const x = Math.cos((a * Math.PI) / 4),
      z = Math.sin((a * Math.PI) / 4);
    let best = -1,
      most = -Infinity;
    for (let i = 0; i < p.count; i++) {
      const out = p.getX(i) * x + p.getZ(i) * z;
      if (p.getY(i) > 0.9 && out > most) {
        most = out;
        best = i;
      }
    }
    if (best < 0) throw Error("Missing waist");
    rim.add(best);
  }
  return [...rim];
}

export function viewLegs(actor: T.Object3D, art: T.Object3D) {
  const body = actor.getObjectByName("ArberrySlim"),
    source = art.getObjectByName("ArberryLegs");
  if (!(body instanceof T.SkinnedMesh && source instanceof T.SkinnedMesh)) throw Error("Missing lower body surface");
  if (Array.isArray(source.material)) throw Error("Expected one trouser material");
  const palette = legPalette(body.skeleton, source);
  const geometry = source.geometry.clone();
  geometry.setAttribute("skinIndex", palette);
  const { map, normalMap, normalScale, roughnessMap, roughness, metalness, metalnessMap, color } = source.material;
  const material = new T.MeshStandardNodeMaterial({
    map,
    normalMap,
    normalScale,
    roughnessMap,
    roughness,
    metalness,
    metalnessMap,
    color,
  });
  // Straight down, the sealed trouser top would show. The hips move
  // back past the picture's lower edge and the thighs follow. This changes
  // clip space only. Both feet keep the actor's exact transform.
  const back = uniform(new T.Vector3()),
    backWas = uniform(new T.Vector3());
  // The whole surface's shift as the legs come in after a climb, boots too.
  const aside = uniform(new T.Vector3()),
    asideWas = uniform(new T.Vector3());
  const share = hipShare(positionGeometry.y),
    delta = vec4(back.mul(share).add(aside), 0);
  material.vertexNode = cameraProjectionMatrix.mul(vec4(positionView, 1).add(cameraViewMatrix.mul(delta)));
  const mesh = new T.SkinnedMesh(geometry, material);
  mesh.name = "FirstPersonLegs";
  mesh.userData.drawnShift = { now: delta, was: vec4(backWas.mul(share).add(asideWas), 0) };
  mesh.bindMode = T.DetachedBindMode;
  mesh.bind(body.skeleton, body.bindMatrix);
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(body.bindMatrix);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.visible = false;
  const forward = new T.Vector3(),
    ahead = new T.Vector3(),
    at = new T.Vector3(),
    eye = new T.Vector3(),
    rim = waistRim(geometry);
  const look = new T.Quaternion(),
    turn = new T.Euler();
  let settled = Infinity;
  return {
    mesh,
    back: back.value,
    hide() {
      mesh.visible = false;
    },
    /** Each frame, drawn or not. `climbing`: on a vault or climb, where the body keeps the climb's heading and not the view's. */
    climb(dt: number, climbing: boolean) {
      settled = climbing ? 0 : settled + dt;
    },
    /** `fov`: the vertical field of view unaimed, in degrees; aiming only narrows it, and the legs hold still through that. */
    show(camera: T.PerspectiveCamera, fov: number) {
      if (body.skeleton !== mesh.skeleton) throw Error("Changed actor palette");
      if (settled < SETTLE) {
        mesh.visible = false;
        return;
      }
      camera.getWorldDirection(forward).setY(0).normalize();
      camera.getWorldPosition(eye);
      // Measured at the steepest look, so the legs hold still as the view tips.
      turn.setFromQuaternion(camera.getWorldQuaternion(look), "YXZ");
      turn.x = STEEPEST;
      look.setFromEuler(turn).invert();
      const edge = Math.tan(T.MathUtils.degToRad(fov / 2)),
        above = (p: T.Vector3) => p.y - p.z * edge;
      const step = above(ahead.copy(forward).applyQuaternion(look));
      let need = 0;
      for (const i of rim) {
        mesh.getVertexPosition(i, at).applyMatrix4(mesh.matrixWorld).sub(eye);
        need = Math.max(need, above(at.applyQuaternion(look)) / step + RIM_ROOM);
      }
      const out = 1 - T.MathUtils.smoothstep(settled, SETTLE, SETTLE + COME_IN);
      backWas.value.copy(back.value);
      asideWas.value.copy(aside.value);
      back.value.copy(forward).multiplyScalar(-need);
      aside.value.copy(forward).multiplyScalar(-out * AWAY);
      if (!mesh.visible) {
        backWas.value.copy(back.value);
        asideWas.value.copy(aside.value);
      }
      mesh.visible = true;
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
