import { describe, it, expect } from "vitest";
import { Box3, Mesh, Texture, MeshStandardMaterial, SRGBColorSpace, type BufferGeometry } from "three/webgpu";
import type { GLTFParser } from "three/addons/loaders/GLTFLoader.js";
import { WeaponLoader, WeaponTextures } from "./armouryTextures.ts";
import { lighten } from "./armouryLighter.ts";

function fixture(byte: number, fallback = false) {
  const image = new Texture({ width: 256, height: 256 });
  const material = new MeshStandardMaterial({ map: image, roughnessMap: image });
  const associations = new Map<unknown, unknown>([
    [{}, undefined],
    [image, { textures: 0 }],
    [material, { materials: 0 }],
  ]);
  let reads = 0;
  const parser = {
    associations,
    json: {
      textures: [{ extensions: { EXT_texture_webp: { source: 0 } }, ...(fallback ? { source: 1 } : {}) }],
      images: [{ bufferView: 0, mimeType: "image/webp" }],
    },
    async getDependency() {
      reads++;
      return new Uint8Array([byte]).buffer;
    },
  } as unknown as GLTFParser;
  return { parser, material, image, reads: () => reads };
}

describe("packed weapon maps", () => {
  it("shares identical embedded WebP bytes across independent materials and reads each view once", async () => {
    const library = new WeaponTextures();
    const one = fixture(3),
      two = fixture(3),
      third = fixture(4);
    for (const f of [one, two, third]) await library.collect(f.parser);
    expect(one.reads()).toBe(1);
    expect(two.material).not.toBe(one.material);
    expect(two.material.map).toBe(one.material.map);
    expect(two.material.roughnessMap).toBe(one.material.map);
    expect(third.material.map).not.toBe(one.material.map);
  });
  it("leaves undecided fallbacks and differing colour spaces alone", async () => {
    const library = new WeaponTextures();
    const a = fixture(1),
      b = fixture(1, true),
      c = fixture(1);
    c.image.colorSpace = SRGBColorSpace;
    for (const f of [a, b, c]) await library.collect(f.parser);
    expect(b.reads()).toBe(0);
    expect(a.material.map).not.toBe(b.material.map);
    expect(a.material.map).not.toBe(c.material.map);
  });
  it("retires disposed textures and detects later UV changes", () => {
    const lib = new WeaponTextures();
    const a = fixture(1).image,
      b = fixture(1).image,
      c = fixture(1).image;
    expect(lib.share(a, "a")).toBe(a);
    a.dispose();
    expect(lib.share(b, "a")).toBe(b);
    b.offset.x = 0.12;
    expect(lib.share(c, "a")).toBe(c);
  });
});

it("balances bare steel once without recolouring the other panels or painted finishes", async () => {
  const library = new WeaponTextures();
  for (const [name, expected] of [
    ["MI_TFA_Pistol_01", [1.085, 1, 0.92]],
    ["MI_TFA_AR_04", [1, 1, 1]],
    ["MI_TFA_AR_01", [0.69, 0.71, 0.75]],
    ["MI_TFA_AR_02.001", [0.81, 0.82, 0.84]],
    ["MI_TFA_AR_03", [0.63, 0.66, 0.69]],
  ] as const) {
    const { parser, material, image } = fixture(1);
    material.name = name;
    const before = image.version;
    await library.collect(parser);
    await library.collect(parser);
    expect(material.color.toArray()).toEqual(expected);
    expect(image.version).toBe(before);
    expect(material.roughness).toBe(name === "MI_TFA_AR_03" ? 1.45 : 1);
    material.color.setRGB(0.7, 0.6, 0.2);
    await library.collect(parser);
    expect(material.color.toArray()).toEqual([0.7, 0.6, 0.2]);
  }
});

// Two triangles over four corners, with a second list of one when `listed`.
function file(listed: boolean) {
  const at = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    full = new Uint16Array([0, 1, 2, 0, 2, 3]),
    light = new Uint16Array([0, 1, 2, 0]);
  const bin = Buffer.concat([at, full, light].map((a) => Buffer.from(a.buffer)));
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "part" }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, ...(listed && { extras: { lighter: 2 } }) }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteLength: 48 },
      { buffer: 0, byteOffset: 48, byteLength: 12 },
      { buffer: 0, byteOffset: 60, byteLength: 8 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 6, type: "SCALAR" },
      { bufferView: 2, componentType: 5123, count: 3, type: "SCALAR" },
    ],
  };
  const text = Buffer.from(JSON.stringify(json)),
    head = Buffer.concat([text, Buffer.alloc(-text.length & 3, 32)]),
    out = Buffer.alloc(28);
  out.writeUInt32LE(0x46546c67);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(28 + head.length + bin.length, 8);
  out.writeUInt32LE(head.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  out.writeUInt32LE(bin.length, 20);
  out.writeUInt32LE(0x004e4942, 24);
  const whole = Buffer.concat([out.subarray(0, 20), head, out.subarray(20), bin]);
  return new WeaponLoader().parseAsync(
    whole.buffer.slice(whole.byteOffset, whole.byteOffset + whole.length) as ArrayBuffer,
    "",
  );
}
const part = (o: { getObjectByName(n: string): unknown }) =>
  (o.getObjectByName("part") as Mesh<BufferGeometry>).geometry;

it("draws the shorter list on a lightened copy and leaves the loaded part whole", async () => {
  const { scene } = await file(true),
    theirs = scene.clone(),
    again = scene.clone();
  const box = new Box3().setFromObject(theirs, true);
  expect(part(theirs).index!.count).toBe(6);
  lighten(theirs);
  lighten(again);
  lighten(theirs);
  expect([...part(theirs).index!.array]).toEqual([0, 1, 2]);
  expect(part(again)).toBe(part(theirs));
  expect(part(theirs).attributes.position).toBe(part(scene).attributes.position);
  expect(part(scene).index!.count).toBe(6);
  // The seat is measured from the box, so it must not move.
  expect(new Box3().setFromObject(theirs, true)).toEqual(box);
});

it("follows a part whose shape was changed after loading", async () => {
  const { scene } = await file(true),
    mesh = scene.getObjectByName("part") as Mesh<BufferGeometry>;
  const cut = (mesh.geometry = mesh.geometry.clone());
  cut.getAttribute("position").setX(1, 2);
  lighten(scene);
  expect(mesh.geometry.index!.count).toBe(3);
  expect(mesh.geometry.getAttribute("position").getX(1)).toBe(2);
});

it("leaves a file with no second list as it is", async () => {
  const { scene } = await file(false),
    before = part(scene);
  lighten(scene);
  expect(part(scene)).toBe(before);
});
