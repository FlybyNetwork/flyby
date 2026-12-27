import type { Object3D } from "three/webgpu";
import { reach } from "./viewmodelCrawl.ts";
import { supportExchange } from "../anim/supportPath.ts";
import { SupportGrip } from "../anim/gloveFit.ts";
import type { Sockets } from "./armoury.ts";
import { supportContact, type SupportArt } from "./armourySupport.ts";

// Play already owns the body mixer, magazine and firing hand. Apply only
// the fitted left-hand correction, after its ordinary support pass. Work
// in the drawn item's frame so a remote bone follower works identically.
export function bindSupport(root: Object3D, sockets: Sockets, option: SupportArt) {
  const { layout } = option;
  let item = sockets.fore?.parent;
  while (item && item.name !== layout.frame) item = item.parent;
  const art = item;
  const attached = art?.getObjectByName("fit:support");
  if (!art || layout.model !== "warden" || attached?.userData.reviewItem !== layout.id || attached.parent !== art)
    throw Error("Unbound fitted support " + layout.id);
  const grip = new SupportGrip(root, option.third, option.thirdExit);
  const contact = supportContact(root, option, "third");
  const arm = ["upperarm_l", "lowerarm_l", "hand_l"].map((name) => {
    const bone = root.getObjectByName(name);
    if (!bone) throw Error("Missing support joint " + name);
    return bone;
  });
  const saved = [arm[0].parent!, ...arm, ...grip.digits.map((d) => d.bone)].map((bone) => ({
    bone,
    prior: bone.quaternion.clone(),
  }));
  const solve: Parameters<SupportGrip["apply"]>[3] = (_, goal) => reach(arm, goal);
  let changed = false,
    released = false;
  function restore() {
    if (!changed) return;
    contact?.restore();
    grip.reach?.restore();
    for (const { bone, prior } of saved) bone.quaternion.copy(prior);
    changed = false;
  }
  function reset() {
    restore();
    contact?.reset();
    grip.travel = 0;
  }
  return {
    restore,
    reset,
    release() {
      reset();
      released = true;
    },
    apply(dt: number, reload: number, empty: boolean, weight: number) {
      if (released || changed) throw Error("Invalid fitted support lifecycle");
      if (!Number.isFinite(dt + reload + weight) || dt < 0 || reload > 1 || (reload < 0 && reload !== -1))
        throw Error("Invalid fitted support sample");
      if (weight <= 0) {
        reset();
        return;
      }
      for (const { bone, prior } of saved) prior.copy(bone.quaternion);
      changed = true;
      const sample = supportExchange(reload, empty);
      grip.travel = sample.travel;
      if (sample.contact) grip.apply(art, 0, sample.contact * weight, solve);
      contact?.apply(reload, dt, empty);
    },
  };
}
