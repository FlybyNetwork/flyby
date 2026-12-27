import * as THREE from "three/webgpu";

/** Box whose UVs are in metres, so tiling surfaces keep their real scale on every face. */
export function boxGeo(w: number, h: number, d: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const pos = g.getAttribute("position");
  const nor = g.getAttribute("normal");
  const uvs = g.getAttribute("uv");
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = pos.getY(i),
      z = pos.getZ(i);
    const nx = Math.abs(nor.getX(i)),
      ny = Math.abs(nor.getY(i));
    if (nx > 0.5) uvs.setXY(i, z, y);
    else if (ny > 0.5) uvs.setXY(i, x, z);
    else uvs.setXY(i, x, y);
  }
  return g;
}
