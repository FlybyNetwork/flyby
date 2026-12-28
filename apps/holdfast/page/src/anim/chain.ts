import * as THREE from "three/webgpu";

const KEPT = Symbol("chain");
interface Kept {
  own: Float64Array;
  above: Float64Array | null;
  version: number;
  parent: number;
  stale: boolean;
}
type Linked = THREE.Object3D & { [KEPT]?: Kept };
const slow = THREE.Object3D.prototype.updateWorldMatrix;
let versions = 0;

/** Brings `o` and what is above it up to date, redoing only what moved, and gives the version of its world matrix. */
function refresh(o: Linked): number {
  const k = o[KEPT]!,
    up = o.parent as Linked | null;
  let above = 0;
  if (up?.[KEPT]) above = refresh(up);
  else if (up) {
    // What is above the body (the scene) is brought up to date as ever, and counts as moved when its matrix changed.
    slow.call(up, true, false);
    const e = up.matrixWorld.elements,
      was = (k.above ??= new Float64Array(16).fill(NaN));
    let same = true;
    for (let i = 0; i < 16; i++)
      if (was[i] !== e[i]) {
        same = false;
        was[i] = e[i];
      }
    above = same ? k.parent : ++versions;
  }
  const p = o.position,
    q = o.quaternion,
    s = o.scale,
    c = k.own;
  const same =
    c[0] === p.x &&
    c[1] === p.y &&
    c[2] === p.z &&
    c[3] === q.x &&
    c[4] === q.y &&
    c[5] === q.z &&
    c[6] === q.w &&
    c[7] === s.x &&
    c[8] === s.y &&
    c[9] === s.z;
  if (!same) {
    compose.call(o);
    c[0] = p.x;
    c[1] = p.y;
    c[2] = p.z;
    c[3] = q.x;
    c[4] = q.y;
    c[5] = q.z;
    c[6] = q.w;
    c[7] = s.x;
    c[8] = s.y;
    c[9] = s.z;
  }
  if (!same || k.stale || above !== k.parent) {
    if (up) o.matrixWorld.multiplyMatrices(up.matrixWorld, o.matrix);
    else o.matrixWorld.copy(o.matrix);
    k.parent = above;
    k.stale = false;
    k.version = ++versions;
  }
  return k.version;
}

const compose = THREE.Object3D.prototype.updateMatrix;
/** Any other making of the local matrix (the renderer's pass over the scene) is noted: the matrix then stands for the
 *  place, turn and size it was made from, not the ones last read, and the world matrix is made again at the next read. */
function noted(this: Linked): void {
  compose.call(this);
  const k = this[KEPT]!,
    p = this.position,
    q = this.quaternion,
    s = this.scale,
    c = k.own;
  c[0] = p.x;
  c[1] = p.y;
  c[2] = p.z;
  c[3] = q.x;
  c[4] = q.y;
  c[5] = q.z;
  c[6] = q.w;
  c[7] = s.x;
  c[8] = s.y;
  c[9] = s.z;
  k.stale = true;
}

function quick(this: Linked, parents: boolean, children: boolean): void {
  if (!parents || children || !this.matrixAutoUpdate || !this.matrixWorldAutoUpdate) slow.call(this, parents, children);
  else refresh(this);
}

/** Makes reading where a bone of this body is cheap: a read brings the bone and those above it up to date, and from
 *  here on that redoes only the ones whose place, turn or size changed since the last read, or that hang from one that
 *  did. The matrices are the same, to the bit, as recomputing the whole chain each time. A matrix written by hand on
 *  one of these (not made by updateMatrix from its place, turn and size) is not seen. */
export function quickChains(root: THREE.Object3D): void {
  const link = (o: Linked) => {
    if (o[KEPT]) return;
    o[KEPT] = { own: new Float64Array(10).fill(NaN), above: null, version: 0, parent: -1, stale: false };
    o.updateWorldMatrix = quick;
    o.updateMatrix = noted;
  };
  link(root);
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone) link(o);
  });
}
