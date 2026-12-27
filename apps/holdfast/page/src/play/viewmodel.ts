// First-person arms and gun: a second copy of the soldier with everything but the arms cut away, held in the gun
// hold and placed against the camera. It is the player's own view only; the world body need not match it.
import { trimSkins } from "../anim/skin.ts";
import * as THREE from "three/webgpu";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { type Armoury, type Fit } from "./armoury.ts";
import type { Stance } from "../sim/types.ts";

const ARM = /^(upperarm|lowerarm|hand|wrist_inner|wrist_outer|thumb|index|middle|ring|pinky)_/;
// How far past the elbow each forearm is carried on, metres.
const SLEEVE = 0.7;

/** The bob's phase speed, radians a second at a ground speed: a turn of 2π is two steps. */
export const strideRate = (speed: number) => 4 + speed * 1.3;

export interface ViewmodelInput {
  /** 0 at the hip to 1 fully in the sights. */
  ads: number;
  /** Ground speed, m/s, and whether the feet are down. */
  speed: number;
  grounded: boolean;
  /** The rules' lowered amount for a sprint, 0 to 1. */
  lowered: number;
  /** How far through a reload, 0..1, or -1 when not reloading. */
  reload: number;
  /** Shots that left this frame. */
  shots: number;
  /** The magazine is out of rounds. */
  empty: boolean;
  /** Rounds left in the magazine. */
  ammo?: number;
  /** How far the view turned this frame, radians (left, up). */
  turnX: number;
  turnY: number;
  stance?: Stance;
  swim?: import("../anim/bodyModes.ts").Swimming;
  swimVertical?: number;
  swimFloor?: boolean;
  sprinting?: boolean;
  forward?: number;
  hit?: import("../anim/bodyModes.ts").Impact;
  lateral?: number;
  /** Share of the support arm given to the current vault or mantle. */
  climb?: number;
  climbProgress?: number;
  climbClip?: string;
  /** A point on a known ledge in camera space. */
  ledge?: THREE.Vector3;
}

export interface Viewmodel {
  /** This view can keep its own animation when a fitting is equipped. */
  readonly fittings?: boolean;
  /** An overlay can hide the selected view while its world-space effects are still live. */
  update(dt: number, camera: THREE.Camera, input: ViewmodelInput, selected?: boolean): void;
  show(on: boolean): void;
  /** Puts another gun in the hands; `seen` is the model others see it as (seenAs), when that is another. */
  equip(armoury: Armoury, file: string, fit?: Fit, seen?: string): void;
  /** Everything this draws, for a render that must leave it out. */
  readonly root: THREE.Object3D;
  /** Back to how it was when made: clocks, springs and strides. For a tool that replays; play never calls it. */
  reset?(): void;
  /** Where the muzzle is in the world, for the flash and the tracer. */
  muzzle(): THREE.Vector3;
  /** Where a spent case leaves the gun and which way it is thrown, when the gun marks it. */
  eject?(): { at: THREE.Vector3; dir: THREE.Vector3 };
}

/** Keeps the triangles on the arms: any that touch a forearm or hand (so a watch or glove stays whole), and, with
 *  `upper`, those wholly on the upper arm (so the arm does not end in an open cut, and nothing of the chest comes with it). */
function armsOnly(mesh: THREE.SkinnedMesh, upper: boolean): boolean {
  const g = mesh.geometry,
    skin = g.getAttribute("skinIndex"),
    weight = g.getAttribute("skinWeight"),
    index = g.getIndex();
  if (!skin || !weight || !index) return false;
  const part = mesh.skeleton.bones.map((b) => (!ARM.test(b.name) ? 0 : b.name.startsWith("upperarm") ? 1 : 2));
  const on = (v: number) => {
    let best = 0,
      at = 0;
    for (let k = 0; k < 4; k++)
      if (weight.getComponent(v, k) > best) {
        best = weight.getComponent(v, k);
        at = skin.getComponent(v, k);
      }
    return part[at];
  };
  const kept: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i),
      b = index.getX(i + 1),
      c = index.getX(i + 2);
    const pa = on(a),
      pb = on(b),
      pc = on(c);
    if (pa === 2 || pb === 2 || pc === 2 || (upper && pa && pb && pc)) kept.push(a, b, c);
  }
  if (!kept.length) return false;
  mesh.geometry = extended(mesh, g, kept);
  return true;
}

/** The kept arms with each forearm carried straight on past the elbow, as viewmodel arms are: the skin's open edge
 *  there is drawn out along the forearm, rigid with it, so the arm leaves the view instead of ending in a hole. */
function extended(mesh: THREE.SkinnedMesh, g: THREE.BufferGeometry, kept: number[]): THREE.BufferGeometry {
  const pos = g.getAttribute("position"),
    toLocal = mesh.bindMatrix.clone().invert();
  const bone = (name: string) => mesh.skeleton.bones.findIndex((b) => b.name === name);
  const bindAt = (i: number) =>
    new THREE.Vector3().setFromMatrixPosition(mesh.skeleton.boneInverses[i].clone().invert()).applyMatrix4(toLocal);
  // Edges used by one triangle only are the open edge. Kept in the triangle's own direction.
  const uses = new Map<string, number>();
  for (let i = 0; i < kept.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const a = kept[i + k],
        b = kept[i + ((k + 1) % 3)],
        key = a < b ? `${a},${b}` : `${b},${a}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  const added: { from: number; at: THREE.Vector3; bone: number }[] = [],
    index = [...kept],
    p = new THREE.Vector3();
  for (const side of ["l", "r"]) {
    const fore = bone(`lowerarm_${side}`),
      hand = bone(`hand_${side}`);
    if (fore < 0 || hand < 0) continue;
    const elbow = bindAt(fore),
      back = elbow.clone().sub(bindAt(hand)).normalize().multiplyScalar(SLEEVE);
    const made = new Map<number, number>();
    const far = (v: number) => {
      if (!made.has(v)) {
        made.set(v, pos.count + added.length);
        added.push({ from: v, at: p.fromBufferAttribute(pos, v).clone().add(back), bone: fore });
      }
      return made.get(v)!;
    };
    for (let i = 0; i < kept.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const a = kept[i + k],
          b = kept[i + ((k + 1) % 3)];
        if (uses.get(a < b ? `${a},${b}` : `${b},${a}`) !== 1) continue;
        if (
          p.fromBufferAttribute(pos, a).distanceTo(elbow) > 0.2 ||
          p.fromBufferAttribute(pos, b).distanceTo(elbow) > 0.2
        )
          continue;
        index.push(b, a, far(a), b, far(a), far(b));
      }
  }
  const out = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(g.attributes) as [string, THREE.BufferAttribute][]) {
    const size = attr.itemSize,
      array = new (attr.array.constructor as new (n: number) => THREE.TypedArray)((pos.count + added.length) * size);
    array.set(attr.array.subarray(0, pos.count * size));
    added.forEach((v, n) => {
      for (let k = 0; k < size; k++) array[(pos.count + n) * size + k] = attr.array[v.from * size + k];
      const o = (pos.count + n) * size;
      if (name === "position") {
        array[o] = v.at.x;
        array[o + 1] = v.at.y;
        array[o + 2] = v.at.z;
      }
      if (name === "skinIndex") {
        array[o] = v.bone;
        array[o + 1] = array[o + 2] = array[o + 3] = 0;
      }
      if (name === "skinWeight") {
        array[o] = 1;
        array[o + 1] = array[o + 2] = array[o + 3] = 0;
      }
    });
    out.setAttribute(name, new THREE.BufferAttribute(array, size, attr.normalized));
  }
  out.setIndex(index);
  return out;
}

/** A copy of the soldier cut down to its arms, for the player's own view. With `arms` (a model of the arms alone, on
 *  the soldier's skeleton) the copy keeps the soldier's bones and what hangs from them, and wears those arms instead. */
export function armsOf(actor: THREE.Object3D, arms?: THREE.Object3D): THREE.Object3D {
  const rig = SkeletonUtils.clone(actor);
  const drop: THREE.Object3D[] = [];
  if (arms) {
    const bones = new Map<string, THREE.Bone>(),
      worn: THREE.SkinnedMesh[] = [];
    rig.traverse((o) => {
      if ((o as THREE.Bone).isBone) bones.set(o.name, o as THREE.Bone);
      else if ((o as THREE.SkinnedMesh).isSkinnedMesh) drop.push(o);
    });
    // The sleeve ends open at the elbow: it is carried straight on, as the cut body's is, so the arm leaves the view.
    // Once for a model, and before its unused bones go: the forearm's own bone carries the added length.
    arms.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh || m.userData.sleeved || !m.geometry.index) return;
      m.geometry = extended(m, m.geometry, Array.from(m.geometry.index.array));
      m.userData.sleeved = true;
    });
    // Only the bones the arms' skin is weighted to are asked of the soldier.
    trimSkins(arms);
    arms.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) worn.push(o as THREE.SkinnedMesh);
    });
    // A bone the soldier's copy lacks would leave the skin on a bone that never moves: the body's own arms are worn.
    const lacking = worn.flatMap((m) => m.skeleton.bones).find((b) => !bones.has(b.name));
    if (lacking) {
      console.warn(`[holdfast] arms: the soldier has no bone ${lacking.name}; the body's own arms are worn instead`);
      drop.length = 0;
    } else {
      for (const o of drop) o.removeFromParent();
      for (const from of worn) {
        const mesh = new THREE.SkinnedMesh(from.geometry, from.material);
        mesh.name = from.name;
        mesh.frustumCulled = false;
        rig.add(mesh);
        mesh.bind(
          new THREE.Skeleton(
            from.skeleton.bones.map((b) => bones.get(b.name)!),
            from.skeleton.boneInverses,
          ),
          from.bindMatrix,
        );
      }
      // As the cut body's arms: at the eye, neither casting nor taking shadows.
      rig.traverse((o) => {
        o.castShadow = o.receiveShadow = false;
      });
      return rig;
    }
  }
  // A soldier that is one mesh wears straps and a jacket over the upper arm, and pieces of them come with it into the
  // corner of the view: its arms are kept from the elbow down, the sleeve carried back from there.
  let meshes = 0;
  rig.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) meshes++;
  });
  rig.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    // Shrunk against the eye it sits inside the world body's shadow volume: it neither casts nor takes shadows.
    o.castShadow = o.receiveShadow = false;
    o.frustumCulled = false;
    // The shirt's rolled sleeves bunch at the elbow and fill the view with a long gun up: the arms are drawn bare.
    if (mesh.isSkinnedMesh && (/Shirt/.test((mesh.material as THREE.Material).name) || !armsOnly(mesh, meshes > 1)))
      drop.push(o);
  });
  for (const o of drop) o.removeFromParent();
  return rig;
}

/** One view a gun: the view made for the gun in hand is the one shown and moved, and `rest` serves every other gun. */
export function viewByGun(rest: Viewmodel, own: Record<string, Viewmodel>): Viewmodel {
  const views = [...new Set([rest, ...Object.values(own)])];
  let now = rest,
    shown = false;
  return {
    fittings: views.every((v) => !!v.fittings),
    get root() {
      return now.root;
    },
    // A hidden view is moved on too: it keeps what it needs to come back in step (the stance, the aim).
    update(dt, camera, input, selected = true) {
      // Holstered weapons follow aim and stance and play no moves. Mutually exclusive bodies
      // share a weapon clock and only its fitted body needs a tick.
      for (const v of views) if (v !== now) v.update(dt, camera, { ...input, reload: -1, shots: 0 }, false);
      now.update(dt, camera, input, selected);
    },
    // Every other view is hidden too: the warm-up shows them all at once.
    show(on) {
      shown = on;
      for (const v of views) v.show(on && v === now);
    },
    equip(armoury, file, fit, seen) {
      const candidate = (seen !== undefined && own[seen]) || own[file] || rest;
      const next = fit?.dot && !candidate.fittings ? rest : candidate;
      if (next !== now) {
        now.show(false);
        now = next;
        now.show(shown);
      }
      now.equip(armoury, file, fit, seen);
    },
    reset() {
      for (const v of views) v.reset?.();
    },
    muzzle: () => now.muzzle(),
    eject: () => now.eject?.() as { at: THREE.Vector3; dir: THREE.Vector3 },
  };
}
