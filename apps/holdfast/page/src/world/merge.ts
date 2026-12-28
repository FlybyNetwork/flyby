import * as THREE from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { SunLight } from "three/addons/lights/SunLight.js";
import { CASCADE_ONLY } from "../render/engine.ts";

/** Whether a mesh can be drawn as part of a merged one and look the same: whole, opaque, one material, not mirrored,
 *  and with nothing hung under it that leaving its parent would take along. */
function mergeable(m: THREE.Mesh): boolean {
  const g = m.geometry;
  return (
    !m.children.length &&
    !(m as THREE.InstancedMesh).isInstancedMesh &&
    !(m as THREE.SkinnedMesh).isSkinnedMesh &&
    !Array.isArray(m.material) &&
    !m.material.transparent &&
    m.frustumCulled &&
    m.renderOrder === 0 &&
    !m.customDepthMaterial &&
    !Object.keys(g.morphAttributes).length &&
    g.drawRange.start === 0 &&
    g.drawRange.count === Infinity &&
    m.matrixWorld.determinant() > 0
  );
}

/** Casts a skinned body's shadow in one draw per cascade: its plain skinned meshes, merged per skeleton and shadow side into
 *  one shadow-only mesh on the same bones, and no longer casting themselves. Returns the merged meshes. */
export function mergeSkinnedCasters(root: THREE.Object3D, layer: number): THREE.SkinnedMesh[] {
  root.updateWorldMatrix(true, true);
  const groups = new Map<string, THREE.SkinnedMesh[]>();
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (
      !m.isSkinnedMesh ||
      !m.castShadow ||
      Array.isArray(m.material) ||
      Object.keys(m.geometry.morphAttributes).length
    )
      return;
    // The shadow pass takes only these from a mesh's material: any of them set and the part keeps its own draw.
    const mat = m.material as THREE.MeshStandardNodeMaterial;
    if (
      mat.transparent ||
      mat.alphaTest > 0 ||
      mat.alphaMap ||
      mat.positionNode ||
      mat.castShadowNode ||
      mat.castShadowPositionNode ||
      mat.maskShadowNode
    )
      return;
    const key = `${m.skeleton.uuid}|${mat.side}|${mat.shadowSide}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  });
  const merged: THREE.SkinnedMesh[] = [];
  for (const parts of groups.values()) {
    if (parts.length < 2) continue;
    // Each part to the bones' bind space, so the merged mesh binds with no matrix of its own.
    const geometry = mergeGeometries(
      parts.map((m) => {
        const src = m.geometry,
          n = src.getAttribute("position").count,
          g = new THREE.BufferGeometry();
        g.setAttribute("position", src.getAttribute("position").clone());
        g.setAttribute("normal", src.getAttribute("normal").clone());
        const index = src.getAttribute("skinIndex"),
          weight = src.getAttribute("skinWeight");
        g.setAttribute(
          "skinIndex",
          new THREE.Uint16BufferAttribute(
            Array.from({ length: n * 4 }, (_, i) => index.getComponent(i >> 2, i & 3)),
            4,
          ),
        );
        g.setAttribute(
          "skinWeight",
          new THREE.Float32BufferAttribute(
            Array.from({ length: n * 4 }, (_, i) => weight.getComponent(i >> 2, i & 3)),
            4,
          ),
        );
        g.setIndex(src.index ? Array.from(src.index.array) : Array.from({ length: n }, (_, i) => i));
        return g.applyMatrix4(m.bindMatrix);
      }),
    );
    if (!geometry) continue;
    const mesh = new THREE.SkinnedMesh(geometry, parts[0].material);
    mesh.name = "shadowCaster";
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.layers.set(layer);
    parts[0].parent!.add(mesh);
    mesh.bind(parts[0].skeleton, new THREE.Matrix4());
    for (const m of parts) m.castShadow = false;
    merged.push(mesh);
  }
  return merged;
}

/** Draws static scenery as few meshes: visible meshes under `roots` that share a material, a place in their root's order
 *  and a `cell`-metre square are merged into one mesh in `scene` (the world's root), with that place as its render order. Merged pieces leave their parents,
 *  emptied roots leave the scene. Only for what never moves, breaks or is looked up by name. Returns the merged meshes. */
export function mergeStatic(scene: THREE.Object3D, roots: THREE.Object3D[], cell = 100): THREE.Mesh[] {
  const groups = new Map<
    string,
    {
      material: THREE.Material;
      slot: number;
      origin: THREE.Vector3;
      source: THREE.Mesh;
      parts: THREE.BufferGeometry[];
      pieces: THREE.Mesh[];
    }
  >();
  const origins = new Map<string, THREE.Vector3>(),
    at = new THREE.Vector3(),
    toOrigin = new THREE.Matrix4();
  for (const root of roots) {
    root.updateWorldMatrix(true, true);
    at.setFromMatrixPosition(root.matrixWorld);
    const area = `${Math.floor(at.x / cell)},${Math.floor(at.z / cell)}`;
    // One origin per area, at its first root: coordinates stay small.
    const origin = origins.get(area) ?? at.clone();
    origins.set(area, origin);
    let slot = 0;
    root.traverseVisible((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      // Where two of a root's faces coincide (a window's glass on its wall) the one drawn later wins, and the later in
      // the root's order is the one meant to show: merging only within a place in that order keeps the places apart.
      const place = slot++;
      if (!mergeable(m)) return;
      const part = new THREE.BufferGeometry();
      for (const [name, attr] of Object.entries(m.geometry.attributes)) part.setAttribute(name, attr.clone());
      part.setIndex(m.geometry.getIndex()?.clone() ?? null);
      part.applyMatrix4(toOrigin.makeTranslation(-origin.x, -origin.y, -origin.z).multiply(m.matrixWorld));
      const material = m.material as THREE.Material,
        layout = Object.entries(part.attributes)
          .map(([n, a]) => `${n}:${a.itemSize}:${a.array.constructor.name}:${a.normalized}`)
          .sort();
      const key = [
        material.uuid,
        place,
        area,
        m.castShadow,
        m.receiveShadow,
        m.layers.mask,
        !!part.index,
        ...layout,
      ].join("|");
      const group = groups.get(key) ?? { material, slot: place, origin, source: m, parts: [], pieces: [] };
      group.parts.push(part);
      group.pieces.push(m);
      groups.set(key, group);
    });
  }
  const merged: THREE.Mesh[] = [];
  for (const { material, slot, origin, source, parts, pieces } of groups.values()) {
    const geometry = mergeGeometries(parts);
    if (!geometry) continue;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `static:${material.name || material.type}`;
    mesh.position.copy(origin);
    // three sorts opaque draws by the distance to each mesh's centre before its id, and merged meshes have centres of
    // their own: only the render order puts a later place after an earlier one from wherever the camera stands.
    mesh.renderOrder = slot;
    mesh.castShadow = source.castShadow;
    mesh.receiveShadow = source.receiveShadow;
    mesh.layers.mask = source.layers.mask;
    // Never moves: bullet holes are laid on it (range.ts).
    mesh.userData.fixed = true;
    scene.add(mesh);
    merged.push(mesh);
    for (const p of pieces) p.removeFromParent();
  }
  for (const root of roots) {
    let left = false;
    root.traverse((o) => {
      left ||= (o as THREE.Mesh).isMesh;
    });
    if (!left) root.removeFromParent();
  }
  return merged;
}

/** Whether a material's shadow is only its depth from `side`, so a caster of that side draws the same one. */
function sharedCaster(m: THREE.Material, side: THREE.Side): boolean {
  return (
    !m.transparent &&
    m.alphaTest === 0 &&
    !(m as THREE.MeshStandardMaterial).alphaMap &&
    m.side === side &&
    m.shadowSide === null
  );
}

/** Draws a place's pieces from one buffer: a mesh a material, each its range of the buffer, culled by its own bounds; the
 *  pieces of materials that cast (`casts`) and are sharedCaster on `side` cast by cell (castByCell), named `<name>:cast`.
 *  Returns the meshes, named `name`. */
export function drawShared(
  scene: THREE.Scene,
  name: string,
  pieces: [THREE.Material, THREE.BufferGeometry, Part[]][],
  sun: SunLight,
  side: THREE.Side,
  casts = (_m: THREE.Material) => true,
): THREE.Mesh[] {
  const all = mergeGeometries(pieces.map(([, g]) => g)),
    casting: Part[] = [],
    meshes: THREE.Mesh[] = [];
  let start = 0;
  for (const [material, g, parts] of pieces) {
    const count = g.getAttribute("position").count,
      byCell = casts(material) && sharedCaster(material, side);
    const view = all ? new THREE.BufferGeometry() : g;
    if (all) {
      for (const [key, attr] of Object.entries(all.attributes)) view.setAttribute(key, attr);
      view.setDrawRange(start, count);
      g.computeBoundingSphere();
      g.computeBoundingBox();
      view.boundingSphere = g.boundingSphere;
      view.boundingBox = g.boundingBox;
      if (byCell)
        for (let i = 0, at = start; i < parts.length; at += parts[i++].part.getAttribute("position").count)
          casting.push({ ...parts[i], from: at });
    }
    const mesh = new THREE.Mesh(view, material);
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.castShadow = casts(material) && (!all || !byCell);
    // Never moves or hides: bullet holes are laid on it (range.ts).
    mesh.userData.fixed = true;
    scene.add(mesh);
    meshes.push(mesh);
    start += count;
  }
  if (all && casting.length)
    castByCell(scene, `${name}:cast`, all.getAttribute("position") as THREE.BufferAttribute, casting, sun, side);
  return meshes;
}

/** A piece of a place, in the world: its box, and where it starts in the shared buffer once there. */
export type Part = { part: THREE.BufferGeometry; box: THREE.Box3; from: number };

// Opaque pieces cast by 16 m cell of ground, and a cell is drawn into a cascade only while its shadow can fall on the part
// of the view that cascade shades and it stands in that cascade's box. Cells lie in the shared index row by row, so the
// cells a cascade draws that are neighbours in it go as one draw (a run): one mesh a run, per cascade.
const CELL = 16;

function castByCell(
  scene: THREE.Scene,
  name: string,
  position: THREE.BufferAttribute,
  parts: Part[],
  sun: SunLight,
  side: THREE.Side,
  low = Infinity,
): void {
  const byKey = new Map<string, { x: number; z: number; parts: Part[] }>(),
    c = new THREE.Vector3();
  for (const p of parts) {
    p.box.getCenter(c);
    const x = Math.floor(c.x / CELL),
      z = Math.floor(c.z / CELL),
      key = `${x},${z}`;
    if (!byKey.has(key)) byKey.set(key, { x, z, parts: [] });
    byKey.get(key)!.parts.push(p);
  }
  const index = new THREE.BufferAttribute(
    new Uint32Array(parts.reduce((n, p) => n + p.part.getAttribute("position").count, 0)),
    1,
  );
  const cells: { from: number; to: number; box: THREE.Box3 }[] = [];
  let at = 0,
    floor = low;
  for (const group of [...byKey.values()].sort((a, b) => a.z - b.z || a.x - b.x)) {
    const from = at,
      box = new THREE.Box3();
    for (const p of group.parts) {
      for (let i = 0, n = p.part.getAttribute("position").count; i < n; i++) index.array[at++] = p.from + i;
      box.union(p.box);
    }
    cells.push({ from, to: at, box });
    floor = Math.min(floor, box.min.y);
  }
  // As many meshes a cascade as cells, the most runs there can be; one not in use draws nothing and is on no layer. Each
  // is bounded by the whole place: bounds computed from the shared buffer would cost a pass over all of it a mesh.
  const bounds = cells.reduce((b, c) => b.union(c.box), new THREE.Box3()),
    sphere = bounds.getBoundingSphere(new THREE.Sphere());
  const material = new THREE.MeshBasicMaterial({ side }),
    runs = Array.from({ length: sun.shadow.getViewportCount() }, () =>
      cells.map(() => {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", position);
        g.setIndex(index);
        g.setDrawRange(0, 0);
        g.boundingBox = bounds;
        g.boundingSphere = sphere;
        const mesh = new THREE.Mesh(g, material);
        mesh.name = name;
        mesh.castShadow = true;
        // Culled here, by cell: a run's own bounds would only add a test that cannot fail.
        mesh.frustumCulled = false;
        mesh.layers.mask = 0;
        scene.add(mesh);
        return mesh;
      }),
    );
  // The view depths each cascade shades, as its shader reads them (begin, end, fade start), refitted every frame.
  const slices = (sun.shadow as unknown as { _cascadeData: THREE.Vector4[] })._cascadeData;
  const reach = new THREE.Box3(),
    toLight = new THREE.Vector3(),
    p = new THREE.Vector3(),
    m = new THREE.Matrix4(),
    frustum = new THREE.Frustum();
  const boxes = runs.map(() => new THREE.Frustum()),
    drawn = cells.map(() => 0);
  const fit = sun.shadow.updateMatrices.bind(sun.shadow);
  sun.shadow.updateMatrices = (light, view) => {
    fit(light, view);
    if (!view) return;
    toLight.setFromMatrixPosition(light.matrixWorld).normalize();
    frustum.setFromProjectionMatrix(
      m.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse),
      view.coordinateSystem,
      view.reversedDepth,
    );
    boxes.forEach((b, i) => {
      const cam = sun.shadow.getCamera(i);
      b.setFromProjectionMatrix(
        m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse),
        cam.coordinateSystem,
        cam.reversedDepth,
      );
    });
    cells.forEach(({ box }, k) => {
      // Where the cell's shadow can land: its box swept along the light down to the place's lowest point (or `low`, when lower), with a metre
      // over for the filter's reach and the anti-aliasing's sub-pixel shift of the view.
      reach
        .copy(box)
        .translate(p.copy(toLight).multiplyScalar((floor - box.max.y) / toLight.y))
        .union(box)
        .expandByScalar(1);
      let near = Infinity,
        far = -Infinity;
      for (let i = 0; i < 8; i++) {
        p.set(
          i & 1 ? reach.max.x : reach.min.x,
          i & 2 ? reach.max.y : reach.min.y,
          i & 4 ? reach.max.z : reach.min.z,
        ).applyMatrix4(view.matrixWorldInverse);
        near = Math.min(near, -p.z);
        far = Math.max(far, -p.z);
      }
      drawn[k] = 0;
      if (frustum.intersectsBox(reach))
        slices.forEach((s, i) => {
          if (far >= s.x && near <= s.y && boxes[i].intersectsBox(box)) drawn[k] |= 1 << i;
        });
    });
    runs.forEach((meshes, i) => {
      let n = 0;
      cells.forEach(({ from, to }, k) => {
        if (!(drawn[k] & (1 << i))) return;
        const range = n ? meshes[n - 1].geometry.drawRange : null;
        if (range && range.start + range.count === from) range.count = to - range.start;
        else meshes[n++].geometry.setDrawRange(from, to - from);
      });
      meshes.forEach((mesh, j) => {
        mesh.layers.mask = j < n ? 1 << (CASCADE_ONLY + i) : 0;
        if (j >= n) mesh.geometry.setDrawRange(0, 0);
      });
    });
  };
}

/** Casts the merged scenery (mergeStatic, `static:` in `scene`) by cell as well: each one-sided or two-sided piece whose
 *  shadow is only its depth stops casting itself, and its triangles cast from one buffer a side, `static:cast`. */
export function castStatic(scene: THREE.Scene, sun: SunLight): void {
  // Both sides share the lowest point of either: the glass stands on walls whose feet are where its shadow can land.
  const sides: { side: THREE.Side; xyz: number[]; parts: Part[] }[] = [];
  for (const side of [THREE.FrontSide, THREE.DoubleSide]) {
    const xyz: number[] = [],
      parts: Part[] = [],
      a = new THREE.Vector3(),
      b = new THREE.Vector3(),
      c = new THREE.Vector3();
    for (const o of scene.children) {
      const m = o as THREE.Mesh,
        mat = m.material as THREE.MeshStandardNodeMaterial;
      if (
        !m.isMesh ||
        !m.name.startsWith("static:") ||
        !m.castShadow ||
        m.layers.mask !== 1 ||
        !sharedCaster(mat, side) ||
        mat.positionNode ||
        mat.castShadowNode ||
        mat.castShadowPositionNode ||
        mat.maskShadowNode
      )
        continue;
      m.updateWorldMatrix(true, false);
      const p = m.geometry.getAttribute("position"),
        index = m.geometry.getIndex(),
        n = index ? index.count : p.count,
        cells = new Map<string, number[]>();
      // Each triangle to the cell its middle stands in.
      for (let t = 0; t < n; t += 3) {
        const [i, j, k] = [t, t + 1, t + 2].map((v) => (index ? index.getX(v) : v));
        a.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
        b.fromBufferAttribute(p, j).applyMatrix4(m.matrixWorld);
        c.fromBufferAttribute(p, k).applyMatrix4(m.matrixWorld);
        const key = `${Math.floor((a.x + b.x + c.x) / 3 / CELL)},${Math.floor((a.z + b.z + c.z) / 3 / CELL)}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key)!.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      }
      for (const tris of cells.values()) {
        const part = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(tris, 3));
        part.computeBoundingBox();
        parts.push({ part, box: part.boundingBox!, from: xyz.length / 3 });
        for (const v of tris) xyz.push(v);
      }
      m.castShadow = false;
    }
    if (parts.length) sides.push({ side, xyz, parts });
  }
  const low = sides.reduce((y, s) => s.parts.reduce((m, p) => Math.min(m, p.box.min.y), y), Infinity);
  for (const { side, xyz, parts } of sides)
    castByCell(scene, "static:cast", new THREE.Float32BufferAttribute(xyz, 3), parts, sun, side, low);
}
