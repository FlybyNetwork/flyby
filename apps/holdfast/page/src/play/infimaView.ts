import { SwimDraw, shoreAiming, waterInput } from "../anim/swimDraw.ts";
import { foregroundHold, handClip } from "./infimaViewGloves.ts";
import { ForegroundProjection } from "./armouryProjection.ts";
import { foregroundSupport } from "./infimaViewSupport.ts";
import { dressSupport, supportContact } from "./armourySupport.ts";
import { showOptic } from "./armouryScope.ts";
import { ArmContinuity } from "../anim/armContinuity.ts";
// The first-person view of the bought Infima pack: its rifle, and its own first-person clips played straight onto our
// arms, which share the pack's skeleton bone for bone.
import * as THREE from "three/webgpu";
import { WeaponLoader as GLTFLoader } from "./armouryTextures.ts";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { ringCentre } from "./infimaViewSight.ts";
import { loadClips } from "../anim/clips.ts";
import { armsOf, strideRate, type Viewmodel, type ViewmodelInput } from "./viewmodel.ts";
import { fitTo } from "./armoury.ts";
import { SHRINK } from "./mounts.ts";
import { Crawl } from "./viewmodelCrawl.ts";
import { magazineRounds, onReloadClock, reloadHand } from "./infimaViewReload.ts";

/** One of the pack's guns: its files, its clips' names (arms: clip + name, gun: gunClip + name) and what the view
 *  must know of it that its files do not say. */
interface InfimaGun {
  name: string;
  anim: string;
  model: string;
  mag: string;
  clip: string;
  gunClip: string;
  rest: string;
  locked: string;
  /** The arms' clip, and the gun's of the same name, for a reload with a round left. */
  reload: string;
  /** How far the pack's hold is moved, in metres as the eye sees it (right, up, toward the eye): at rest, and when aimed. */
  restBy?: [number, number, number];
  aimNear?: number;
  hip: string;
  aimed: string;
  /** The sprint loop, when not the pack's Sprint_F_Loop (made by the gun's bake). */
  sprint?: string;
  /** Played per shot when a shot follows the last within a burst. */
  auto?: string;
  /** The bones carrying the rear aperture and the front post: the sight line is found in their geometry. Without: the
   *  line through the glowing dots. */
  sight?: { rear: string; front: string };
  /** Its aimed loops are authored on the hip hold, not its aim pose. */
  aimedAtHip?: boolean;
  /** Per reload clip, at 30 frames a second from frame 1: the frame the spare is shown from and the old one hidden
   *  from, read from the magazine bones. Without: the old one hidden once it is out of the well. */
  mags?: Record<string, [number, number]>;
}

// Tactical: the spare comes into view at frame 8,
// the old one is stowed out of view by 67; empty and quick: the old one has fallen or been thrown clear by frame 30.
const INFIMA_RIFLE: InfimaGun = {
  restBy: [0.06, -0.01, 0],
  aimNear: 0.03,
  name: "infima-rifle",
  anim: "/anim/infima_rifle.hfa",
  model: "/models/fp_infima_rifle.glb",
  mag: "/models/fp_infima_rifle_mag.glb",
  clip: "A_TFA_FP_AR_",
  gunClip: "A_TFA_FP_WEP_AR_",
  rest: "A_TFA_WEP_AR_Reference",
  locked: "A_TFA_WEP_AR_Bolt_Back_Pose",
  reload: "Reload",
  hip: "Fire_Semi",
  auto: "Fire_Auto",
  aimed: "Fire_Aimed",
  sprint: "Sprint_F_Loop_Held",
  sight: { rear: "Sight_Rear", front: "Handguard" },
  aimedAtHip: true,
  mags: { Reload: [8, 67], Reload_Quick: [10, 30], Reload_Empty: [10, 30] },
};

// The authored takes settle at the free hold. Use their closing frames to
// return to the requested pose, with zero velocity at both ends. The
// normalized progress is shared with the props regardless of duration.
function reloadReturn(progress: number, empty: boolean) {
  const start = empty ? 0.79 : 0.73;
  return THREE.MathUtils.clamp((progress - start) / (1 - start), 0, 1);
}

/** Moves a clip's first key to time 0. The arms' clips were baked from 0; the gun's and the magazine's start a source
 *  frame (1/30 s) in, and played as they are the gun runs that frame behind the hands. */
export function fromZero(clip: THREE.AnimationClip) {
  const t0 = Math.min(...clip.tracks.map((t) => t.times[0]));
  // The loader hands every track of one file's clip the same times array and shift() moves it in place: a copy each.
  if (t0) {
    clip.tracks.forEach((t) => {
      t.times = t.times.slice();
      t.shift(-t0);
    });
    clip.resetDuration();
  }
  return clip;
}

/** The magazine depletion clip's time that shows `left` rounds: its key n has n rounds fired (one round a key). */
export function roundsAt(depletion: THREE.AnimationClip, capacity: number, left: number) {
  const times = depletion.tracks.reduce((a, t) => (t.times.length > a.length ? t.times : a), depletion.tracks[0].times);
  return times[THREE.MathUtils.clamp(capacity - left, 0, times.length - 1)];
}

/** The pack's crouch flourish for a change of stance: from standing to crouching and back. */
export function stanceFlourish(from: string, to: string, aimed: boolean) {
  const k = from === "stand" && to === "crouch" ? "Start" : from === "crouch" && to === "stand" ? "End" : "";
  return k && `${k}${aimed ? "_Aimed" : ""}`;
}

/** The pack's gun is one skinned mesh and is drawn as one. The
 *  hand checks read rigid parts on named nodes: those are cut per bone (each triangle to the bone its corners lean on
 *  most) on a layer no camera draws. */
function checkParts(mesh: THREE.SkinnedMesh, env: THREE.Texture | null, envIntensity: number, separateSights = false) {
  let top: THREE.Object3D = mesh;
  while (top.parent) top = top.parent;
  top.updateMatrixWorld(true);
  const g = mesh.geometry,
    skin = g.getAttribute("skinIndex"),
    weight = g.getAttribute("skinWeight"),
    index = g.getIndex()!;
  const groups = new Map<number, Map<number, number[]>>();
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i),
      lean = new Map<number, number>();
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 4; k++) {
        const at = index.getX(i + c),
          b = skin.getComponent(at, k);
        lean.set(b, (lean.get(b) ?? 0) + weight.getComponent(at, k));
      }
    let best = 0,
      bone = 0;
    for (const [b, w] of lean)
      if (w > best) {
        best = w;
        bone = b;
      }
    const byGroup = groups.get(bone) ?? new Map<number, number[]>();
    const group = g.groups.find((gr) => i >= gr.start && i < gr.start + gr.count)?.materialIndex ?? 0;
    let triangles = byGroup.get(group);
    if (!triangles) byGroup.set(group, (triangles = []));
    triangles.push(a, index.getX(i + 1), index.getX(i + 2));
    groups.set(bone, byGroup);
  }
  // Blender reads the pack's materials as see-through physical ones with doubled specular; the gun is solid metal and
  // polymer, and the plain lit material is the cheaper shader. The sights' dots are the pack's glowing green inserts,
  // which the export turns into untextured metal.
  const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map((m): THREE.Material => {
    const p = m as THREE.MeshStandardMaterial;
    if (p.name.includes("Glow_Sight")) return new THREE.MeshBasicMaterial({ name: p.name, color: 0x5cff8a });
    return new THREE.MeshStandardMaterial({
      name: p.name,
      color: p.color,
      map: p.map,
      normalMap: p.normalMap,
      normalScale: p.normalScale,
      roughnessMap: p.roughnessMap,
      metalnessMap: p.metalnessMap,
      aoMap: p.aoMap,
      roughness: p.roughness,
      metalness: p.metalness,
      envMap: env,
      envMapIntensity: envIntensity,
    });
  });
  const v = new THREE.Vector3();
  // The watch uses rigid layer-one meshes. Keep its partitions identical
  // to the rendered skin when swapping to a sight-free index buffer.
  const isIron = (bone: string, surface: string) =>
    bone === "Sight_Rear" ||
    (bone === "Handguard" && surface.includes("TFA_AR_01")) ||
    (bone === "Slide" && /TFA_Pistol_(02|Glow_Sight)/.test(surface));
  for (const [b, byGroup] of groups) {
    const bone = mesh.skeleton.bones[b],
      toBone = bone.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
    const turn = new THREE.Matrix3().getNormalMatrix(toBone);
    for (const [group, tris] of byGroup) {
      const pos = new Float32Array(tris.length * 3),
        nor = new Float32Array(tris.length * 3),
        uv = new Float32Array(tris.length * 2);
      tris.forEach((at, n) => {
        mesh
          .getVertexPosition(at, v)
          .applyMatrix4(toBone)
          .toArray(pos, n * 3);
        v.fromBufferAttribute(g.getAttribute("normal"), at)
          .applyMatrix3(turn)
          .normalize()
          .toArray(nor, n * 3);
        uv[n * 2] = g.getAttribute("uv").getX(at);
        uv[n * 2 + 1] = g.getAttribute("uv").getY(at);
      });
      const part = new THREE.BufferGeometry();
      part.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      part.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
      part.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      const m = new THREE.Mesh(part, materials[group] ?? materials[0]);
      m.name = `${bone.name}_part`;
      m.layers.set(1);
      if (separateSights && isIron(bone.name, m.material.name)) m.userData.withIrons = true;
      bone.add(m);
    }
  }
  mesh.material = Array.isArray(mesh.material) ? materials : materials[0];
  mesh.frustumCulled = false;
  if (!separateSights) return;
  // In the two animated packs each material is a separate primitive.
  // Use the existing per-bone partition so hiding the detail never hides
  // the whole slide or handguard. The review rifle already splits the rear.
  if (Array.isArray(mesh.material)) throw Error("Expected separate animated material primitives");
  const body: number[] = [];
  for (const [bone, byGroup] of groups)
    for (const [group, tris] of byGroup) {
      const name = mesh.skeleton.bones[bone].name,
        surface = materials[group].name;
      if (isIron(name, surface)) continue;
      for (const v of tris) body.push(v);
    }
  if (body.length === index.count) return;
  if (body.length) {
    // Keep one draw in either state. Only the index differs. Both meshes
    // share the skin, vertex buffers and material. Tape records visibility.
    const plain = mesh.clone(false);
    plain.name += "_without_irons";
    plain.geometry = new THREE.BufferGeometry();
    for (const [key, attr] of Object.entries(g.attributes)) plain.geometry.setAttribute(key, attr);
    plain.geometry.setIndex(body);
    plain.userData.opticOnly = true;
    plain.visible = false;
    mesh.parent!.add(plain);
  }
  mesh.userData.withIrons = true;
}

/** The arms are drawn this much further from the eye with a grip fitted: its sleeve crossed the camera's near plane. */
const supportReserve = 1.4;
const ramp = (x: number) => (x < 0.2 ? 3.125 * x * x : x > 0.8 ? 1 - 3.125 * (1 - x) * (1 - x) : 1.25 * x - 0.125);

/** What a view back from hidden starts from: the body's gait, the raise and a reload's lowering, nothing eased in. */
export const returned = (s: Pick<ViewmodelInput, "speed" | "grounded" | "lowered" | "reload" | "stance" | "swim">) => ({
  walk: !s.swim && s.grounded ? Math.min(1, s.speed / 2.3) : 0,
  raise: s.swim ? 0 : ramp(s.lowered),
  rest: s.reload >= 0 ? 0 : 1,
});

/** Which way the aim is going, or 0 while it holds. The aim handed to the view is eased and creeps toward its end for
 *  seconds: a change slower than AIM_STILL a second is not a press or a release. */
const AIM_STILL = 0.05;
export const aimMove = (was: number, now: number, dt: number): number =>
  dt > 0 && Math.abs(now - was) > AIM_STILL * dt ? Math.sign(now - was) : 0;

// Frame the open artwork in the pack's own projection. Compute the
// extra foreground magnification once per equip from the neutral pose.
// Limit compression on unusually deep or small scenes. A wider world
// camera and different display resolutions must give the same picture.
export function windowProjection(depth: number) {
  // Portrait-shaped compact art otherwise dominates the vertical view.
  const reference = 0.154;
  return THREE.MathUtils.clamp(depth / reference, 1, 1.72);
}

// Only the artwork changes during a refit. Retain the last displayed
// magnification through repeated changes. The authored raise and lower
// still control how much of this scale reaches the foreground.
export function foregroundSize() {
  const duration = 0.14;
  let from = 1,
    previous = 1,
    target = 1,
    elapsed = duration;
  function reset(next: number) {
    previous = from = target = next;
    elapsed = duration;
  }
  function step(next: number, dt: number) {
    if (next !== target) {
      from = previous;
      target = next;
      elapsed = 0;
    }
    if (elapsed >= duration) {
      previous = target;
      return previous;
    }
    const blend = THREE.MathUtils.smoothstep(elapsed, 0, duration);
    previous = THREE.MathUtils.lerp(from, target, blend);
    elapsed += Math.max(0, dt);
    return previous;
  }
  return { reset, step };
}

/** The most a tilted mark's axis is stretched back to round on screen; tilted further, it narrows with the glass. */
export const MARK_STRETCH = 2.5;
/** The fitted mark's scale across and up for a constant, round size on screen, from its plane in camera space. */
export function markFootprint(
  plane: THREE.Matrix4,
  at: THREE.Vector3,
  focal: number,
  frameScale: number,
): [number, number] {
  const e = plane.elements,
    depth = -(e[2] * at.x + e[6] * at.y + e[14]);
  if (depth <= 0) return [1 / frameScale, 1 / frameScale];
  const size = ((22 / 450) * depth) / (0.0052 * focal);
  // Each axis by its own foreshortening: one scale for both drew a pitched mark wide and a turned one narrow.
  const seen = (x: number, y: number, z: number) => Math.max(Math.hypot(x, y), Math.hypot(x, y, z) / MARK_STRETCH);
  return [size / seen(e[0], e[1], e[2]), size / seen(e[4], e[5], e[6])];
}
export function markerGain(distance: number, reloading: boolean, aim: number) {
  const radius = 0.011;
  const edge = reloading ? 1 - THREE.MathUtils.smoothstep(distance, radius * 0.55, radius) : 1;
  return edge * THREE.MathUtils.smoothstep(aim, 0.8, 0.995);
}

// A late correction on the foreground model only. The camera, attachment
// sockets and skeletal pose stay unchanged. Undo the view's XY projection
// scale while rotating, then put it back. Preserve foreground depth.
export function foregroundFrame() {
  const near = new THREE.Vector3(),
    back = new THREE.Vector3(),
    offset = new THREE.Vector3();
  const up = new THREE.Vector3(),
    right = new THREE.Vector3(),
    turn = new THREE.Quaternion(),
    identity = new THREE.Quaternion();
  const frame = new THREE.Matrix4(),
    change = new THREE.Matrix4(),
    parent = new THREE.Matrix4();
  // Cache only a rigid camera-local correction. The raw pose, live camera,
  // projection squeeze and the current parent are evaluated on every frame.
  const lastTurn = new THREE.Quaternion(),
    fromTurn = new THREE.Quaternion();
  const lastOffset = new THREE.Vector3(),
    fromOffset = new THREE.Vector3();
  const seconds = 0.14;
  let elapsed = seconds,
    released = false;

  function reset() {
    lastTurn.identity();
    lastOffset.setScalar(0);
    elapsed = seconds;
    released = false;
  }

  function apply(
    root: THREE.Object3D,
    camera: THREE.Camera,
    anchor: THREE.Object3D,
    tip: THREE.Vector3 | undefined,
    k: number,
    mix: number,
    dt = 0,
    action = false,
  ) {
    if (released !== action) {
      // On a retrigger or interruption start from what was actually drawn.
      fromTurn.copy(lastTurn);
      fromOffset.copy(lastOffset);
      elapsed = 0;
      released = action;
    } else elapsed = Math.min(seconds, elapsed + Math.max(0, dt));
    if ((released || mix <= 0) && elapsed >= seconds) {
      lastTurn.identity();
      lastOffset.setScalar(0);
      return;
    }
    turn.identity();
    offset.setScalar(0);
    if (!released && mix > 0) {
      frame.multiplyMatrices(camera.matrixWorldInverse, anchor.matrixWorld);
      near.setFromMatrixPosition(frame);
      if (tip) back.copy(near).sub(offset.copy(tip).applyMatrix4(frame));
      else back.setFromMatrixColumn(frame, 2);
      if (near.z >= 0 || back.z <= 0) {
        reset();
        return;
      }
      near.x /= k;
      near.y /= k;
      back.x /= k;
      back.y /= k;
      up.setFromMatrixColumn(frame, 1);
      up.x /= k;
      up.y /= k;
      right.crossVectors(up, back.normalize()).normalize();
      up.crossVectors(back, right);
      turn.setFromRotationMatrix(change.makeBasis(right, up, back)).invert();
      turn.slerp(identity, 1 - mix);
      offset.set(near.x * (1 - mix), near.y * (1 - mix), near.z).sub(back.copy(near).applyQuaternion(turn));
    }
    if (elapsed < seconds) {
      const retained = 1 - THREE.MathUtils.smoothstep(elapsed, 0, seconds);
      turn.slerp(fromTurn, retained);
      offset.lerp(fromOffset, retained);
    }
    lastTurn.copy(turn);
    lastOffset.copy(offset);
    change.makeRotationFromQuaternion(turn).setPosition(offset);
    frame.makeScale(k, k, 1).premultiply(camera.matrixWorld);
    if (root.parent) frame.premultiply(parent.copy(root.parent.matrixWorld).invert());
    root.matrix.premultiply(change.premultiply(frame).multiply(frame.invert()));
    root.updateMatrixWorld(true);
  }
  return Object.assign(apply, { reset });
}

export async function createInfimaView(
  scene: THREE.Scene,
  actor: THREE.Object3D,
  worn?: THREE.Object3D,
): Promise<Viewmodel> {
  let kind = INFIMA_RIFLE;
  const { clip: CLIP, gunClip: GUN_CLIP } = kind,
    missing = `fpgun=${kind.name}: clip missing`;
  const loader = new GLTFLoader();
  const [clips, pistol, mag] = await Promise.all([
    loadClips(kind.anim),
    loader.loadAsync(kind.model),
    loader.loadAsync(kind.mag),
  ]);
  const own = await Promise.all([loadClips("/anim/warden-reload.hfa"), loader.loadAsync("/models/warden-round.glb")]);
  let brass: THREE.Material | undefined;
  pistol.scene.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | undefined;
    if (m?.name === "MI_TFA_AR_04") brass = m;
  });
  if (!brass) throw Error("Missing cartridge surface");
  kind = { ...kind, mags: { ...kind.mags, Reload: [12.9, 71.6], Reload_Empty: [16.5, 41] } };
  for (const n of ["Reload", "Reload_Empty"]) {
    const take = own[0].get("HF_Warden_" + n)!;
    clips.set(CLIP + n, onReloadClock(clips.get(CLIP + n)!, take));
    pistol.animations = pistol.animations.map((c) => (c.name === GUN_CLIP + n ? onReloadClock(c, take) : c));
  }
  const rig = armsOf(actor, worn);
  const poseClip = clips.get("HF_Warden_ForegroundHold")!;
  const dressed = foregroundHold(rig, handClip(poseClip));
  const exchange = reloadHand(
    rig,
    {
      part: own[0].get("HF_Warden_Reload")!,
      empty: own[0].get("HF_Warden_Reload_Empty")!,
      quick: own[0].get("HF_Warden_Quick")!,
      quickEmpty: own[0].get("HF_Warden_Quick_Empty")!,
    },
    handClip(poseClip).l,
    ["Reload", "Reload_Empty"].map((n) => pistol.animations.find((c) => c.name === GUN_CLIP + n)!),
    ["Reload", "Reload_Empty"].map((n) => clips.get(CLIP + n)!),
  );
  // The body's own gun came over with the arms: this view holds the pack's.
  for (const o of [...rig.getObjectByName("hand_r")!.children]) if (!(o as THREE.Bone).isBone) o.removeFromParent();
  const continuity = new ArmContinuity(rig, false, true);
  let option: ReturnType<typeof foregroundSupport> | undefined;
  let gloveContact: ReturnType<typeof supportContact> | undefined;
  const shore = new SwimDraw();
  const crawl = new Crawl(rig, actor);
  const mount = new THREE.Group();
  // The renderer keeps screen reflections off whatever the camera holds.
  mount.userData.firstPerson = true;
  mount.userData.holdName = poseClip.name;
  mount.matrixAutoUpdate = false;
  mount.visible = false;
  mount.add(rig);
  scene.add(mount);

  // In the pack the gun's Grip bone is attached to ik_hand_gun: the gun's root goes under that bone, turned back by
  // the Grip's own rest turn (the axis change of the export) and without its unit scale, which the arms' root carries.
  const root = pistol.scene.getObjectByName("Root")!,
    grip = root.getObjectByName("Grip")!,
    carrier = rig.getObjectByName("ik_hand_gun")!;
  root.updateMatrixWorld(true);
  const skinned: THREE.SkinnedMesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(o as THREE.SkinnedMesh);
  });
  // The sockets were placed with the gun in its bind pose, which the file's resting bones are not: each is hung on its
  // bone where that bone sits in the bind pose.
  const sockets: THREE.Object3D[] = [],
    skin = skinned[0],
    toBind = skin.bindMatrix.clone().invert();
  root.traverse((o) => {
    if (o.userData.bone) sockets.push(o);
  });
  for (const o of sockets) {
    const i = skin.skeleton.bones.findIndex((b) => b.name === o.userData.bone);
    skin.skeleton.bones[i].add(o);
    new THREE.Matrix4()
      .multiplyMatrices(skin.skeleton.boneInverses[i], toBind)
      .multiply(o.matrixWorld)
      .decompose(o.position, o.quaternion, o.scale);
  }
  const env = scene.environment;
  skinned.forEach((m) => checkParts(m, env, scene.environmentIntensity, true));
  root.position.set(0, 0, 0);
  root.quaternion.copy(grip.quaternion).invert();
  root.scale.setScalar(1);
  carrier.add(root);
  // The magazine is its own model in the pack, attached to the gun's Magazine bone, and the fresh one to Magazine_Reserve.
  const magFile = mag.scene.children.find((o) => o.getObjectByName("Root"))!,
    magTurn = magFile.getObjectByName("Root")!.quaternion.clone().invert();
  const magSkinned: THREE.SkinnedMesh[] = [];
  magFile.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) magSkinned.push(o as THREE.SkinnedMesh);
  });
  magSkinned.forEach((m) => checkParts(m, env, scene.environmentIntensity));
  // The spring is shut inside the magazine's walls and follower: nothing a hand can touch.
  const springs: THREE.Object3D[] = [];
  magFile.traverse((o) => {
    if (/^Spring_\d+_part$/.test(o.name)) springs.push(o);
  });
  springs.forEach((o) => o.removeFromParent());
  for (const m of magSkinned) {
    const g = m.geometry,
      index = g.getIndex()!,
      skin = g.getAttribute("skinIndex"),
      bones = m.skeleton.bones,
      kept: number[] = [];
    for (let i = 0; i < index.count; i += 3)
      if (!bones[skin.getX(index.getX(i))].name.startsWith("Spring"))
        kept.push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
    g.setIndex(kept);
  }
  let [main, reserve] = ["Magazine", "Magazine_Reserve"].map((at) => {
    const m = clone(magFile);
    m.position.set(0, 0, 0);
    m.quaternion.copy(magTurn);
    m.scale.setScalar(1);
    grip.getObjectByName(at)!.add(m);
    return m;
  });
  const magBone = grip.getObjectByName("Magazine")!,
    magRest = magBone.position.clone();
  // The pack's depletion clip lowers one round a frame from a full magazine: the main one shows the rounds left, the
  // fresh one is full.
  const depletion = mag.animations.find((c) => c.name.includes("FireDepletion"));
  if (!depletion) throw new Error(`fpgun=${kind.name}: magazine depletion clip missing`);
  fromZero(depletion);
  const capacity = new Set(depletion.tracks.map((t) => t.name.split(".")[0]).filter((n) => /^Bullet_\d+$/.test(n)))
    .size;
  const mainRounds = new THREE.AnimationMixer(main);
  const mainAt = mainRounds.clipAction(depletion);
  mainAt.play();
  mainAt.paused = true;
  const reserveRounds = new THREE.AnimationMixer(reserve),
    reserveAt = reserveRounds.clipAction(depletion);
  reserveAt.play();
  reserveAt.paused = true;
  reserveRounds.update(0);
  let shown = -1;
  let mainShows: ReturnType<typeof magazineRounds> | undefined;
  const part = own[1].scene.getObjectByProperty("isMesh", true) as THREE.Mesh;
  mainShows = magazineRounds(main, part.geometry, brass!);
  magazineRounds(reserve, part.geometry, brass!)(capacity);

  const arms = new THREE.AnimationMixer(rig),
    gun = new THREE.AnimationMixer(root);
  const act = (mixer: THREE.AnimationMixer, clip: THREE.AnimationClip | undefined) => {
    if (!clip) throw new Error(missing);
    const a = mixer.clipAction(clip);
    a.play();
    a.weight = 0;
    return a;
  };
  const transferBank = await loadClips("/anim/infima-rifle-transitions.hfa");
  const switchActions = { draw: act(arms, transferBank.get(CLIP + "Equip_Quick")) };
  const pose = Object.fromEntries(
    ["Aim_Pose", "Idle_Loop_Standing", "Idle_Loop_Crouched", kind.reload, "Reload_Empty"].map((n) => [
      n,
      act(arms, clips.get(CLIP + n)),
    ]),
  );
  const clipAt = (clip: string, reload: number) => reload * pose[clip].getClip().duration;
  // Played as the change from a reference pose, on whatever hold the arms are in.
  const additive = (
    n: string,
    ref: string,
    keep = (_: THREE.KeyframeTrack) => true,
    source: ReadonlyMap<string, THREE.AnimationClip> = clips,
  ) => {
    const clip = source.get(CLIP + n),
      base = source.get(CLIP + ref);
    if (!clip || !base) throw new Error(missing);
    // A track the reference lacks would be left whole by makeClipAdditive and added on top of the hold.
    const delta = clip.clone();
    delta.tracks = delta.tracks.filter((t) => keep(t) && base.tracks.some((r) => r.name === t.name));
    const a = arms.clipAction(
      THREE.AnimationUtils.makeClipAdditive(delta, 0, base),
      undefined,
      THREE.AdditiveAnimationBlendMode,
    );
    a.play();
    a.weight = 0;
    return a;
  };
  // A shot's clip is authored from its own hold, not ours: the gun kicks from where it is instead of jumping to the
  // clip's start.
  const kick = Object.fromEntries(
    [kind.hip, kind.aimed, ...(kind.auto ? [kind.auto] : [])].map((n) => [n, additive(n, n, undefined, undefined)]),
  );
  // The pack's walk and sprint loops, as their change from the hold they start from, so the crouched hold walks too.
  // (Its run loop carries the gun 69 degrees off the line, where the rules let a jog fire on the tick: not played.)
  // An aimed loop authored at the hip (the rifle's, 9 degrees off its aim pose) is taken from its own start, and without
  // the gun bone's own sway, which tips the aperture off the eye (20 px); the arms walk round the gun, the hands within 3 mm.
  const move = {
    walk: additive("Walk_F_Loop_Standing", "Idle_Loop_Standing"),
    sprint: additive(kind.sprint ?? "Sprint_F_Loop", "Idle_Loop_Standing"),
    aimed: additive("Walk_F_Loop_Aimed", "Walk_F_Loop_Aimed", (t) => !t.name.startsWith(`${carrier.name}.`)),
  };
  // The pack's aim transitions start and end on the hip hold (a dip, a push): a flourish over the move, never the move
  // itself. The move is the blend from the hold to the aim pose as the aim goes.
  const flourish = {
    in: additive("Transition_Aim_Start", "Transition_Aim_Start"),
    out: additive("Transition_Aim_End", "Transition_Aim_End"),
  };
  // The crouch transitions too, the aimed pair included: all four start and end on the hip hold within a degree, and the
  // holds themselves (standing, crouched) differ by less than one. The aim blend goes across them as it always does.
  const stanceKick = Object.fromEntries(
    ["Start", "End", "Start_Aimed", "End_Aimed"].map((k) => [
      k,
      additive(`Transition_Crouch_${k}`, `Transition_Crouch_${k}`),
    ]),
  );
  const gunClip = (n: string) => {
    const c = pistol.animations.find((c) => c.name === n);
    return c && fromZero(c);
  };
  const gunPose = Object.fromEntries(
    [
      ["rest", kind.rest],
      ["fire", `${GUN_CLIP}Fire`],
      ["reload", `${GUN_CLIP}${kind.reload}`],
      ["empty", `${GUN_CLIP}Reload_Empty`],
      ["locked", kind.locked],
    ].map(([k, n]) => [k, act(gun, gunClip(n))]),
  );
  const set = (
    actions: Record<string, THREE.AnimationAction>,
    weights: Record<string, number>,
    times: Record<string, number> = {},
  ) => {
    for (const [k, a] of Object.entries(actions)) {
      a.weight = weights[k] ?? 0;
      if (k in times) a.time = times[k];
    }
  };

  // The eye sits on the line over the sights of the pack's aim pose, as near the head as that line passes: every other
  // clip is then seen from where the pack's own camera was, and the aim pose looks straight down the sights.
  set(pose, { Aim_Pose: 1 });
  set(gunPose, { rest: 1 });
  arms.update(0);
  gun.update(0);
  rig.updateMatrixWorld(true);
  // The export's axis change does not carry the Grip's rest turn over as it is, so the socket's turn is taken from
  // the aim pose: barrel level and straight ahead of the face (the pack's aim pose holds the gun on the face's middle).
  const headAt = rig.getObjectByName("head")!.getWorldPosition(new THREE.Vector3());
  const ahead = grip.getWorldPosition(new THREE.Vector3()).sub(headAt).setY(0).normalize(),
    level = new THREE.Vector3(0, 1, 0);
  const wanted = new THREE.Matrix4().makeBasis(
    new THREE.Vector3().crossVectors(level, ahead),
    ahead.clone().negate(),
    level,
  );
  const carrierTurn = carrier.getWorldQuaternion(new THREE.Quaternion());
  const socket = carrierTurn
    .clone()
    .invert()
    .multiply(new THREE.Quaternion().setFromRotationMatrix(wanted))
    .multiply(grip.quaternion.clone().invert());
  console.info(
    `fpgun=${kind.name}: socket turn ${THREE.MathUtils.radToDeg(socket.angleTo(root.quaternion)).toFixed(1)} deg off the Grip's rest turn undone`,
  );
  root.quaternion.copy(socket);
  rig.updateMatrixWorld(true);
  // The sight line, from the mesh in the pose the parts are cut in (the file's gun space, metres: x right, y up, z ahead):
  // the aperture's centre is the middle of the widest closed empty circle among the rear sight's corners seen down the bore, the
  // post's tip the highest corner of the front sight in the column through it. Each is hung on its bone, in the aim pose.
  const sightAt =
    kind.sight &&
    (() => {
      const bones = skin.skeleton.bones;
      const rearGeometry = skinned.find((m) => m.geometry.userData.hideWhenScoped)?.geometry;
      const on = (name: string) => {
        const gs = name === kind.sight!.rear && rearGeometry ? rearGeometry : skin.geometry;
        const pos = gs.getAttribute("position"),
          si = gs.getAttribute("skinIndex"),
          sw = gs.getAttribute("skinWeight");
        const b = bones.findIndex((x) => x.name === name),
          out: THREE.Vector3[] = [];
        for (let i = 0; i < pos.count; i++) {
          let best = 0,
            at = 0;
          for (let k = 0; k < 4; k++)
            if (sw.getComponent(i, k) > best) {
              best = sw.getComponent(i, k);
              at = si.getComponent(i, k);
            }
          if (at === b) out.push(new THREE.Vector3().fromBufferAttribute(pos, i));
        }
        return out;
      };
      const rear = on(kind.sight.rear),
        front = on(kind.sight.front),
        box = new THREE.Box3().setFromPoints(rear);
      if (!rear.length || !front.length) throw Error("Missing sight surfaces for " + kind.name);
      const [cx, cy, r] = ringCentre(rear, box);
      const loop = rear.filter((p) => Math.hypot(p.x - cx, p.y - cy) < r * 1.05),
        ringZ = loop.reduce((t, p) => t + p.z, 0) / loop.length;
      const column = front.filter((p) => Math.abs(p.x - cx) < r / 3 && p.y < cy + r),
        top = Math.max(...column.map((p) => p.y));
      const tip = column.filter((p) => p.y > top - 1e-5),
        tipZ = tip.reduce((t, p) => t + p.z, 0) / tip.length;
      console.info(
        `fpgun=${kind.name}: aperture (${(cx * 1000).toFixed(2)}, ${(cy * 1000).toFixed(2)}, ${(ringZ * 1000).toFixed(1)}) mm, radius ${(r * 1000).toFixed(2)} mm; post tip ${(top * 1000).toFixed(2)} mm up, ${(tipZ * 1000).toFixed(1)} ahead`,
      );
      return (
        [
          [kind.sight.rear, new THREE.Vector3(cx, cy, ringZ)],
          [kind.sight.front, new THREE.Vector3(cx, top, tipZ)],
        ] as const
      ).map(([name, at]) => {
        const i = bones.findIndex((b) => b.name === name),
          bone = bones[i],
          o = new THREE.Object3D();
        o.position
          .copy(at)
          .applyMatrix4(
            new THREE.Matrix4()
              .multiplyMatrices(bone.matrixWorld, skin.skeleton.boneInverses[i])
              .premultiply(skin.bindMatrixInverse)
              .multiply(skin.bindMatrix),
          )
          .applyMatrix4(skin.matrixWorld)
          .applyMatrix4(bone.matrixWorld.clone().invert());
        o.name = `sight_${name}`;
        bone.add(o);
        return o;
      });
    })();
  // The sights are read by their three glowing dots: the eye is on the line through the front dot and the middle of
  // the rear two, as near the head as that line passes. (The highest metal over the rear socket is the notch's floor,
  // not the ears, which put the post low in the notch.)
  const glow: THREE.Vector3[] = [];
  if (sightAt) {
    const [rear, front] = sightAt.map((o) => o.getWorldPosition(new THREE.Vector3()));
    // The two points stand for the dots: the rear one behind the split, the front one ahead of it.
    glow.push(rear, front);
  } else
    grip.traverse((o) => {
      if (!o.name.endsWith("_part") || !((o as THREE.Mesh).material as THREE.Material).name.includes("Glow_Sight"))
        return;
      const pos = (o as THREE.Mesh).geometry.getAttribute("position");
      for (let i = 0; i < pos.count; i++)
        glow.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld));
    });
  const head = rig.getObjectByName("head")!.getWorldPosition(new THREE.Vector3());
  const headBone = rig.getObjectByName("head")!,
    mountInv = new THREE.Matrix4().copy(mount.matrixWorld).invert();
  const headInRig = new THREE.Matrix4().multiplyMatrices(mountInv, headBone.matrixWorld);
  const placeEye = (line: THREE.Vector3[]) => {
    const back = new THREE.Vector3().setFromMatrixColumn(grip.matrixWorld, 1).normalize(),
      up = new THREE.Vector3().setFromMatrixColumn(grip.matrixWorld, 2).normalize();
    const along = line.map((p) => p.dot(back)),
      split = (Math.min(...along) + Math.max(...along)) / 2;
    const [tip, notch] = [line.filter((p) => p.dot(back) < split), line.filter((p) => p.dot(back) >= split)].map((ps) =>
      new THREE.Box3().setFromPoints(ps).getCenter(new THREE.Vector3()),
    );
    back.copy(notch).sub(tip).normalize();
    up.addScaledVector(back, -up.dot(back)).normalize();
    const eye = notch.clone().addScaledVector(back, head.clone().sub(notch).dot(back));
    const right = new THREE.Vector3().crossVectors(up, back);
    return {
      tip,
      notch,
      eye,
      back,
      up,
      fromHead: headInRig
        .clone()
        .invert()
        .multiply(new THREE.Matrix4().makeBasis(right, up, back).setPosition(eye)),
    };
  };
  // The pack's camera rides the head bone, so its clips are authored as seen from the head: the eye is kept where it
  // sits from the head in the aim pose, and follows the head through every clip.
  const packEye = placeEye(glow),
    packMeshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) packMeshes.push(o as THREE.Mesh);
  });
  const ownEye = packEye;
  const { tip, notch } = ownEye,
    off = ownEye.eye.clone().sub(head);
  console.info(
    `fpgun=${kind.name}: eye from head bone (back) ${off.dot(ownEye.back).toFixed(3)} rig units, ${ownEye.eye.distanceTo(packEye.eye).toFixed(3)} from the pack gun's`,
  );
  const eyeAt = [packEye, ownEye].map((e) => {
    const p = new THREE.Vector3(),
      q = new THREE.Quaternion(),
      k = new THREE.Vector3();
    e.fromHead.decompose(p, q, k);
    return { p, q, k };
  });
  // The aimed eye's line of sight in the head's space, and how far back along it the aimed eye stands from the rest one.
  const eyeAxis = new THREE.Vector3(0, 0, 1).applyQuaternion(eyeAt[1].q),
    eyeBack = eyeAt[1].p.clone().sub(eyeAt[0].p).dot(eyeAxis);
  const eyeP = new THREE.Vector3(),
    eyeQ = new THREE.Quaternion(),
    eyeBlend = new THREE.Matrix4();
  const packEject = grip.getObjectByName("Eject_Casing")!,
    ejectAt = packEject;
  // The pack's muzzle socket is where a device threads on, inside the barrel (the rifle's 8 cm behind its front): the
  // flash starts at the front of the gun's own mesh, on the socket's line. Both packs point the bore down the grip's -y.
  const muzzleAt = new THREE.Object3D(),
    gripInv = grip.matrixWorld.clone().invert(),
    front = new THREE.Box3();
  grip.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.computeBoundingBox();
      front.union(m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld).applyMatrix4(gripInv));
    }
  });
  grip.add(muzzleAt);
  muzzleAt.position
    .copy(root.getObjectByName("SOCKET_Muzzle_Default")!.getWorldPosition(new THREE.Vector3()).applyMatrix4(gripInv))
    .setY(front.min.y);
  // Attach the same fittings seen on the soldier. Build their sockets in
  // metres, in the reference pose, before the mixer starts moving the arms.
  const fittingSocket = (where: THREE.Vector3) => {
    const socket = new THREE.Object3D();
    socket.position.copy(where).applyMatrix4(gripInv);
    const right = new THREE.Vector3().crossVectors(ownEye.up, ownEye.back);
    socket.quaternion
      .setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, ownEye.up, ownEye.back))
      .premultiply(grip.getWorldQuaternion(new THREE.Quaternion()).invert());
    socket.scale.setScalar(1 / grip.getWorldScale(new THREE.Vector3()).x);
    grip.add(socket);
    return socket;
  };
  const muzzleFit = fittingSocket(muzzleAt.position.clone().applyMatrix4(grip.matrixWorld));
  const sightFit = fittingSocket(notch);
  const frontDetail = sightFit.worldToLocal(tip.clone());
  const displayDetail = frontDetail;
  const frameAim = foregroundFrame();
  const dotPosition = new THREE.Vector3();
  let dotOn = false,
    marker: THREE.Object3D | undefined;
  const markerPlane = new THREE.Matrix4();
  const AIM_NEAR = +(kind.aimNear ?? 0);
  const REST = kind.restBy ?? [0, 0, 0],
    out = new THREE.Matrix4();
  const eyeNow = new THREE.Matrix4(),
    shrink = new THREE.Matrix4().makeScale(SHRINK, SHRINK, SHRINK);
  // The pack's showcase lowers the idle hold by code (its trailer: low in the middle, pointing ahead); without it the
  // gun sits high in the view. Turned about the eye, eased out as the gun comes up to the sights, through a reload and
  // into the sprint, whose clips frame themselves (the trailer's sprint keeps the slide's top in view).
  const lowered = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.08, 0, 0, "YXZ")),
    atRest = new THREE.Quaternion(),
    restTurn = new THREE.Matrix4();
  // The clips are framed for the pack's camera, 90 degrees across a 16:9 view (the trailer's sights measure to it within
  // 3 degrees); the world's is wider and zooms when aimed. Squeezing the arms across the view about the eye draws them as
  // that camera would, at the same depth, so the near plane and the sight line through the middle are untouched.
  const PACK_TAN = (Math.tan(Math.PI / 4) * 9) / 16,
    layer = new THREE.Matrix4();

  // A change of clip is blended out from where the bones were rather than cut (inertial blending): the gap is an offset
  // on each animated bone that dies away on a critically damped spring, 95% gone in BLEND seconds, the engine default
  // the pack's showcase blends its states with. Continuous changes (aim, speed, sprint) need none.
  const BLEND = 0.25,
    OMEGA = 4.74 / BLEND;
  // The arms only: the gun's own clips start from its rest, and a blended magazine would be seen flying from the well.
  const animated = new Set(
    [...clips.values()].flatMap((c) => c.tracks.map((t) => THREE.PropertyBinding.parseTrackName(t.name).nodeName)),
  );
  const gunBones = new Set<THREE.Object3D>(),
    blended: THREE.Object3D[] = [];
  root.traverse((o) => gunBones.add(o));
  rig.traverse((o) => {
    if ((o as THREE.Bone).isBone && animated.has(o.name) && !gunBones.has(o)) blended.push(o);
  });
  const gaps = blended.map((b) => ({
    p: new THREE.Vector3(),
    pv: new THREE.Vector3(),
    r: new THREE.Vector3(),
    rv: new THREE.Vector3(),
    detail: /^(?:(?:lowerarm|upperarm)_twist|clavicle|index|middle|thumb|ring|pinky)_/.test(b.name),
    out: b.position.clone(),
    was: b.position.clone(),
    outQ: b.quaternion.clone(),
    wasQ: b.quaternion.clone(),
    want: b.position.clone(),
    wantQ: b.quaternion.clone(),
  }));
  const q = new THREE.Quaternion(),
    qi = new THREE.Quaternion(),
    axis = new THREE.Vector3();
  const log = (r: THREE.Quaternion, v: THREE.Vector3) => {
    if (r.w < 0) r.set(-r.x, -r.y, -r.z, -r.w);
    const s = Math.sqrt(Math.max(0, 1 - r.w * r.w));
    return v.set(r.x, r.y, r.z).multiplyScalar(s < 1e-6 ? 2 : (2 * Math.acos(Math.min(1, r.w))) / s);
  };
  const CUT = 4.74 / 0.3;
  const spring = (y: THREE.Vector3, v: THREE.Vector3, dt: number, w = OMEGA) => {
    const e = Math.exp(-w * dt),
      j = axis.copy(y).multiplyScalar(w).add(v);
    y.addScaledVector(j, dt).multiplyScalar(e);
    v.addScaledVector(j, -w * dt).multiplyScalar(e);
  };
  // Eased at both ends over a fifth of the way each, so the middle is no faster than 1.25 times the mean.
  let mode = "",
    switched = false,
    kicks = 0,
    lastDt = 0;
  const gait = new THREE.Vector3(),
    gaitV = new THREE.Vector3(),
    gaitTo = new THREE.Vector3();

  let sprint = 0,
    idle = 0,
    fire = Infinity,
    fireClip = kind.hip,
    empty = false,
    reloading = false,
    rest = 1,
    aimDir = 0,
    aimT = Infinity,
    stride = 0,
    lastAds = 0;
  // Hidden, the view stands still: on its return its state is brought up to date, nothing played.
  let stance = "",
    stanceClip = "",
    stanceAt = Infinity,
    stale = true;
  const projection = new ForegroundProjection();
  let foregroundScale = 1;
  const neutralDepth = ownEye.eye.clone().sub(notch).dot(ownEye.back) - AIM_NEAR;
  const visibleSize = foregroundSize();
  let windowScale = 1;
  const shownView: Viewmodel = {
    root: mount,
    fittings: true,
    equip(_armoury, _file, fit) {
      frameAim.reset();
      windowScale = 1;
      showOptic(mount, !!fit?.dot);
      gloveContact?.restore();
      option?.restore();
      const brace = fit?.layers?.support;
      option = brace && foregroundSupport(rig, brace.first, brace.firstExit);
      gloveContact = brace && supportContact(rig, brace, "first");
      exchange.braced = !!brace;
      exchange.upright = !!brace?.layout.id.includes("vertical");
      foregroundScale = brace ? supportReserve : 1;
      dressSupport(mount, brace, true);
      if (fit?.dotModel) {
        // The pack's gun has raised detail outside the centre sample: its measured clearance.
        const eye = fitTo(sightFit, fit, root, 0.002);
        if (fit.dot) dotPosition.copy(eye.position).applyMatrix4(ownEye.fromHead);
      } else
        sightFit.getObjectByName("fit:dot")?.traverse((o) => {
          if (o.name === "fit:dot") o.visible = false;
        });
      dotOn = !!fit?.dot;
      marker = dotOn ? sightFit.getObjectByName("fit:reticle") : undefined;
      if (marker?.parent && fit?.dotModel) {
        const depth = neutralDepth - marker.parent.position.z - fit.dotModel.position.z;
        windowScale = windowProjection(depth);
      }
    },
    show(on) {
      if (!on) {
        exchange.reset();
        gloveContact?.reset();
      }
      mount.visible = on;
    },
    reset() {
      shore.reset();
      continuity.reset();
      crawl.reset();
      gloveContact?.reset();
      option?.restore();
      dressed?.restore();
      mode = "";
      switched = false;
      kicks = 0;
      lastDt = 0;
      gait.set(0, 0, 0);
      gaitV.set(0, 0, 0);
      gaitTo.set(0, 0, 0);
      sprint = 0;
      idle = 0;
      fire = Infinity;
      fireClip = kind.hip;
      empty = false;
      reloading = false;
      rest = 1;
      aimDir = 0;
      aimT = Infinity;
      stride = 0;
      lastAds = 0;
      exchange?.reset();
      stance = "";
      stanceClip = "";
      stanceAt = Infinity;
      stale = true;
    },
    muzzle() {
      return muzzleFit.getWorldPosition(new THREE.Vector3());
    },
    // The socket's x axis is the pack's throw: up and to the right, nothing back toward the eye.
    eject() {
      return {
        at: ejectAt.getWorldPosition(new THREE.Vector3()),
        dir: new THREE.Vector3().setFromMatrixColumn(ejectAt.matrixWorld, 0).normalize(),
      };
    },
    update(dt, camera, s, selected = true) {
      // The aim follows the rules' own (eased again by the view), from the frame the key goes down. It is followed while
      // the view is hidden too, so shown again mid-aim no flourish starts over.
      gloveContact?.restore();
      continuity.restore();
      crawl.restore();
      option?.restore();
      dressed?.restore();
      s = waterInput(s);
      const waterDraw = shore.step(dt, root, !!s.swim, !!(s.climb || s.shots || shoreAiming(s.ads) || s.reload >= 0));
      const wading = crawl.wading(s);
      const dir = aimMove(lastAds, s.ads, dt);
      if (dir && dir !== aimDir) {
        aimDir = dir;
        aimT = 0;
      } else aimT += dt;
      lastAds = s.ads;
      if (!mount.visible && !(selected && s.ads > 0.75)) {
        stale = true;
        return;
      }
      const st = s.stance ?? "stand";
      // The foreground stand is cloned again on a same-view refit.
      // Continue its last visible swing, but start a new draw in stance.
      if (stale) {
        stale = false;
        visibleSize.reset(windowScale);
        frameAim.reset();
        stance = st;
        stanceAt = Infinity;
        fire = Infinity;
        mode = "";
        // A hidden rig may still remember an old hand pose: start afresh.
        if (crawl.resume(s)) continuity.reset();
        const back = returned(s);
        // A draw's clip ends at the hold: laid over the sprint's lowered place, the gun would come into the picture late.
        gait.set(back.walk, wading ? 0 : back.raise, 0);
        gaitV.set(0, 0, 0);
        sprint = gait.y;
        rest = back.rest;
      }
      if (st !== stance) {
        stanceClip = stanceFlourish(stance, st, s.ads > 0.5);
        stance = st;
        stanceAt = 0;
      } else stanceAt += dt;
      const idleClip = stance === "crouch" ? "Idle_Loop_Crouched" : "Idle_Loop_Standing";
      idle += dt;
      // A shot while the last one's kick is under way is a change of clip, blended from where the arms are.
      if (s.shots > 0) {
        // The additive tracks restart at the hold. During a
        // burst a new spring from the last peak would stack impulses.
        if (fire < kick[fireClip].getClip().duration) kicks++;
        fireClip = s.ads > 0.5 ? kind.aimed : kind.auto && fire < 0.2 ? kind.auto : kind.hip;
        fire = 0;
      } else fire += dt;
      if (s.reload >= 0) empty = s.empty;
      reloading = s.reload >= 0;
      exchange?.step(s.reload, empty, dt);
      rest += THREE.MathUtils.clamp((reloading ? 0 : 1) - rest, -dt * 4, dt * 4);
      if (exchange?.opening) {
        rest = 0;
        continuity.reset();
      }
      const finish = reloadReturn(s.reload, empty);
      const rejoin = THREE.MathUtils.smootherstep(finish, 0, 1);
      if (finish > 0) rest = Math.max(rest, finish);
      const a = s.ads;
      stride += dt * strideRate(s.speed);
      if (waterDraw) set(switchActions, { draw: 1 }, { draw: (26 * waterDraw.progress) / 30 });
      else set(switchActions, {});
      if (waterDraw || reloading) {
        if (waterDraw) {
          set(pose, {});
          set(gunPose, { rest: 1 }, { rest: 0 });
        } else {
          const clip = empty ? "Reload_Empty" : kind.reload,
            t = clipAt(clip, s.reload);
          // Only a weighted idle can cut to another stance or aim pose.
          // Invalidate the current rifle blend once at that boundary.
          if (rejoin > 0 && dt > 0 && (stanceAt === 0 || aimT === 0) && /^rifle-(empty|reload)/.test(mode))
            mode = "rifle-return";
          set(
            pose,
            { [clip]: 1 - rejoin, [idleClip]: rejoin * (1 - s.ads), Aim_Pose: rejoin * s.ads },
            { [clip]: t, [idleClip]: idle % pose[idleClip].getClip().duration, Aim_Pose: 0 },
          );
          set(gunPose, { [empty ? "empty" : "reload"]: 1 }, { [empty ? "empty" : "reload"]: t });
        }
        set(kick, {});
        if (!waterDraw) set(move, {});
        set(flourish, {});
        set(stanceKick, {});
      } else {
        set(
          pose,
          { [idleClip]: 1 - a, Aim_Pose: a },
          { [idleClip]: idle % pose[idleClip].getClip().duration, Aim_Pose: 0 },
        );
        // The flourishes are changes from the hip hold: laid on by the share of the hold still in the pose, so the sights
        // are where the aim says they are.
        set(
          flourish,
          { in: aimDir > 0 ? 1 - a : 0, out: aimDir < 0 ? 1 - a : 0 },
          { in: Math.min(aimT, flourish.in.getClip().duration), out: Math.min(aimT, flourish.out.getClip().duration) },
        );
        const playing = stanceClip && stanceAt < stanceKick[stanceClip].getClip().duration;
        set(stanceKick, playing ? { [stanceClip]: 1 } : {}, playing ? { [stanceClip]: stanceAt } : {});
        // The shot hands back to the hold over its last 0.15 s.
        const dur = kick[fireClip].getClip().duration,
          f = fire < dur ? Math.min(1, (dur - fire) / 0.15) : 0;
        set(kick, { [fireClip]: f }, { [fireClip]: Math.min(fire, dur) });
        // Play the approach to the empty pose on the same clock as
        // the full take. Its first extreme is one 30 Hz source interval in.
        const locked = s.empty;
        set(gunPose, locked ? { locked: 1 } : { rest: 1 - f, fire: f }, {
          rest: 0,
          locked: 0,
          fire: Math.min(fire, dur),
        });
      }
      // Keep the gait spring running as the weapon comes back up on
      // shore. Blend the new stride into the second half of the draw.
      if (waterDraw || !reloading) {
        const landingWeight = waterDraw ? THREE.MathUtils.smoothstep(waterDraw.progress, 0.5, 1) : 1;
        // The loops share the step rhythm of the default view's bob, a loop to two steps. The walk comes in with ground
        // speed up to a walk (2.3 m/s), sprung over 0.35 s, as the rules reach a jog in a few ticks. The sprint goes down
        // sprung and comes up no later than the rules' raise, so the gun is up on the tick it may fire.
        const sp = !s.swim && s.grounded ? s.speed : 0,
          raise = wading ? 0 : ramp(s.lowered);
        spring(gait.sub(gaitTo.set(Math.min(1, sp / 2.3), raise, 0)), gaitV, dt, 4.74 / 0.35);
        gait.add(gaitTo);
        gait.y = Math.min(gait.y, wading ? 1 : raise);
        sprint = gait.y;
        const phase = (stride / (2 * Math.PI)) % 1,
          at = (k: keyof typeof move) => phase * move[k].getClip().duration;
        set(
          move,
          {
            walk: landingWeight * gait.x * (1 - sprint) * (1 - a),
            sprint: sprint * (1 - a) * (wading ? 1 : landingWeight),
            aimed: landingWeight * gait.x * a,
          },
          { walk: at("walk"), sprint: at("sprint"), aimed: at("aimed") },
        );
      } else if (reloading && gait.y > 0) {
        // A reload begun out of a sprint brings the gun up all the same, or it would jump there as the reload ends.
        const x = gait.x;
        spring(gait.sub(gaitTo.set(x, Math.min(gait.y, ramp(s.lowered)), 0)), gaitV, dt, 4.74 / 0.25);
        gait.add(gaitTo).setX(x);
        gait.y = Math.max(0, gait.y);
        sprint = gait.y;
      }
      // The mixer writes a bone only when its blend changed since the last frame: the bones are given back their unblended
      // pose first, so the gap is never added twice.
      blended.forEach((b, i) => {
        b.position.copy(gaps[i].want);
        b.quaternion.copy(gaps[i].wantQ);
      });
      arms.update(0);
      gun.update(0);
      // A turn of the aim part-way cuts one flourish for the other: blended like any change of clip.
      const now = waterDraw
        ? "draw"
        : reloading
          ? (empty ? "rifle-empty" : "rifle-reload") + exchange.goal
          : `hold ${aimDir} ${stance} ${kicks}`;
      if (now !== mode && dt > 0) {
        const first = !mode;
        mode = now;
        if (first)
          blended.forEach((b, i) => {
            gaps[i].out.copy(b.position);
            gaps[i].was.copy(b.position);
            gaps[i].outQ.copy(b.quaternion);
            gaps[i].wasQ.copy(b.quaternion);
          });
        blended.forEach((b, i) => {
          const g = gaps[i];
          g.p.subVectors(g.out, b.position);
          g.pv.subVectors(g.out, g.was).divideScalar(lastDt || dt);
          log(q.copy(g.outQ).multiply(qi.copy(b.quaternion).invert()), g.r);
          log(q.copy(g.outQ).multiply(qi.copy(g.wasQ).invert()), g.rv).divideScalar(lastDt || dt);
        });
        // Back from hidden there is no old motion to carry: no gap, and no speed to correct a frame on.
        switched = !first;
      } else if (switched && dt > 0) {
        // The gap's speed is the old motion less the new clip's own, known a frame on.
        switched = false;
        blended.forEach((b, i) => {
          const g = gaps[i];
          g.pv.addScaledVector(axis.subVectors(b.position, g.want), -1 / dt);
          g.rv.addScaledVector(log(q.copy(b.quaternion).multiply(qi.copy(g.wantQ).invert()), axis), -1 / dt);
        });
      }
      // A gun let go of mid-reload swings home more slowly than clips change, as the arm that holds it is on its own way.
      const homeward = exchange?.broken && !reloading ? CUT : undefined;
      blended.forEach((b, i) => {
        const g = gaps[i];
        g.want.copy(b.position);
        g.wantQ.copy(b.quaternion);
        spring(g.p, g.pv, dt, homeward);
        spring(g.r, g.rv, dt, homeward);
        b.position.add(g.p);
        const angle = g.r.length();
        if (angle > 1e-7) b.quaternion.premultiply(q.setFromAxisAngle(axis.copy(g.r).divideScalar(angle), angle));
        // Bound secondary joint turns on the displayed take only. The next
        // mixer sample still starts from the unmodified wantQ above.
        if (reloading && g.detail && dt > 0 && g.outQ.angleTo(b.quaternion) > 14.4 * dt)
          b.quaternion.copy(q.copy(g.outQ).rotateTowards(b.quaternion, 14.4 * dt));
        g.was.copy(g.out);
        g.out.copy(b.position);
        g.wasQ.copy(g.outQ);
        g.outQ.copy(b.quaternion);
      });
      if (dt > 0) lastDt = dt;
      // The support hand is let go through a reload, when it goes to the magazine.
      const hold = rest * rest * (3 - 2 * rest);
      mount.matrix.identity();
      mount.updateMatrixWorld(true);
      dressed.apply(exchange.support(hold), exchange.carrying(hold, dt), undefined, undefined);
      exchange?.apply();
      // The glove's fitted corrections belong to the pack's own hand path, key by key.
      if (gloveContact) gloveContact.idle = exchange.active;
      if (option) {
        mount.matrix.identity();
        mount.updateMatrixWorld(true);
        if (exchange?.on) {
          const { contact, travel, fingers } = exchange.grip();
          option.apply(a, contact, travel, 0, exchange.from, fingers);
        } else if (reloading) option.exchange(a, s.reload, empty, true);
        else option.apply(a, hold * (waterDraw ? THREE.MathUtils.smoothstep(waterDraw.progress, 0.8, 1) : 1));
      }
      exchange?.draw(dt);
      const left = Math.min(s.ammo ?? (s.empty ? 0 : capacity), capacity);
      if (left !== shown) {
        shown = left;
        mainAt.time = roundsAt(depletion, capacity, left);
        mainRounds.update(0);
      }
      mainShows?.(exchange.rounds(left));
      // The pack's magazine visibility events are missing from its export.
      const clip = empty ? "Reload_Empty" : kind.reload;
      const frames = reloading ? kind.mags?.[clip] : undefined,
        frame = clipAt(clip, s.reload) * 30 + 1;
      reserve.visible = reloading && (!frames || frame >= frames[0]);
      main.visible = !reloading || (frames ? frame < frames[1] : magBone.position.distanceTo(magRest) < 20);
      camera.updateMatrixWorld();
      headBone.updateWorldMatrix(true, false);
      const seen = a * a * (3 - 2 * a);
      // The way back from the gun's rear is taken early in the aim and given up late out of it: the arms bring the gun
      // up to the eye faster than the eye would otherwise have made room.
      const early = Math.min(1, a * 2.5),
        room = eyeBack > 0 ? early * early * (3 - 2 * early) : seen;
      eyeP
        .lerpVectors(eyeAt[0].p, dotOn ? dotPosition : eyeAt[1].p, seen)
        .addScaledVector(eyeAxis, eyeBack * (room - seen));
      eyeBlend.compose(eyeP, eyeQ.slerpQuaternions(eyeAt[0].q, eyeAt[1].q, seen), eyeAt[1].k);
      eyeNow
        .multiplyMatrices(mountInv.copy(mount.matrixWorld).invert(), headBone.matrixWorld)
        .multiply(eyeBlend)
        .invert();
      restTurn.makeRotationFromQuaternion(
        atRest.identity().slerp(lowered, (1 - a) * (1 - sprint) * rest * rest * (3 - 2 * rest)),
      );
      const frameScale = THREE.MathUtils.lerp(
        1,
        visibleSize.step(windowScale, dt),
        THREE.MathUtils.smoothstep(a * hold, 0.22, 0.94),
      );
      const k =
        (Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov) / 2) / PACK_TAN) * frameScale;
      const away = (1 - a * a * (3 - 2 * a)) * (1 - sprint);
      // Aimed, the gun's rear is within the camera's near edge and is cut flat: the view is drawn twice as large about the
      // eye, which is the same picture with the cut half as far.
      const away0 = 1 - away;
      const view = out
        .makeTranslation(REST[0] * away, REST[1] * away, REST[2] * away + AIM_NEAR * (1 - away))
        .multiply(eyeNow);
      layer.makeScale(k, k, 1).multiply(restTurn);
      const poseInView = crawl.apply(dt, s, mount, view, layer);
      const scale = SHRINK * (1 + away0);
      // Finish both strokes below the frame before the held model
      // returns. The same camera-space lift carries the wrists and prop.
      if (waterDraw) {
        const t = waterDraw.progress,
          ease = THREE.MathUtils.smoothstep;
        layer.elements[13] -= 0.046 * ease(t, 0, 0.45) * (1 - ease(t, 0.46, 0.9));
      }
      mount.matrix
        .copy(camera.matrixWorld)
        .multiply(layer)
        .multiply(shrink.makeScale(scale, scale, scale))
        .multiply(poseInView);
      continuity.apply(dt);
      exchange.hang(dt, [main, reserve], camera, !!(s.swim || s.climb));
      // Divide positive camera depth by this factor for world occlusion.
      mount.userData.viewDepthScale = scale;
      mount.updateMatrixWorld(true);
      gloveContact?.apply(s.reload, dt, empty);
      // At rest the two samples agree exactly. Let some of the animated
      // stride and the change of stance pass through the aim correction.
      // A separate camera-local blend releases it through actions.
      const strideMix = THREE.MathUtils.smoothstep(gait.x, 0.01, 0.85);
      const changing = stanceClip
        ? THREE.MathUtils.smoothstep(stanceAt, 0, 0.08) * (1 - THREE.MathUtils.smoothstep(stanceAt, 0.18, 0.36))
        : 0;
      // An empty reload may begin on the last shot's own display tick.
      // Align that sample before releasing into the magazine action.
      const lastShot = reloading && s.shots > 0 && s.ads > 0.99;
      const align = lastShot
        ? 1
        : THREE.MathUtils.smoothstep(a, 0.55, 0.9) *
          THREE.MathUtils.smoothstep(hold, 0.9, 1) *
          (marker ? 1 - 0.12 * Math.max(strideMix, changing) : 1);
      // Iron sights have no independently projected mark. Keep the actual
      // front and rear on the camera axis through the shot and recovery.
      // Preserve the kick in depth and the free motion of an optic housing.
      const released = marker ? fire < 0.1 : undefined;
      // Irons are back on the axis before the reload ends: a held trigger fires on its last tick.
      const settling = !marker && finish > 0;
      const activePose = !lastShot && !settling && !!(reloading || released);
      frameAim(mount, camera, marker?.parent ?? sightFit, marker ? undefined : displayDetail, k, align, dt, activePose);
      // Project the HUD marker after the final pose. The window can still move
      // with the clip while the fully aimed marker tracks the current camera.
      if (marker?.parent) {
        markerPlane.multiplyMatrices(camera.matrixWorldInverse, marker.parent.matrixWorld);
        const aimed = lastShot ? s.ads : a;
        projectReticle(markerPlane, marker.position, aimed, 0.014);
        // Held aim can stay high after the animated window has left the
        // centre. Fade the graphic at the edge instead of dragging it along
        // on the displaced frame. A resting window gets its original size.
        const gain = markerGain(marker.position.length(), reloading && !lastShot, marker.userData.aimOnly ? aimed : 1);
        marker.visible = gain > 0;
        // Keep the fitted mark at a constant apparent size through recoil.
        // Its geometry carries the player's size preference.
        const [across, up] = markFootprint(
          markerPlane,
          marker.position,
          camera.projectionMatrix.elements[5],
          frameScale,
        );
        marker.scale.set((gain || 1) * across, (gain || 1) * up, 1);
        marker.updateMatrixWorld(true);
      }
      projection.finish(mount, camera, scale, k, option?.handstop ? Math.max(foregroundScale, 1.5) : foregroundScale);
    },
  };
  return shownView;
}

// The marker lies in its parent's local XY plane. Solve for camera X = Y = 0
// without modifying the camera, animated model or simulation inputs.
export function projectReticle(plane: THREE.Matrix4, point: THREE.Vector3, ads: number, limit = 0.014) {
  const e = plane.elements,
    det = e[0] * e[5] - e[1] * e[4];
  if (ads <= 0.8 || Math.abs(det) < 1e-10) return point.set(0, 0, 0);
  const weight = THREE.MathUtils.smoothstep(ads, 0.8, 1);
  return point
    .set((e[4] * e[13] - e[5] * e[12]) / det, (e[1] * e[12] - e[0] * e[13]) / det, 0)
    .multiplyScalar(weight)
    .clampLength(0, limit);
}
