import * as THREE from "three/webgpu";
import { decodePack } from "./pack.ts";

/** Loads a baked animation pack as clips whose tracks address bones by name. */
export async function loadClips(url: string): Promise<Map<string, THREE.AnimationClip>> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`animation pack ${url}: ${res.status}`);
  const clips = new Map<string, THREE.AnimationClip>();
  for (const c of decodePack(await res.arrayBuffer())) {
    const times = Float32Array.from({ length: c.frames }, (_, f) => f / c.fps);
    const tracks: THREE.KeyframeTrack[] = [];
    c.quatNodes.forEach((node, n) =>
      tracks.push(
        new THREE.QuaternionKeyframeTrack(
          `${node}.quaternion`,
          times,
          c.q.subarray(n * c.frames * 4, (n + 1) * c.frames * 4),
        ),
      ),
    );
    // The root's travel is left in the clips at a hundredth of its size: a few centimetres a cycle, which snaps back
    // at every loop. The game moves the player itself, so the track is dropped.
    c.posNodes.forEach(
      (node, n) =>
        node !== "root" &&
        tracks.push(
          new THREE.VectorKeyframeTrack(
            `${node}.position`,
            times,
            c.p.subarray(n * c.frames * 3, (n + 1) * c.frames * 3),
          ),
        ),
    );
    clips.set(c.name, new THREE.AnimationClip(c.name, (c.frames - 1) / c.fps, tracks));
  }
  return clips;
}
