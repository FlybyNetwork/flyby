import * as THREE from "three/webgpu";

/** Takes out of each skinned mesh's skeleton the bones no vertex is weighted to, renumbering the skin indices: fewer bone
 *  matrices built and uploaded each frame, the same skinning. The bones stay in the scene graph for clips and pose code. */
export function trimSkins(root: THREE.Object3D): void {
  const byGeometry = new Map<THREE.BufferGeometry, THREE.SkinnedMesh[]>();
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (m.isSkinnedMesh) byGeometry.set(m.geometry, [...(byGeometry.get(m.geometry) ?? []), m]);
  });
  for (const [g, meshes] of byGeometry) {
    const sk = meshes[0].skeleton,
      si = g.getAttribute("skinIndex"),
      sw = g.getAttribute("skinWeight");
    // The indices are the geometry's: every mesh drawing it must be on the one skeleton.
    if (!si || !sw || meshes.some((m) => m.skeleton !== sk)) continue;
    const used = new Set<number>();
    for (let i = 0; i < si.count; i++)
      for (let k = 0; k < 4; k++) if (sw.getComponent(i, k) !== 0) used.add(si.getComponent(i, k));
    if (used.size >= sk.bones.length) continue;
    const keep = [...used].sort((a, b) => a - b),
      to = new Map(keep.map((b, i) => [b, i]));
    // An index under a zero weight adds nothing whichever bone it names.
    for (let i = 0; i < si.count; i++)
      for (let k = 0; k < 4; k++) si.setComponent(i, k, to.get(si.getComponent(i, k)) ?? 0);
    si.needsUpdate = true;
    const trimmed = new THREE.Skeleton(
      keep.map((b) => sk.bones[b]),
      keep.map((b) => sk.boneInverses[b]),
    );
    for (const m of meshes) m.bind(trimmed, m.bindMatrix);
  }
}

/** Takes out of a body the bones that carry none of its skin and have none under them that does (the pack's helper,
 *  corrective and hand-target bones), and gives the clips without their tracks: fewer bones to key, to place and to walk
 *  each frame, the same picture. Run after trimSkins, on a body nothing has been hung on yet. */
export function dropIdleBones(
  root: THREE.Object3D,
  clips: Map<string, THREE.AnimationClip>,
  keep: string[] = [],
): Map<string, THREE.AnimationClip> {
  const needed = new Set<THREE.Object3D>();
  // A bone named in `keep` stays though it carries no skin: something is hung on it later.
  for (const name of keep)
    for (let b = root.getObjectByName(name) ?? null; b && !needed.has(b); b = b.parent) needed.add(b);
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (m.isSkinnedMesh)
      for (const bone of m.skeleton.bones)
        for (let b: THREE.Object3D | null = bone; b && !needed.has(b); b = b.parent) needed.add(b);
    // A bone something drawn hangs from stays, with those above it.
    else if (!(o as THREE.Bone).isBone) for (let b = o.parent; b && !needed.has(b); b = b.parent) needed.add(b);
  });
  const gone = new Set<string>(),
    idle: THREE.Object3D[] = [];
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone && !needed.has(o)) {
      gone.add(o.name);
      if (needed.has(o.parent!)) idle.push(o);
    }
  });
  if (!idle.length) return clips;
  for (const bone of idle) bone.removeFromParent();
  const kept = new Map<string, THREE.AnimationClip>();
  for (const [name, clip] of clips) {
    const tracks = clip.tracks.filter((t) => !gone.has(t.name.slice(0, t.name.lastIndexOf("."))));
    kept.set(
      name,
      tracks.length === clip.tracks.length
        ? clip
        : new THREE.AnimationClip(clip.name, clip.duration, tracks, clip.blendMode),
    );
  }
  return kept;
}
