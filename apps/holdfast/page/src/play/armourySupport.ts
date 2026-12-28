import { rigidCopy } from "./armouryDetails.ts";
import { Group, Quaternion, type AnimationClip, type Object3D } from "three/webgpu";
import { skinContact } from "../anim/skinContact.ts";
import { ArmContinuity } from "../anim/armContinuity.ts";

type Bank = ReadonlyMap<string, AnimationClip>;
type SupportLayout = { model: string; id: string; take: string; frame: string; foreground: readonly number[] };
type Config = Omit<SupportLayout, "id"> & { scene: string; poses: string; release: string; contact: string };
type Reader = { scene: (path: string) => Promise<Object3D>; clips: (path: string) => Promise<Bank> };

export async function readSupport(spec: Config, source: Reader) {
  const [art, clips, release, contact] = await Promise.all([
    source.scene(spec.scene),
    source.clips(spec.poses),
    source.clips(spec.release),
    source.clips(spec.contact),
  ]);
  return prepareSupport({ ...spec, id: "grip-vertical" }, art, clips, release, contact);
}

function prepareSupport(layout: SupportLayout, original: Object3D, clips: Bank, paths: Bank, contact: Bank) {
  const { id } = layout;
  const scene = new Group();
  const tracks = clips.get("ART_" + layout.take)?.tracks;
  const p = tracks?.find((t) => t.name === "support.position")?.values;
  const q = tracks?.find((t) => t.name === "support.quaternion")?.values;
  if (
    tracks?.length !== 2 ||
    p?.length !== 3 ||
    q?.length !== 4 ||
    !p.every(Number.isFinite) ||
    !q.every(Number.isFinite) ||
    Math.abs(Math.hypot(...q) - 1) > 0.001
  )
    throw Error("Invalid support transform " + id);
  scene.position.fromArray(p);
  scene.quaternion.fromArray(q).normalize();
  scene.add(original.clone());
  if (!scene.children.length) throw Error("Missing trial artwork " + id);
  const first = paths.get("held_FP_" + id),
    third = paths.get("held_TP_" + id);
  const firstExit = paths.get("FP_" + id),
    thirdExit = paths.get("TP_" + id);
  if (!first || !third || !firstExit || !thirdExit) throw Error("Missing paired support motion " + id);
  return { layout, scene, first, third, firstExit, thirdExit, contact };
}
export type SupportArt = ReturnType<typeof prepareSupport>;

// The displayed grip may change between takes. A sparse track follows
// the actual action phase. Never accumulate it into the next base pose.
export function supportContact(root: Object3D, option: SupportArt, view: "first" | "third") {
  const { contact } = option;
  // Fitted turns are additive. Even with both raw tracks within their
  // angular budgets the composed elbow can turn too far in one frame.
  // Constrain only the arm this offline fit is allowed to move.
  const left = root.getObjectByName("clavicle_l");
  if (!left) throw Error("Missing support shoulder");
  const model = option.layout.model;
  const bind = (key: string, clip: string) => skinContact(left, contact, key + "-" + view, clip);
  const normal = bind(model, "reload"),
    empty = bind(model, "empty");
  if (!normal || !empty) throw Error("Incomplete support contact " + view);
  // The shared action is measured after its own rate limiter. Apply a
  // sparse, shape-specific correction in exactly that frame. Restoring
  // in reverse keeps a re-seek or interrupted reload independent.
  const key = model + "-" + option.layout.id;
  const release = bind(key, "reload"),
    exchange = bind(key, "empty");
  const limiter = () => new ArmContinuity(left, true);
  const finalPose = limiter(),
    swept = release || exchange ? limiter() : undefined;
  return {
    restore() {
      swept?.restore();
      release?.restore();
      exchange?.restore();
      finalPose.restore();
      normal.restore();
      empty.restore();
    },
    reset() {
      this.restore();
      finalPose.reset();
      swept?.reset();
    },
    /** Set while another motion has the hand. */
    idle: false,
    apply(progress: number, dt: number, ended: boolean) {
      this.restore();
      if (this.idle) {
        this.reset();
        return;
      }
      (ended ? empty : normal).apply(progress, dt);
      finalPose.apply(dt);
      (ended ? exchange : release)?.apply(progress, dt);
      swept?.apply(dt);
    },
  };
}

export function dressSupport(root: Object3D, art?: SupportArt, first = false) {
  const previous = root.getObjectByName("fit:support");
  if (!art) {
    previous?.removeFromParent();
    return;
  }
  const { scene, layout } = art;
  const base = root.getObjectByName(first ? "Grip" : layout.frame);
  if (!base) throw Error("Missing support artwork base " + layout.frame);
  if (
    previous?.parent === base &&
    previous.userData.reviewItem === layout.id &&
    previous.userData.source === scene.uuid
  )
    return;
  const detail = new Group();
  detail.name = "fit:support";
  detail.userData.reviewItem = layout.id;
  detail.userData.source = scene.uuid;
  detail.add(rigidCopy(base, scene, "support", previous));
  if (first) {
    detail.position.fromArray(layout.foreground).multiplyScalar(100);
    detail.quaternion.copy(new Quaternion(0, Math.SQRT1_2, Math.SQRT1_2, 0));
    detail.scale.setScalar(100);
  }
  detail.traverse((o) => {
    o.frustumCulled = false;
    o.layers.mask = base.layers.mask;
  });
  previous?.removeFromParent();
  base.add(detail);
}
