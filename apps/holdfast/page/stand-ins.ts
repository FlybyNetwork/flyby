// node stand-ins.ts <folder>: free stand-ins for the models, clips, pictures and sounds the page may not hand on, made
// here from plain boxes and written under the paths the page asks for.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { Matrix4, Quaternion, Vector3 } from "three";

const OUT = process.argv[2];
if (!OUT) throw new Error("usage: node stand-ins.ts <folder>");
let written = 0;
function write(path: string, bytes: Uint8Array): void {
  mkdirSync(dirname(join(OUT, path)), { recursive: true });
  writeFileSync(join(OUT, path), bytes);
  written += bytes.length;
  console.log(`${String(bytes.length).padStart(8)} ${path}`);
}

type V = [number, number, number];
type Q = Quaternion;
const vec = (v: V): Vector3 => new Vector3(...v);
const about = (axis: V, angle: number): Q => new Quaternion().setFromAxisAngle(vec(axis).normalize(), angle);
const unit = (): Q => new Quaternion();
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const ease = (t: number): number => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};
/** The turn whose x axis is `x` and whose y axis is as near `y` as that lets it be. */
function axes(x: Vector3, y: Vector3): Q {
  const a = x.clone().normalize(),
    c = a.clone().cross(y).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(a, c.clone().cross(a), c));
}
/** A value along [time, value] keys, eased between them. */
function along(keys: [number, V][], t: number): V {
  const n = keys.findIndex(([at]) => at >= t);
  if (n <= 0) return keys[n < 0 ? keys.length - 1 : 0][1];
  const [a, from] = keys[n - 1],
    [b, to] = keys[n],
    u = ease((t - a) / (b - a));
  return [mix(from[0], to[0], u), mix(from[1], to[1], u), mix(from[2], to[2], u)];
}

// ---- Pictures

type Colour = [number, number, number, number];
function png(w: number, h: number, at: (x: number, y: number) => Colour): Uint8Array {
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(at(x, y), y * (w * 4 + 1) + 1 + x * 4);
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]),
      out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    out.set(body, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const mark = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    mark,
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const PALETTE = {
  cloth: [96, 104, 82],
  trousers: [78, 80, 70],
  skin: [190, 150, 120],
  boot: [40, 36, 32],
  vest: [58, 64, 50],
  helmet: [70, 76, 60],
  visor: [24, 28, 34],
  glove: [46, 46, 48],
  sleeve: [88, 94, 78],
  metal: [44, 46, 50],
  grip: [34, 34, 36],
  guard: [84, 78, 64],
  steel: [120, 122, 126],
  brass: [196, 156, 70],
  plate: [120, 124, 128],
  red: [176, 48, 40],
} satisfies Record<string, V>;
type Paint = keyof typeof PALETTE;
const PAINTS = Object.keys(PALETTE) as Paint[],
  CELLS = 4,
  CELL = 8;
const palettePicture = png(CELLS * CELL, CELLS * CELL, (x, y) => {
  const [r, g, b] = PALETTE[PAINTS[Math.floor(y / CELL) * CELLS + Math.floor(x / CELL)]];
  return [r, g, b, 255];
});
const flatPicture = png(4, 4, () => [128, 128, 255, 255]);
// Occlusion, roughness and metalness in the red, green and blue the format gives them.
const roughPicture = png(4, 4, () => [255, 190, 20, 255]);

// ---- Shapes and .glb files

interface Box {
  bone?: string;
  material?: string;
  paint: Paint;
  at: Vector3;
  half: V;
  turn?: Q;
  uv?: (at: Vector3) => [number, number];
}
interface Node {
  name: string;
  parent?: string;
  at?: Vector3;
  turn?: Q;
  scale?: number;
  mesh?: Box[];
  meshName?: string;
  skinned?: boolean;
  extras?: object;
}
interface Track {
  node: string;
  path: "translation" | "rotation";
  values: number[];
}
interface Take {
  name: string;
  times: number[];
  tracks: Track[];
}

const box = (paint: Paint, min: V, max: V, more: Partial<Box> = {}): Box => ({
  paint,
  at: vec(min).add(vec(max)).multiplyScalar(0.5),
  half: [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2],
  ...more,
});

/** `bones` are the nodes a skin holds, in its order; every box of a skinned mesh hangs on one of them. */
function glb(path: string, nodes: Node[], bones: string[] = [], takes: Take[] = [], blend = false): void {
  const parts: Buffer[] = [],
    views: object[] = [],
    accessors: object[] = [];
  let size = 0;
  const view = (data: Uint8Array): number => {
    parts.push(Buffer.from(data), Buffer.alloc((4 - (data.length % 4)) % 4));
    views.push({ buffer: 0, byteOffset: size, byteLength: data.length });
    size += Math.ceil(data.length / 4) * 4;
    return views.length - 1;
  };
  const accessor = (
    array: Float32Array | Uint16Array | Uint8Array,
    type: "SCALAR" | "VEC2" | "VEC3" | "VEC4" | "MAT4",
    bounds = false,
  ): number => {
    const wide = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type],
      row: Record<string, unknown> = {
        bufferView: view(new Uint8Array(array.buffer)),
        type,
        count: array.length / wide,
        componentType: array instanceof Float32Array ? 5126 : array instanceof Uint16Array ? 5123 : 5121,
      };
    if (bounds)
      for (const [key, pick] of [["min", Math.min], ["max", Math.max]] as const)
        row[key] = Array.from({ length: wide }, (_, k) =>
          Array.from(array).reduce((m, x, i) => (i % wide === k ? pick(m, x) : m), array[k]),
        );
    accessors.push(row);
    return accessors.length - 1;
  };
  const index = new Map(nodes.map((n, i) => [n.name, i])),
    world = new Map<string, Matrix4>();
  const place = (n: Node): Matrix4 => {
    const held = world.get(n.name);
    if (held) return held;
    const own = new Matrix4().compose(n.at ?? new Vector3(), n.turn ?? unit(), new Vector3().setScalar(n.scale ?? 1));
    if (n.parent) own.premultiply(place(nodes[index.get(n.parent)!]));
    world.set(n.name, own);
    return own;
  };
  const materials: string[] = [];
  const primitive = (boxes: Box[], skinned: boolean): object => {
    const position: number[] = [],
      normal: number[] = [],
      uv: number[] = [],
      joints: number[] = [],
      weights: number[] = [],
      faces: number[] = [];
    for (const b of boxes) {
      const cell = PAINTS.indexOf(b.paint);
      for (let axis = 0; axis < 3; axis++)
        for (const side of [-1, 1]) {
          const first = position.length / 3;
          for (const [p, q] of [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ]) {
            const corner = [0, 0, 0],
              out = [0, 0, 0];
            corner[axis] = side;
            corner[(axis + 1) % 3] = p * side;
            corner[(axis + 2) % 3] = q;
            out[axis] = side;
            const at = new Vector3(corner[0] * b.half[0], corner[1] * b.half[1], corner[2] * b.half[2]),
              n = vec(out as V);
            if (b.turn) {
              at.applyQuaternion(b.turn);
              n.applyQuaternion(b.turn);
            }
            position.push(...at.add(b.at).toArray());
            normal.push(...n.toArray());
            uv.push(
              ...(b.uv?.(at) ?? [
                ((cell % CELLS) + 0.5 + p * 0.25) / CELLS,
                (Math.floor(cell / CELLS) + 0.5 + q * 0.25) / CELLS,
              ]),
            );
            if (skinned) {
              joints.push(bones.indexOf(b.bone!), 0, 0, 0);
              weights.push(1, 0, 0, 0);
            }
          }
          faces.push(first, first + 1, first + 2, first, first + 2, first + 3);
        }
    }
    if (joints.includes(-1)) throw new Error(`${path}: a box on a bone the skin does not hold`);
    const attributes: Record<string, number> = {
      POSITION: accessor(Float32Array.from(position), "VEC3", true),
      NORMAL: accessor(Float32Array.from(normal), "VEC3"),
      TEXCOORD_0: accessor(Float32Array.from(uv), "VEC2"),
    };
    if (skinned) {
      attributes.JOINTS_0 = accessor(Uint8Array.from(joints), "VEC4");
      attributes.WEIGHTS_0 = accessor(Float32Array.from(weights), "VEC4");
    }
    const name = boxes[0].material ?? "Plain";
    if (!materials.includes(name)) materials.push(name);
    return { attributes, indices: accessor(Uint16Array.from(faces), "SCALAR"), material: materials.indexOf(name) };
  };
  const meshes: object[] = [];
  const rows = nodes.map((n) => {
    const row: Record<string, unknown> = { name: n.name };
    if (n.at?.lengthSq()) row.translation = n.at.toArray();
    if (n.turn && Math.abs(n.turn.w) < 1) row.rotation = n.turn.toArray();
    if (n.scale) row.scale = [n.scale, n.scale, n.scale];
    if (n.extras) row.extras = n.extras;
    const under = nodes.flatMap((c, i) => (c.parent === n.name ? [i] : []));
    if (under.length) row.children = under;
    if (n.mesh) {
      const kinds = [...new Set(n.mesh.map((b) => b.material))];
      row.mesh =
        meshes.push({
          name: n.meshName ?? n.name,
          primitives: kinds.map((k) =>
            primitive(n.mesh!.filter((b) => b.material === k), !!n.skinned),
          ),
        }) - 1;
      if (n.skinned) row.skin = 0;
    }
    return row;
  });
  const images = [flatPicture, palettePicture, roughPicture].map((p, i) => ({
    name: ["flat", "palette", "rough"][i],
    mimeType: "image/png",
    bufferView: view(p),
  }));
  const json: Record<string, unknown> = {
    asset: { version: "2.0", generator: "stand-ins" },
    scene: 0,
    scenes: [{ name: "Scene", nodes: nodes.flatMap((n, i) => (n.parent ? [] : [i])) }],
    nodes: rows,
    meshes,
    materials: materials.map((name) => ({
      name,
      doubleSided: true,
      ...(blend ? { alphaMode: "BLEND" } : {}),
      normalTexture: { index: 0 },
      occlusionTexture: { index: 2 },
      pbrMetallicRoughness: { baseColorTexture: { index: 1 }, metallicRoughnessTexture: { index: 2 } },
    })),
    textures: images.map((_, i) => ({ source: i, sampler: 0 })),
    samplers: [{ magFilter: 9729, minFilter: 9729 }],
    images,
  };
  if (bones.length) {
    const inverse = bones.flatMap((b) => place(nodes[index.get(b)!]).clone().invert().toArray());
    json.skins = [
      { joints: bones.map((b) => index.get(b)!), inverseBindMatrices: accessor(Float32Array.from(inverse), "MAT4") },
    ];
  }
  if (takes.length)
    json.animations = takes.map((t) => {
      const input = accessor(Float32Array.from(t.times), "SCALAR", true);
      return {
        name: t.name,
        channels: t.tracks.map((k, i) => ({ sampler: i, target: { node: index.get(k.node)!, path: k.path } })),
        samplers: t.tracks.map((k) => ({
          input,
          output: accessor(Float32Array.from(k.values), k.path === "rotation" ? "VEC4" : "VEC3"),
        })),
      };
    });
  Object.assign(json, { accessors, bufferViews: views, buffers: [{ byteLength: size }] });
  let text = JSON.stringify(json);
  text += " ".repeat((4 - (Buffer.byteLength(text) % 4)) % 4);
  const head = Buffer.alloc(20),
    tail = Buffer.alloc(8),
    body = Buffer.from(text);
  [0x46546c67, 2, 28 + body.length + size, body.length, 0x4e4f534a].forEach((x, i) => head.writeUInt32LE(x, i * 4));
  tail.writeUInt32LE(size, 0);
  tail.writeUInt32LE(0x004e4942, 4);
  write(path, Buffer.concat([head, body, tail, ...parts]));
}

// ---- The skeleton: centimetres, y up, facing +z, the left side at +x. A bone's x runs along it, y to its back.

interface Bone {
  name: string;
  parent: string;
  at: Vector3;
  turn: Q;
}
const BONES: Bone[] = [],
  byName = new Map<string, Bone>();
const UP: V = [0, 1, 0],
  BACK: V = [0, 0, -1];
function bone(name: string, parent: string, at: V, x: V = UP, y: V = BACK): void {
  const b = { name, parent, at: vec(at), turn: axes(vec(x), vec(y)) };
  BONES.push(b);
  byName.set(name, b);
}
/** A left bone and its right one: the mirrored place, with every axis turned round as well. */
function pair(name: string, parent: string, at: V, x: V, y: V = BACK): void {
  const under = (side: string): string => (byName.has(`${parent}_${side}`) ? `${parent}_${side}` : parent);
  bone(`${name}_l`, under("l"), at, x, y);
  bone(`${name}_r`, under("r"), [-at[0], at[1], at[2]], [x[0], -x[1], -x[2]], [y[0], -y[1], -y[2]]);
}
for (const [name, parent] of [
  ["center_of_mass", "root"],
  ["ik_foot_root", "root"],
  ["ik_hand_root", "root"],
  ["ik_hand_gun", "ik_hand_root"],
  ["interaction", "root"],
]) {
  bone(name, parent, [0, 0, 0]);
  byName.get(name)!.turn = unit();
}
pair("ik_foot", "ik_foot_root", [10, 9, 0], UP);
pair("ik_hand", "ik_hand_gun", [40, 105, 0], UP);
(
  [
    ["pelvis", "root", 95],
    ["spine_01", "pelvis", 100],
    ["spine_02", "spine_01", 107],
    ["spine_03", "spine_02", 114],
    ["spine_04", "spine_03", 124],
    ["spine_05", "spine_04", 140],
    ["neck_01", "spine_05", 152],
    ["neck_02", "neck_01", 157],
    ["head", "neck_02", 162],
  ] as const
).forEach(([name, parent, y]) => bone(name, parent, [0, y, 0]));
const SHOULDER: V = [18, 147, 0],
  ARM: V = [0.6, -0.8, 0],
  UPPER = 28,
  FORE = 26,
  THIGH = 42,
  SHIN = 42;
const down = (d: number): V => [SHOULDER[0] + ARM[0] * d, SHOULDER[1] + ARM[1] * d, SHOULDER[2] + ARM[2] * d];
pair("clavicle", "spine_05", [2, 147, 0], [1, 0, 0]);
pair("upperarm", "clavicle", SHOULDER, ARM);
pair("upperarm_twist_01", "upperarm", down(10), ARM);
pair("upperarm_twist_02", "upperarm", down(20), ARM);
pair("lowerarm", "upperarm", down(UPPER), ARM);
pair("lowerarm_twist_01", "lowerarm", down(UPPER + 18), ARM);
pair("lowerarm_twist_02", "lowerarm", down(UPPER + 9), ARM);
/** The palm looks at the thigh, the thumb ahead. */
const PALM = vec([-0.8, -0.6, 0]),
  WRIST = vec(down(UPPER + FORE)),
  HAND = axes(vec(ARM), PALM);
const inHand = (x: number, y: number, z: number): V =>
  new Vector3(x, y, z).applyQuaternion(HAND).add(WRIST).toArray() as V;
pair("hand", "lowerarm", down(UPPER + FORE), ARM, PALM.toArray() as V);
/** Fingers half closed at rest, so a clip need not say so: each joint turned this much further towards the palm. */
const CURL = [0, 0.7, 0.9, 0.6],
  FINGERS = ["index", "middle", "ring", "pinky"],
  JOINTS = ["metacarpal", "01", "02", "03"],
  LENGTHS = [3, 6, 4, 2.5];
FINGERS.forEach((finger, f) => {
  let x = 0,
    y = 0,
    turn = 0,
    parent = "hand";
  JOINTS.forEach((joint, j) => {
    x += LENGTHS[j] * Math.cos(turn);
    y += LENGTHS[j] * Math.sin(turn);
    turn += CURL[j];
    const dir = new Vector3(Math.cos(turn), Math.sin(turn), 0).applyQuaternion(HAND),
      palm = new Vector3(-Math.sin(turn), Math.cos(turn), 0).applyQuaternion(HAND);
    pair(`${finger}_${joint}`, parent, inHand(x, y, f * 2 - 3), dir.toArray() as V, palm.toArray() as V);
    parent = `${finger}_${joint}`;
  });
});
const THUMB = new Vector3(0.75, 0.5, -0.4).normalize(),
  thumbUp = new Vector3(0, 0.4, 1).applyQuaternion(HAND).toArray() as V;
["01", "02", "03"].forEach((joint, j) => {
  const at = THUMB.clone().multiplyScalar(j * 3.5);
  pair(
    `thumb_${joint}`,
    j ? `thumb_0${j}` : "hand",
    inHand(2 + at.x, 1 + at.y, at.z - 3),
    THUMB.clone().applyQuaternion(HAND).toArray() as V,
    thumbUp,
  );
});
const HIP: V = [10, 93, 0];
pair("thigh", "pelvis", HIP, UP);
pair("thigh_twist_01", "thigh", [10, HIP[1] - 14, 0], UP);
pair("thigh_twist_02", "thigh", [10, HIP[1] - 28, 0], UP);
pair("calf", "thigh", [10, HIP[1] - THIGH, 0], UP);
pair("calf_twist_01", "calf", [10, HIP[1] - THIGH - 28, 0], UP);
pair("calf_twist_02", "calf", [10, HIP[1] - THIGH - 14, 0], UP);
pair("foot", "calf", [10, HIP[1] - THIGH - SHIN, 0], UP);
pair("ball", "foot", [10, 2, 14], [0, 0, 1], UP);

const inverse = (q: Q): Q => q.clone().invert();
const localTurn = new Map<string, Q>(),
  localAt = new Map<string, Vector3>();
for (const b of BONES) {
  const up = byName.get(b.parent),
    back = up ? inverse(up.turn) : unit();
  localTurn.set(b.name, back.clone().multiply(b.turn).normalize());
  localAt.set(b.name, b.at .clone() .sub(up?.at ?? new Vector3()) .applyQuaternion(back));
}
const skeleton = (): Node[] => [
  { name: "root", scale: 0.01 },
  ...BONES.map((b) => ({ name: b.name, parent: b.parent, at: localAt.get(b.name)!, turn: localTurn.get(b.name)! })),
];
const BODY_BONES = BONES.map((b) => b.name);

// ---- The body, in metres

const limb = (name: string, length: number, y: number, z: number, paint: Paint): Box => {
  const b = byName.get(name)!,
    way = /^(thigh|calf)_l|^(upperarm|lowerarm|hand|index|middle|ring|pinky|thumb).*_r$/.test(name) ? -1 : 1;
  const at = new Vector3((way * length) / 2, 0, 0).applyQuaternion(b.turn).add(b.at).multiplyScalar(0.01);
  return { bone: name, paint, at, turn: b.turn, half: [length / 200, y / 200, z / 200] };
};
const both = (f: (side: "l" | "r") => Box[]): Box[] => [...f("l"), ...f("r")];
const cm = (paint: Paint, name: string, min: V, max: V): Box =>
  box(paint, min.map((x) => x / 100) as V, max.map((x) => x / 100) as V, { bone: name });
const hands = both((s) => [
  limb(`hand_${s}`, 3, 4, 8, "glove"),
  ...FINGERS.flatMap((f) => JOINTS.map((j, i) => limb(`${f}_${j}_${s}`, [6, 4, 2.5, 2][i], i ? 1.8 : 3, 1.9, "glove"))),
  ...["01", "02", "03"].map((j) => limb(`thumb_${j}_${s}`, 3.5, 2, 2, "glove")),
]);
const sleeves = both((s) => [
  limb(`upperarm_${s}`, UPPER, 10, 10, "sleeve"),
  limb(`lowerarm_${s}`, FORE - 9, 8, 8, "sleeve"),
  limb(`lowerarm_twist_01_${s}`, 8, 7, 7, "sleeve"),
]);
const legs = both((s) => [
  limb(`thigh_${s}`, THIGH, 15, 14, "trousers"),
  limb(`calf_${s}`, SHIN - 4, 11, 11, "trousers"),
  cm("boot", `foot_${s}`, s === "l" ? [5, 0, -5] : [-15, 0, -5], s === "l" ? [15, 10, 12] : [-5, 10, 12]),
  cm("boot", `ball_${s}`, s === "l" ? [5, 0, 12] : [-15, 0, 12], s === "l" ? [15, 6, 20] : [-5, 6, 20]),
]);
// The page finds the vest by its shape (src/anim/plateVest.ts, findWebbing): a front sheet over 24 cm, its picture
// in one part of the atlas, four straps over it, and a radio of 500 corners or more.
const four = [0, 1, 2, 3],
  RADIO = Array.from({ length: 21 }, (_, i) => [5 + (i % 3) * 2, 134 + Math.floor(i / 3) * 1.5]);
const carrier: Box[] = [
  ...four.flatMap((i) =>
    four.map(
      (j): Box => ({
        ...cm("vest", "spine_04", [i * 6.5 - 13, 124 + j * 6.5, 12], [i * 6.5 - 6.5, 130.5 + j * 6.5, 14]),
        uv: (at) => [0.04 + at.x * 0.2, 0.435 + (at.y - 1.39) * 0.3],
      }),
    ),
  ),
  ...four.map((i) => cm("cloth", "spine_04", [-11, 132 + i * 4, 14.2], [11, 135 + i * 4, 15.2])),
  ...RADIO.map(([x, y]) => cm("metal", "spine_04", [x, y, 15.5], [x + 1.8, y + 1.3, 18.5])),
];
const torso = [
  cm("trousers", "pelvis", [-16, 88, -10], [16, 101, 10]),
  cm("cloth", "spine_01", [-15, 100, -9], [15, 108, 9]),
  cm("cloth", "spine_02", [-15, 107, -9], [15, 115, 9]),
  cm("vest", "spine_03", [-16, 114, -11], [16, 125, 11]),
  cm("vest", "spine_04", [-17, 124, -12], [17, 141, 12]),
  cm("vest", "spine_05", [-14, 140, -10], [14, 151, 10]),
  cm("boot", "spine_04", [-13, 112, -20], [13, 142, -12]),
  ...carrier,
  cm("sleeve", "clavicle_l", [10, 142, -6], [20, 152, 6]),
  cm("sleeve", "clavicle_r", [-20, 142, -6], [-10, 152, 6]),
  cm("skin", "neck_01", [-5, 150, -5], [5, 158, 5]),
  cm("skin", "neck_02", [-5, 157, -5], [5, 163, 5]),
  cm("skin", "head", [-8, 162, -8], [8, 172, 10]),
  cm("visor", "head", [-9, 170, 4], [9, 175, 11]),
  cm("helmet", "head", [-10, 173, -11], [10, 184, 10]),
];
const dressed = (boxes: Box[], material: string): Box[] => boxes.map((b) => ({ ...b, material }));
const body = (name: string, boxes: Box[], material = "ArberrySlim"): Node => ({
  name,
  parent: "root",
  mesh: dressed(boxes, material),
  skinned: true,
});
glb(
  "models/arberry-slim.glb",
  [...skeleton(), body("ArberrySlim", [...torso, ...sleeves, ...hands, ...legs])],
  BODY_BONES,
);
glb("models/arberry-legs.glb", [...skeleton(), body("ArberryLegs", legs)], BODY_BONES);
glb(
  "models/arberry-arms.glb",
  [...skeleton(), body("SK_Gloves", hands, "MI_Gloves_Black"), body("SK_Pullover", sleeves, "MI_Pulover_Black")],
  BODY_BONES,
);

// ---- The rifle: metres, the barrel along -z, y up, the origin over the grip where the pistol has its own

interface Part {
  bone: string;
  node: string;
  box: Box;
}
const part = (bone: string, node: string, material: string, paint: Paint, min: V, max: V): Part => ({
  bone,
  node,
  box: box(paint, min, max, { material }),
});
const [M1, M2, M3, M4] = ["01", "02", "03", "04"].map((n) => `MI_TFA_AR_${n}`);
const SIGHT = 0.085,
  REAR_Z = -0.1,
  FRONT_Z = -0.45,
  MUZZLE: V = [0, 0.035, -0.64],
  WELL: V = [0, -0.05, -0.155],
  FORE_END: V = [0, 0.005, -0.34];
/** The page takes this much off the barrel's end to seat another muzzle, by whole faces (src/dev/armouryLayers.ts). */
const BRAKE = 0.05;
const RING = Array.from({ length: 12 }, (_, i): Part => {
  const a = (i * Math.PI) / 6,
    r = 0.008;
  return {
    bone: "Sight_Rear",
    node: "sight_rear",
    box: {
      material: M1,
      paint: "metal",
      half: [0.0024, 0.001, 0.003],
      at: new Vector3(r * Math.sin(a), SIGHT + r * Math.cos(a), REAR_Z),
      turn: about([0, 0, 1], -a),
    },
  };
});
const RIFLE: Part[] = [
  part("Grip", "body", M1, "metal", [-0.02, 0, -0.24], [0.02, 0.06, 0.06]),
  part("Grip", "body", M1, "metal", [-0.012, 0.01, 0.06], [0.012, 0.045, 0.16]),
  part("Grip", "body", M2, "grip", [-0.016, -0.06, 0.13], [0.016, 0.05, 0.18]),
  part("Grip", "body", M2, "grip", [-0.014, -0.11, -0.045], [0.014, 0, -0.005]),
  part("Grip", "body", M2, "grip", [-0.006, -0.04, -0.11], [0.006, -0.036, -0.045]),
  part("Grip", "body", M2, "grip", [-0.017, -0.03, -0.19], [0.017, 0, -0.12]),
  part("Trigger", "body", M1, "steel", [-0.003, -0.03, -0.076], [0.003, 0, -0.07]),
  part("Bolt", "body", M1, "steel", [0.02, 0.03, -0.15], [0.023, 0.045, -0.09]),
  part("Charging_Handle", "body", M1, "steel", [-0.015, 0.05, 0.055], [0.015, 0.058, 0.07]),
  part("Handguard", "handguard", M3, "guard", [-0.022, 0.005, -0.5], [0.022, 0.06, -0.24]),
  part("Handguard", "handguard", M4, "steel", [-0.008, 0.027, MUZZLE[2] + BRAKE], [0.008, 0.043, -0.5]),
  part("Handguard", "handguard", M4, "metal", [-0.011, 0.024, MUZZLE[2]], [0.011, 0.046, MUZZLE[2] + BRAKE - 0.001]),
  part("Handguard", "sight_front", M1, "metal", [-0.0018, 0.06, FRONT_Z - 0.002], [0.0018, SIGHT, FRONT_Z + 0.002]),
  part("Handguard", "sight_front", M1, "metal", [-0.012, 0.058, FRONT_Z - 0.01], [0.012, 0.064, FRONT_Z + 0.01]),
  part("Sight_Rear", "sight_rear", M1, "metal", [-0.012, 0.058, REAR_Z - 0.01], [0.012, 0.074, REAR_Z + 0.01]),
  ...RING,
];
const MAGAZINE = box("metal", [-0.012, -0.11, -0.03], [0.012, 0.05, 0.03], { material: M2 });

// Others see it in parts on nodes of their own; the parts move with their node.
const third = (name: string, at: V = [0, 0, 0], more: Partial<Node> = {}): Node => ({
  name,
  parent: "infima_rifle",
  at: vec(at),
  ...more,
});
const partsOf = (node: string): Box[] => RIFLE.filter((p) => p.node === node).map((p) => p.box);

// The gun's frame as the bones of the player's own copy have it: centimetres, x left, y back, z up.
const CARRY = new Quaternion().setFromRotationMatrix(
  new Matrix4().makeBasis(vec([-1, 0, 0]), vec([0, 0, 1]), vec([0, 1, 0])),
);
const carried = (p: V | Vector3): Vector3 =>
  new Vector3(...(p instanceof Vector3 ? p.toArray() : p)).multiplyScalar(100).applyQuaternion(inverse(CARRY));

// How the page's own pistol sits in the right hand (src/dev/mounts.ts, GUN_IN_HAND): the rifle is held the same way.
const PISTOL_AT = vec([-3.2697, 0.4755, 7.3359]),
  PISTOL_TURN = new Quaternion(-0.31959, -0.4832, -0.61769, -0.53182).normalize();
interface Hold {
  at: Vector3;
  turn: Q;
}
/** Each hand's place on the gun, in its frame. */
const RIGHT: Hold = (() => {
  const turn = inverse(PISTOL_TURN);
  return { turn, at: PISTOL_AT.clone().multiplyScalar(-0.01).applyQuaternion(turn) };
})();
const LEFT_TURN = axes(vec([0.5, 0.15, -0.85]), vec([0, 1, 0]));
const leftUnder = (p: V): Hold => ({
  turn: LEFT_TURN,
  at: vec(p).sub(new Vector3(0.08, 0.02, 0).applyQuaternion(LEFT_TURN)),
});
const LEFT = leftUnder(FORE_END),
  AT_MAGAZINE = leftUnder([WELL[0], WELL[1] - 0.11, WELL[2]]);

glb("models/guns/infima_rifle.glb", [
  { name: "infima_rifle" },
  third("body", [0, 0, 0], { mesh: partsOf("body") }),
  third("handguard", [0, 0, 0], { mesh: partsOf("handguard") }),
  third("sight_front", [0, 0, 0], { mesh: partsOf("sight_front") }),
  third("sight_rear", [0, 0, 0], { mesh: partsOf("sight_rear") }),
  third("magazine", WELL, { mesh: [MAGAZINE] }),
  third("aim", [0, 0.066, REAR_Z]),
  third("muzzle", MUZZLE),
  third("fore", FORE_END, { turn: LEFT.turn, extras: { hand: true } }),
]);

const GUN_BONES: Record<string, V> = {
  Bolt: [0, 0.037, -0.12],
  Bolt_Catch: [-0.018, 0.02, -0.1],
  Bullet_Chambered: [0, 0.037, -0.16],
  Casing_Jammed: [0, 0.045, -0.12],
  Charging_Handle: [0, 0.055, 0.06],
  Dust_Cover: [0.02, 0.03, -0.12],
  Eject_Casing: [0.022, 0.037, -0.12],
  Fire_Selector: [0, 0, -0.03],
  Handguard: [0, 0.035, -0.24],
  Magazine: WELL,
  Magazine_Release: [0.02, 0, -0.1],
  Magazine_Reserve: [WELL[0], WELL[1] - 0.3, WELL[2]],
  Scope: [0, 0.06, -0.1],
  Sight_Rear: [0, 0.06, REAR_Z],
  Trigger: [0, 0, -0.07],
};
// The mesh of a file with bones is told the way glTF faces: x left, y up, z ahead.
const TURNED = about([0, 1, 0], Math.PI);
const facing = (b: Box): Box => ({
  ...b,
  at: b.at.clone().applyQuaternion(TURNED),
  turn: TURNED.clone().multiply(b.turn ?? unit()),
});
const socket = (p: V): Vector3 => vec(p).applyQuaternion(TURNED).multiplyScalar(100);
const LAID = about([1, 0, 0], -Math.PI / 2);

// Where the old and the fresh magazine are, by the share of a reload that is done; the page swaps the two at its end.
const LOW: V = [WELL[0] - 0.12, WELL[1] - 0.45, WELL[2] + 0.1],
  CLEAR: V = [WELL[0], WELL[1] - 0.14, WELL[2]];
interface Reload {
  old: [number, V][];
  fresh: [number, V][];
}
const RELOADS: Record<string, Reload> = {
  Reload: {
    old: [[0.22, WELL], [0.3, CLEAR], [0.42, LOW], [0.644, LOW], [0.646, WELL]],
    fresh: [[0.1, LOW], [0.3, LOW], [0.55, CLEAR], [0.63, WELL]],
  },
  Reload_Empty: {
    old: [[0.08, WELL], [0.14, CLEAR], [0.24, LOW], [0.368, LOW], [0.37, WELL]],
    fresh: [[0.14, LOW], [0.28, CLEAR], [0.36, WELL]],
  },
  Reload_Quick: {
    old: [[0.08, WELL], [0.12, CLEAR], [0.2, LOW], [0.268, LOW], [0.27, WELL]],
    fresh: [[0.12, LOW], [0.2, CLEAR], [0.26, WELL]],
  },
};
const FRAMES: Record<string, number> = { Reload: 111, Reload_Empty: 111, Reload_Quick: 80 };
const still = [0, 0, 0, 1];
const gunTake = (name: string, frames: number, more: (t: number) => { old?: V; fresh?: V; bolt?: number }): Take => {
  // The page takes a gun's clip to start one source frame in.
  const times = Array.from({ length: frames }, (_, i) => (i + 1) / 30),
    at = times.map((_, i) => more(frames > 1 ? i / (frames - 1) : 0));
  const slid = (back: number): number[] =>
    carried([GUN_BONES.Bolt[0], GUN_BONES.Bolt[1], GUN_BONES.Bolt[2] + back]).toArray();
  return {
    name,
    times,
    tracks: [
      { node: "Magazine", path: "translation", values: at.flatMap((a) => carried(a.old ?? WELL).toArray()) },
      { node: "Magazine", path: "rotation", values: at.flatMap(() => still) },
      {
        node: "Magazine_Reserve",
        path: "translation",
        values: at.flatMap((a) => carried(a.fresh ?? GUN_BONES.Magazine_Reserve).toArray()),
      },
      { node: "Magazine_Reserve", path: "rotation", values: at.flatMap(() => still) },
      { node: "Bolt", path: "translation", values: at.flatMap((a) => slid(a.bolt ?? 0)) },
    ],
  };
};
const gunBoxes = [M1, M2, M3, M4].flatMap((m) =>
  RIFLE.filter((p) => p.box.material === m).map((p) => facing({ ...p.box, bone: p.bone })),
);
glb(
  "models/fp_infima_rifle.glb",
  [
    { name: "Root", scale: 0.01 },
    { name: "SK_TFA_AR_Default_Combined", parent: "Root", mesh: gunBoxes, skinned: true },
    ...(
      [
        ["Grip", FORE_END],
        ["Laser", [0.022, 0.03, -0.45]],
        ["Muzzle", MUZZLE],
        ["Sight_Front", [0, 0.06, FRONT_Z]],
      ] as [string, V][]
    ).map(([n, at]) => ({
      name: `SOCKET_${n}_Default`,
      parent: "Root",
      at: socket(at),
      extras: { bone: "Handguard" },
    })),
    { name: "Grip", parent: "Root", turn: LAID },
    ...Object.entries(GUN_BONES).map(([name, at]) => ({ name, parent: "Grip", at: carried(at) })),
  ],
  ["Grip", ...Object.keys(GUN_BONES)],
  [
    gunTake("A_TFA_FP_WEP_AR_Equip", 2, () => ({})),
    gunTake("A_TFA_FP_WEP_AR_Fire", 7, (t) => ({ bolt: t < 0.5 ? t * 0.1 : (1 - t) * 0.1 })),
    ...Object.entries(RELOADS).map(([n, r]) =>
      gunTake(`A_TFA_FP_WEP_AR_${n}`, FRAMES[n], (t) => ({ old: along(r.old, t), fresh: along(r.fresh, t) })),
    ),
    gunTake("A_TFA_WEP_AR_Bolt_Back_Pose", 2, () => ({ bolt: 0.05 })),
    gunTake("A_TFA_WEP_AR_Reference", 2, () => ({})),
  ],
);

// The loose magazine, whose bones hold thirty rounds in two rows: a shot moves each one up a place.
const ROUNDS = 30,
  roundAt = (place: number): number[] => [place % 2 ? 0.4 : -0.4, 0, 4 - place * 0.4];
const roundNames = Array.from({ length: ROUNDS }, (_, i) => `Bullet_${String(ROUNDS - i).padStart(3, "0")}`),
  springs = Array.from({ length: 8 }, (_, i) => `Spring_0${i + 1}`);
glb(
  "models/fp_infima_rifle_mag.glb",
  [
    { name: "SKEL_TFA_AR_Magazine", scale: 0.01 },
    {
      name: "SK_TFA_AR_Magazine",
      parent: "SKEL_TFA_AR_Magazine",
      skinned: true,
      mesh: [
        facing({ ...MAGAZINE, bone: "Root" }),
        facing(box("steel", [-0.008, -0.1, -0.02], [0.008, -0.095, 0.02], { bone: "Follower", material: M2 })),
      ],
    },
    { name: "Root", parent: "SKEL_TFA_AR_Magazine", turn: LAID },
    { name: "Bullets", parent: "Root" },
    ...roundNames.map((name, i) => ({ name, parent: "Bullets", at: new Vector3(...roundAt(i)) })),
    { name: "Follower", parent: "Root", at: vec([0, 0, -8]) },
    { name: "Springs", parent: "Root", at: vec([0, 0, -9]) },
    ...springs.map((name) => ({ name, parent: "Springs" })),
  ],
  ["Root", "Bullets", ...roundNames, "Follower", "Springs", ...springs],
  [
    {
      name: "A_TFA_AR_Magazine_FireDepletion",
      times: Array.from({ length: ROUNDS + 1 }, (_, i) => i / 30),
      tracks: roundNames.map((node, i) => ({
        node,
        path: "translation",
        values: Array.from({ length: ROUNDS + 1 }, (_, shot) => roundAt(i - shot)).flat(),
      })),
    },
  ],
);

const lone = (path: string, name: string, boxes: Box[]): void => glb(path, [{ name, mesh: boxes }]);
lone("models/warden-round.glb", "loadedRound", [
  box("brass", [-0.4, -3, -0.4], [0.4, 1, 0.4]),
  box("steel", [-0.25, 1, -0.25], [0.25, 2, 0.25]),
]);
const frameOf = (m: string): Box[] => [
  box("metal", [-0.014, -0.014, 0], [-0.011, 0.014, 0.04], { material: m }),
  box("metal", [0.011, -0.014, 0], [0.014, 0.014, 0.04], { material: m }),
  box("metal", [-0.014, 0.011, 0], [0.014, 0.014, 0.04], { material: m }),
  box("metal", [-0.014, -0.014, 0], [0.014, -0.011, 0.04], { material: m }),
];
lone("models/attachments/cts1550.glb", "cts1550", [
  box("metal", [-0.012, -0.018, 0], [0.012, -0.014, 0.04], { material: "Mount" }),
  ...frameOf("CTS_1500"),
]);
lone("models/attachments/SM_Rail_Riser_Cantilever.glb", "SM_Rail_Riser_Cantilever", [
  box("metal", [-0.035, 0, -0.015], [0.035, 0.02, 0.015], { material: "SM_Rail_Riser_Cantilever" }),
]);
lone("models/attachments/SM_Grip_Vertical.glb", "SM_Grip_Vertical", [
  box("grip", [-0.015, -0.1, -0.015], [0.015, 0, 0.015], { material: "SM_Grip_Vertical" }),
]);
lone("models/items/armor-plate.glb", "armor_plate", [
  box("plate", [-0.14, -0.18, -0.02], [0.14, 0.18, 0.02], { material: "Armour plate" }),
]);
lone("models/items/stim-ground.glb", "stim_ground", [
  box("steel", [-0.08, 0, -0.012], [0.05, 0.024, 0.012], { material: "Stim ground" }),
  box("red", [0.05, 0, -0.012], [0.08, 0.024, 0.012], { material: "Stim ground" }),
]);

// ---- Clips

interface Clip {
  name: string;
  frames: number;
  fps: number;
  q: Record<string, number[]>;
  p: Record<string, number[]>;
}
/** The page's clip file (src/anim/pack.ts, HFA2): a still track is told once, any other as the change of its change. */
function hfa(path: string, clips: Clip[]): void {
  const flags: number[] = [],
    data: Buffer[] = [];
  for (const c of clips)
    for (const [tracks, wide] of [[c.p, 3], [c.q, 4]] as const)
      for (const [node, values] of Object.entries(tracks)) {
        if (values.length !== wide && values.length !== wide * c.frames)
          throw new Error(`${path}: ${c.name} ${node} has ${values.length} numbers`);
        const bytes = wide === 3 ? 4 : 2,
          bits = bytes * 8,
          mask = 2 ** bits - 1;
        const keys =
          wide === 3
            ? new Uint32Array(Float32Array.from(values, (x) => Math.round(x * 1024) / 1024 + 0).buffer)
            : new Uint32Array(values.length);
        if (wide === 4)
          for (let i = 0; i < values.length; i += 4) {
            // The sign nearest the key before, so a turn told as its opposite makes no jump.
            let near = 0;
            for (let k = 0; k < 4 && i; k++) near += values[i + k] * ((keys[i - 4 + k] << 16) >> 16);
            for (let k = 0; k < 4; k++) keys[i + k] = Math.round(values[i + k] * (near < 0 ? -8191 : 8191)) & mask;
          }
        const moving = keys.some((x, i) => x !== keys[i % wide]),
          count = moving ? keys.length : wide,
          out = Buffer.alloc(count * bytes);
        for (let i = 0; i < count; i++) {
          let x = keys[i];
          if (i >= wide) {
            const speed = i < 2 * wide ? 0 : keys[i - wide] - keys[i - 2 * wide],
              raw = (keys[i] - keys[i - wide] - speed) & (bits === 32 ? -1 : mask),
              change = bits === 32 ? raw : (raw << 16) >> 16;
            x = ((change << 1) ^ (change >> (bits - 1))) & (bits === 32 ? -1 : mask);
          }
          if (bits === 32) out.writeUInt32LE(x >>> 0, i * 4);
          else out.writeUInt16LE(x, i * 2);
        }
        flags.push(moving ? 1 : 0);
        data.push(out);
      }
  let text = JSON.stringify(
    clips.map((c) => ({
      name: c.name,
      fps: c.fps,
      frames: c.frames,
      quatNodes: Object.keys(c.q),
      posNodes: Object.keys(c.p),
    })),
  );
  text += " ".repeat((4 - (Buffer.byteLength(text) % 4)) % 4);
  const head = Buffer.alloc(8);
  head.write("HFA2");
  head.writeUInt32LE(Buffer.byteLength(text), 4);
  write(
    path,
    Buffer.concat([head, Buffer.from(text), Buffer.from(flags), Buffer.alloc((4 - (flags.length % 4)) % 4), ...data]),
  );
}

/** The skeleton in one pose: turns in the parent's frame, places as at rest but for those set. */
class Pose {
  readonly turns = new Map(localTurn);
  readonly places = new Map(localAt);
  world(name: string): { at: Vector3; turn: Q } {
    const b = byName.get(name),
      up = b && byName.has(b.parent) ? this.world(b.parent) : { at: new Vector3(), turn: unit() };
    return {
      at: this.places.get(name)!.clone().applyQuaternion(up.turn).add(up.at),
      turn: up.turn.multiply(this.turns.get(name)!),
    };
  }
  /** Lays a bone so in the body's frame, whatever is above it. */
  lay(name: string, turn: Q, at?: Vector3): void {
    const up = byName.get(name)!.parent,
      over = byName.has(up) ? this.world(up) : { at: new Vector3(), turn: unit() },
      back = inverse(over.turn);
    this.turns.set(name, back.clone().multiply(turn).normalize());
    if (at) this.places.set(name, at.clone().sub(over.at).applyQuaternion(back));
  }
  /** Bends the bone backwards by so many radians, along with all it carries. */
  bend(name: string, by: number): void {
    this.turns.set(name, this.turns .get(name)! .clone() .multiply(about([0, 0, 1], by)));
  }
  /** Brings a limb's end to `goal`, or as near as it reaches, its middle joint towards `pole`. */
  reach(upper: string, lower: string, end: string, goal: Vector3, pole: V): void {
    const from = this.world(upper).at,
      a = localAt.get(lower)!.length(),
      b = localAt.get(end)!.length(),
      to = goal.clone().sub(from),
      far = Math.min(to.length(), (a + b) * 0.985);
    to.normalize();
    const out = vec(pole).addScaledVector(to, -vec(pole).dot(to)).normalize(),
      run = (a * a - b * b + far * far) / (2 * far),
      rise = Math.sqrt(Math.max(0, a * a - run * run));
    const first = to.clone().multiplyScalar(run).addScaledVector(out, rise),
      second = to.clone().multiplyScalar(far).sub(first),
      way = localAt.get(lower)!.x > 0 ? 1 : -1;
    for (const [name, along] of [[upper, first], [lower, second]] as const)
      this.lay(name, axes(along.multiplyScalar(way), out.clone().multiplyScalar(way)));
  }
}

const SPINE = ["spine_01", "spine_02", "spine_03", "spine_04", "spine_05"],
  NECK = ["neck_01", "neck_02", "head"];
type Feet = [left: V, right: V];
interface Stand {
  hip?: V;
  lean?: number;
  feet?: Feet;
  toes?: [number, number];
  pitch?: number;
}
const STANDING: Feet = [
    [11, 9, 8],
    [-13, 9, -9],
  ],
  CROUCHED: Feet = [[13, 9, 16], [-14, 9, -14]];
/** A body on its feet: where the hips and ankles are, how far the back leans ahead, how far each boot is tipped. */
function stand({ hip = [0, 93, 0], lean = 0.08, feet = STANDING, toes = [0, 0], pitch = 0 }: Stand = {}): Pose {
  const p = new Pose();
  p.lay("pelvis", about([1, 0, 0], pitch).multiply(byName.get("pelvis")!.turn), vec(hip));
  for (const s of SPINE) p.bend(s, -lean / SPINE.length);
  for (const s of NECK) p.bend(s, (lean + pitch) / NECK.length);
  (["l", "r"] as const).forEach((s, i) => {
    p.reach(`thigh_${s}`, `calf_${s}`, `foot_${s}`, vec(feet[i]), [i ? -0.15 : 0.15, 0.1, 1]);
    p.lay(`foot_${s}`, about([1, 0, 0], toes[i]).multiply(byName.get(`foot_${s}`)!.turn));
  });
  return p;
}
const AHEAD = about([0, 1, 0], Math.PI);
/** Both hands on a gun at `at`, its barrel ahead but for `turn`; `left` puts the left hand elsewhere on it. */
function hold(p: Pose, at: V, turn = unit(), left = LEFT): Pose {
  const gun = turn.clone().multiply(AHEAD);
  for (const [s, h, pole] of [
    ["l", left, [0.5, -1, -0.2]],
    ["r", RIGHT, [-0.7, -1, -0.3]],
  ] as [string, Hold, V][]) {
    p.reach(
      `upperarm_${s}`,
      `lowerarm_${s}`,
      `hand_${s}`,
      h.at.clone().multiplyScalar(100).applyQuaternion(gun).add(vec(at)),
      pole,
    );
    p.lay(`hand_${s}`, gun.clone().multiply(h.turn));
  }
  p.lay("ik_hand_gun", gun.clone().multiply(CARRY), vec(at));
  return p;
}

const sample = (
  name: string,
  frames: number,
  fps: number,
  at: (t: number, frame: number) => Pose,
  turns: string[],
  places: string[] = ["pelvis"],
): Clip => {
  const q = Object.fromEntries(turns.map((n) => [n, [] as number[]])),
    p = Object.fromEntries(places.map((n) => [n, [] as number[]]));
  for (let f = 0; f < frames; f++) {
    const pose = at(frames > 1 ? f / (frames - 1) : 0, f);
    for (const n of turns) q[n].push(...pose.turns.get(n)!.toArray());
    for (const n of places) p[n].push(...pose.places.get(n)!.toArray());
  }
  return { name, frames, fps, q, p };
};
const sides = (names: string[]): string[] => names.flatMap((n) => [`${n}_l`, `${n}_r`]);
const LEGS = sides(["thigh", "calf", "foot", "ball"]),
  ARMS = sides(["clavicle", "upperarm", "lowerarm", "hand"]);
const TRUNK = ["pelvis", ...SPINE, ...NECK],
  WHOLE = [...TRUNK, ...ARMS, ...LEGS];
const DIGITS = (s: string): string[] => [
  ...FINGERS.flatMap((f) => JOINTS.map((j) => `${f}_${j}_${s}`)),
  ...["01", "02", "03"].map((j) => `thumb_${j}_${s}`),
];

// The body others see. Low and high are the gun held at the hip and at the eye.
const GUN_HIP: V = [-10, 127, 24],
  GUN_EYE: V = [-5, 160, 26],
  DROP = 40;
const lower = ([x, y, z]: V, by: number): V => [x, y - by, z + by * 0.35];
const LOWERED: Stand = { hip: [0, 93 - DROP, -4], lean: 0.4, feet: CROUCHED };
const idle = (): Pose => hold(stand(), GUN_HIP);
/** The arms as they hang from the chest in another pose: a gun carried along by a body that moves. */
const carrying = (p: Pose, from: Pose): Pose => {
  for (const n of ARMS) p.turns.set(n, from.turns.get(n)!);
  return p;
};
const HIGH_ARMS = idle(),
  LOW_ARMS = hold(stand(LOWERED), lower(GUN_HIP, DROP));
const crouch = (more: Stand = {}): Pose => carrying(stand({ ...LOWERED, ...more }), LOW_ARMS);
const P = "MM_Common_",
  mms: Clip[] = [];
const add = (name: string, seconds: number, frames: number, at: (t: number) => Pose): void => {
  mms.push(sample(name, frames, (frames - 1) / seconds, at, WHOLE));
};
const WAYS: Record<string, [ahead: number, left: number]> = {
  F: [1, 0],
  FL: [1, 1],
  FR: [1, -1],
  L: [0, 1],
  R: [0, -1],
  B: [-1, 0],
  BL: [-1, 1],
  BR: [-1, -1],
};

/** Steps in place: a foot on the ground goes back at the speed the page plays the clip for, then swings ahead again. */
function steps(
  way: string,
  speed: number,
  stride: number,
  count: number,
  low: boolean,
  share = (_: number): number => 1,
): (t: number) => Pose {
  const [ahead, left] = WAYS[way],
    norm = Math.hypot(ahead, left),
    most = low ? 26 : 40;
  return (t) => {
    const base = low ? CROUCHED : STANDING,
      much = share(t),
      reach = Math.min(most, (speed * 100 * stride) / 4) * much;
    const feet = base.map((at, i): V => {
      const phase = (t * count + i / 2) % 1,
        planted = phase < 0.5,
        go = planted ? 1 - phase * 4 : -Math.cos((phase - 0.5) * 2 * Math.PI);
      const lift = planted ? 0 : Math.sin((phase - 0.5) * 2 * Math.PI) * (low ? 10 : 8 + speed * 3) * much;
      return [
        at[0] * (1 - 0.3 * much) + (left / norm) * reach * go,
        at[1] + lift,
        at[2] * (1 - much) + (ahead / norm) * reach * go,
      ];
    }) as Feet;
    const bob = Math.cos(t * count * 4 * Math.PI) * (low ? 1 : 2) * much,
      lean = 0.08 + speed * 0.04 * Math.max(0, ahead);
    if (low) return crouch({ hip: [0, 93 - DROP + bob, -4], feet });
    return carrying(stand({ hip: [0, 91 - speed + bob, 0], lean, feet }), HIGH_ARMS);
  };
}
const rising = (t: number): number => ease(t),
  falling = (t: number): number => 1 - ease(t * 1.6);
for (const way of Object.keys(WAYS)) {
  const alt = way === "BR" ? "_Alt" : "",
    quick = way.startsWith("F");
  add(`${P}Strafe_Walk_${way}_01`, 0.9, 13, steps(way, 2.2, 0.9, 1, false));
  add(`${P}Strafe_Jog_${way}_01`, 0.55, 13, steps(way, 3.8, 0.55, 1, false));
  add(`${P}${quick ? "HF_" : ""}Strafe_Sprint_${way}`, 0.5, 13, steps(way, quick ? 5.4 : 3.6, 0.5, 1, false));
  const [walks, fast] = [way === "BR" ? 3 : 1, 3];
  add(`${P}HF_Strafe_Crouch_Walk_${way}${alt}`, 0.9 * walks, 12 * walks + 1, steps(way, 1.4, 0.9, walks, true));
  add(`${P}HF_Strafe_Crouch_Fast_${way}${alt}`, 0.7 * fast, 12 * fast + 1, steps(way, 2, 0.7, fast, true));
  for (const [kind, speed] of [
    ["Walk", 1.4],
    ["Fast", 2],
  ] as const) {
    add(`${P}HF_Strafe_Crouch_${kind}_Start_${way}${alt}`, 1.3, 9, steps(way, speed, 0.8, 1.5, true, rising));
    add(`${P}HF_Strafe_Crouch_${kind}_Stop_${way}${alt}`, 0.7, 9, steps(way, speed, 0.8, 0.5, true, falling));
  }
  if (!quick) continue;
  for (const [start, stop, speed] of [
    ["Walk_Start_%_01", "Walk_Zero_Stop_L_%", 2.2],
    ["Jog_Start_%_01", "Jog_Zero_Stop_L_%", 3.8],
    ["Sprint_Start_%", "Sprint_Stop_L_%", 5.4],
    ["Run_Start_%", "", 5.4],
  ] as const) {
    add(`${P}Strafe_${start.replace("%", way)}`, 1.4, 11, steps(way, speed, 0.6, 2.5, false, rising));
    if (stop) add(`${P}Strafe_${stop.replace("%", way)}`, 0.75, 9, steps(way, speed, 0.6, 0.5, false, falling));
  }
}
const between = (from: Stand, to: Stand, t: number): Pose => {
  const a = { hip: [0, 93, 0] as V, lean: 0.08, feet: STANDING, ...from },
    b = { hip: [0, 93, 0] as V, lean: 0.08, feet: STANDING, ...to },
    u = ease(t);
  const line = (x: V, y: V): V => [mix(x[0], y[0], u), mix(x[1], y[1], u), mix(x[2], y[2], u)],
    hip = line(a.hip, b.hip);
  return carrying(
    stand({ hip, lean: mix(a.lean, b.lean, u), feet: [line(a.feet[0], b.feet[0]), line(a.feet[1], b.feet[1])] }),
    HIGH_ARMS,
  );
};
const TUCKED: Stand = { hip: [0, 95, 0], lean: 0.2, feet: [[11, 34, 10], [-12, 24, -14]] };
const twoStep = (name: string, frames: number, from: Stand, to: Stand, back = false): void =>
  add(P + name, (frames - 1) / 30, 9, (t) => between(from, to, back ? 1 - Math.abs(1 - 2 * t) : t * 1.5));
add(`${P}Stand_Idle_01`, 33, 2, idle);
add(`${P}HF_Crouch_Idle_1`, 5, 2, () => crouch());
twoStep("HF_Stance_Stand_B_Crouch_Trans", 24, {}, LOWERED);
twoStep("HF_Stance_Crouch_B_Stand_Trans", 23, LOWERED, {});
for (const [name, frames] of Object.entries({ Jump_Takeoff_F: 19, Jump_Air_F_02: 81 }))
  twoStep(`Strafe_In_Place_${name}`, frames, name === "Jump_Air_F_02" ? TUCKED : LOWERED, TUCKED);
for (const [name, frames] of Object.entries({ Jog_Jump_Takeoff_F: 23, Jog_Jump_Takeoff_F_L: 23 }))
  twoStep(`Strafe_${name}`, frames, {}, TUCKED);
for (const [name, frames] of Object.entries({ Jog_Jump_Land_F: 43, Shuffle_Jump_Land_F: 132, Sprint_Jump_Land_F: 13 }))
  twoStep(`Strafe_${name}`, frames, { ...LOWERED, hip: [0, 75, 0] }, {});
for (const [name, frames] of Object.entries({
  Boost_64_Over: 51,
  Climb_32_Up: 21,
  Climb_64_Up: 21,
  Step_16_Over: 21,
  Step_16_Up: 10,
  Step_32_Over: 21,
}))
  twoStep(`Mantle_${name}`, frames, {}, TUCKED, true);
// The page turns the body itself; the feet only have to stay under it.
for (const [name, frames] of Object.entries({ "2l": 31, "2r": 32, L_90: 25, R_90: 25 }))
  twoStep(`Stand_Turn_${name}`, frames, {}, { hip: [0, 91, 0] }, true);
for (const [name, frames] of Object.entries({
  "2l": 48,
  "2r": 48,
  L: 42,
  L_1A: 42,
  L_90: 26,
  L_Constant_Loop: 18,
  R: 42,
  R_1A: 42,
  R_90: 26,
  R_Constant_Loop: 18,
}))
  add(`${P}HF_Crouch_Turn_${name}`, (frames - 1) / 30, 2, () => crouch());
for (const gait of ["Jog", "Run"])
  for (const [way, frames] of Object.entries({ B: 50, BL: 50, BR: 43, L: 50, R: 43 }))
    twoStep(`${gait}_Turn_L_${way}`, frames, {}, { hip: [0, 86, 0] }, true);

/** Falls stiffly to the ground: ahead, back or to a side. */
const fallen =
  (way: string, low: boolean) =>
  (t: number): Pose => {
    const p = low ? crouch() : idle(),
      u = Math.min(1, t * 1.7) ** 2,
      [ahead, left] = WAYS[way],
      hip = p.world("pelvis");
    p.lay(
      "pelvis",
      about([ahead, 0, -left], u * 1.5).multiply(hip.turn),
      new Vector3(hip.at.x + left * 40 * u, mix(hip.at.y, 14, u), hip.at.z + ahead * 40 * u),
    );
    return p;
  };
const flinch =
  (way: string, low: boolean) =>
  (t: number): Pose => {
    const p = low ? crouch() : idle(),
      [ahead, left] = WAYS[way],
      much = Math.sin(Math.min(1, t * 1.5) * Math.PI) * 0.15;
    p.lay("spine_03", about([ahead || 0.01, 0, -left], much).multiply(p.world("spine_03").turn));
    return p;
  };
for (const way of ["B", "F", "L", "R"]) {
  add(`${P}Crouch_Death_01_MidBody_Medium_${way}`, 1.6, 17, fallen(way, true));
  add(`${P}Stand_Death_01_Head_Medium_${way}_01`, 1.6, 17, fallen(way, false));
  add(`${P}Stand_Death_01_MidBody_Medium_${way}`, 1.6, 17, fallen(way, false));
  add(`${P}Crouch_Fullpain_01_Torso_Medium_${way}`, 0.57, 9, flinch(way, true));
  for (const where of ["Head", "Torso_Upper"])
    add(`${P}Stand_Fullpain_01_${where}_Medium_${way}`, 0.57, 9, flinch(way, false));
}
add(`${P}Death_Inair_Explosion_F`, 1.5, 17, fallen("F", false));

const swim =
  (flat: number, way: string) =>
  (t: number): Pose => {
    const kick = Math.sin(t * 2 * Math.PI) * 14,
      [ahead] = WAYS[way] ?? [0],
      pitch = flat * (ahead < 0 ? -0.5 : 1);
    const p = stand({ hip: [0, 93, 0], pitch, lean: 0 }),
      back = new Vector3(0, -80, 0).applyAxisAngle(vec([1, 0, 0]), pitch),
      hip = p.world("pelvis").at;
    (["l", "r"] as const).forEach((s, i) =>
      p.reach(
        `thigh_${s}`,
        `calf_${s}`,
        `foot_${s}`,
        hip.clone().add(back).add(vec([i ? -10 : 10, 0, i ? -kick : kick])),
        [0, -0.2, 1],
      ),
    );
    return carrying(p, HIGH_ARMS);
  };
for (const [level, flat] of [
  ["Surface", 0.9],
  ["Under", 1.2],
] as const) {
  add(`${P}swim1h_${level}_Idle`, 3, 13, swim(0.2, ""));
  add(`${P}swim1h_${level}_Sprint_F`, 1.2, 13, swim(flat + 0.2, "F"));
  for (const way of Object.keys(WAYS)) add(`${P}swim1h_${level}_Strafe_${way}_Slow`, 1.5, 13, swim(flat, way));
}

// The aim's bend up and down, spread over the back and the neck; to a side the page turns the body itself.
for (const side of ["C", "L", "R"])
  for (const [level, by] of [["C", 0], ["U", 1], ["D", -1]] as const)
    mms.push(
      sample(
        `AO_${side}_${level}`,
        2,
        30,
        () => {
          const p = idle();
          for (const s of SPINE) p.bend(s, by * 0.22);
          for (const s of NECK) p.bend(s, by * 0.15);
          return p;
        },
        WHOLE,
      ),
    );
mms.push(sample("AO_Pose", 2, 30, idle, WHOLE));
const HELD = [...TRUNK, ...ARMS, ...DIGITS("l"), ...DIGITS("r")];
for (const low of [false, true])
  for (const aimed of [false, true]) {
    const at = low ? lower(aimed ? GUN_EYE : GUN_HIP, DROP) : aimed ? GUN_EYE : GUN_HIP;
    const pose = (): Pose => hold(low ? stand(LOWERED) : stand(), at),
      stance = low ? "Crouch" : "Stand",
      sight = aimed ? "ADS" : "Hip";
    mms.push(
      sample(`MM_Rifle_Pose_${low ? "Crouch_" : ""}${sight}`, 2, 30, pose, HELD),
      sample(`HF_Rifle_Hold_${stance}_${sight}`, 2, 30, pose, HELD),
      sample(`HF_Pistol_Hold_${stance}_${sight}`, 2, 30, pose, HELD),
    );
    if (!aimed) mms.push(sample(`HF_Pistol_Hold_Base_${stance}`, 2, 30, pose, HELD));
  }
for (const [name, frames, away] of [
  ["MM_Rifle_Lower_B_Back_R", 19, true],
  ["MM_Rifle_Raise_Back_R", 25, false],
] as const)
  mms.push(
    sample(
      name,
      frames,
      30,
      (t) => {
        const u = ease(away ? t : 1 - t);
        return hold(stand(), [GUN_HIP[0] - 8 * u, GUN_HIP[1] - 25 * u, GUN_HIP[2] - 6 * u], about([1, 0, 0], u * 0.9));
      },
      HELD,
    ),
  );
hfa("anim/mms.hfa", mms);

// What the player sees of their own arms: the eye stands over the head bone, on the line of the sights.
const OWN_AIM: V = [0, 170 - SIGHT * 100, 28],
  OWN_HIP: V = [-9, 151, 34];
const own = (at: V, turn = unit(), left = LEFT): Pose => hold(new Pose(), at, turn, left);
const OWN = [...TRUNK, ...ARMS, "ik_hand_root", "ik_hand_gun"],
  OWN_AT = ["ik_hand_gun", "pelvis"];
const ownTake = (name: string, frames: number, at: (t: number, f: number) => Pose, start = OWN_HIP): Clip =>
  sample(name, frames, 30, at ?? (() => own(start)), OWN, OWN_AT);
const kicked =
  (from: V, by: number) =>
  (_: number, f: number): Pose => {
    const u = f < 2 ? f / 2 : Math.max(0, 1 - (f - 2) / 9) ** 2;
    return own([from[0], from[1] + by * 0.4 * u, from[2] - by * u], about([1, 0, 0], -0.02 * by * u));
  };
const lowered = (u: number): Pose =>
  own([OWN_HIP[0] - 6 * u, OWN_HIP[1] - 45 * u, OWN_HIP[2] - 6 * u], about([1, 0, 0], u * 0.8));
const walked =
  (from: V, by: number) =>
  (t: number): Pose =>
    own([from[0] + Math.sin(t * 2 * Math.PI) * by, from[1] - Math.abs(Math.sin(t * 2 * Math.PI)) * by, from[2]]);
const run = (t: number): Pose =>
  own(
    [
      OWN_HIP[0] + 3 + Math.sin(t * 2 * Math.PI) * 2,
      OWN_HIP[1] - 5 - Math.abs(Math.sin(t * 2 * Math.PI)) * 2,
      OWN_HIP[2] - 4,
    ],
    about([0, 1, 0], 0.6).multiply(about([1, 0, 0], 0.3)),
  );
const dipped = (t: number): Pose => own([OWN_HIP[0], OWN_HIP[1] - Math.sin(t * Math.PI), OWN_HIP[2]]);
const F = "A_TFA_FP_AR_",
  hip = (): Pose => own(OWN_HIP),
  aim = (): Pose => own(OWN_AIM);
/** The left hand of a reload on whichever magazine is on its way, and back to the fore end. */
function reloading(name: string): (t: number) => { left: Hold; old: V; fresh: V } {
  const { old, fresh } = RELOADS[name],
    leave = old[0][0],
    swap = old[old.length - 1][0],
    taken = name === "Reload";
  return (t) => {
    const o = along(old, t),
      f = along(fresh, t),
      on = taken && t < old[2][0] ? o : f,
      at = leftUnder([on[0], on[1] - 0.11, on[2]]).at;
    const u = t < leave ? ease(t / leave) : t < swap ? 1 : 1 - ease((t - swap) / (0.92 - swap));
    return {
      old: o,
      fresh: f,
      left: { turn: LEFT.turn, at: LEFT.at.clone().lerp(t < leave ? AT_MAGAZINE.at : at, u) },
    };
  };
}
const ownReload = (name: string): Clip => {
  const at = reloading(name);
  return ownTake(F + name, FRAMES[name], (t) =>
    own(OWN_HIP, about([0, 0, 1], Math.sin(t * Math.PI) * 0.25), at(t).left),
  );
};
const inCarrier = (h: Hold): { at: number[]; turn: number[] } => ({
  at: carried(h.at).toArray(),
  turn: inverse(CARRY).multiply(h.turn).toArray(),
});
const fingers = (s: string): Record<string, number[]> =>
  Object.fromEntries(DIGITS(s).map((n) => [n, localTurn.get(n)!.toArray()]));
const onGun = (name: string): Clip => {
  const l = inCarrier(LEFT),
    r = inCarrier(RIGHT);
  return {
    name,
    frames: 1,
    fps: 60,
    q: { hand_l: l.turn, ...fingers("l"), hand_r: r.turn, ...fingers("r") },
    p: { hand_l: l.at, hand_r: r.at },
  };
};
const draws = (name: string, frames: number, by: number): Clip =>
  ownTake(name, frames, (_, f) => lowered(1 - ease(f / by)));
const putsAway = ownTake(`${F}Holster`, 13, (_, f) => lowered(ease(f / 6))),
  base = ownTake("Base Layer", 4, hip);
hfa("anim/infima_rifle.hfa", [
  ownTake(`${F}Aim_Pose`, 4, aim),
  draws(`${F}Equip`, 71, 20),
  ownTake(`${F}Fire_Aimed`, 45, kicked(OWN_AIM, 1.5)),
  ownTake(`${F}Fire_Auto`, 45, kicked(OWN_HIP, 2)),
  ownTake(`${F}Fire_Empty`, 35, hip),
  ownTake(`${F}Fire_Semi`, 25, kicked(OWN_HIP, 2)),
  putsAway,
  ownTake(`${F}Idle_Loop_Aimed`, 61, aim),
  ownTake(`${F}Idle_Loop_Crouched`, 61, hip),
  ownTake(`${F}Idle_Loop_Standing`, 61, hip),
  ownReload("Reload"),
  ownReload("Reload_Empty"),
  ownReload("Reload_Quick"),
  ownTake(`${F}Sprint_F_Loop`, 17, run),
  ownTake(`${F}Sprint_F_Loop_Held`, 17, run),
  ...["Aim_End", "Aim_Start", "Crouch_End", "Crouch_End_Aimed", "Crouch_Start", "Crouch_Start_Aimed"].map((n) =>
    ownTake(`${F}Transition_${n}`, n === "Aim_End" ? 39 : n.includes("End") ? 44 : 38, dipped),
  ),
  ownTake(`${F}Walk_F_Loop_Aimed`, 21, walked(OWN_AIM, 0.2)),
  ownTake(`${F}Walk_F_Loop_Standing`, 21, walked(OWN_HIP, 1)),
  base,
  onGun("HF_Warden_ForegroundHold"),
  onGun("HF_Pathfinder_ForegroundHold"),
]);
hfa("anim/infima-rifle-transitions.hfa", [
  draws(`${F}Equip`, 71, 20),
  draws(`${F}Equip_Quick`, 48, 13),
  putsAway,
  base,
]);

// The player's own reload, on a clock of its own: `clock` says which frame of the arms' take each of its frames shows.
const wardenReload = (name: string, take: string, frames: number, seconds: number, carries: string[]): Clip => {
  const at = reloading(take),
    arm = ["upperarm_l", "lowerarm_l", "hand_l"],
    twist = ["upperarm_twist_01_l", "upperarm_twist_02_l", "lowerarm_twist_01_l", "lowerarm_twist_02_l"];
  const c: Clip = {
    name,
    frames,
    fps: (frames - 1) / seconds,
    q: { ...Object.fromEntries([...arm, ...twist].map((n) => [n, []])), ...fingers("l"), support: [] },
    p: { support: [] },
  };
  for (const m of carries) {
    c.q[m] = still;
    c.p[m] = [];
  }
  c.p.clock = [];
  for (let f = 0; f < frames; f++) {
    const t = f / (frames - 1),
      now = at(t),
      pose = own(OWN_HIP, unit(), now.left),
      s = inCarrier(now.left);
    for (const n of [...arm, ...twist]) c.q[n].push(...pose.turns.get(n)!.toArray());
    c.q.support.push(...s.turn);
    c.p.support.push(...s.at);
    for (const m of carries) c.p[m].push(...carried(m === "Magazine" ? now.old : now.fresh).toArray());
    c.p.clock.push(1 + t * 110, 0, 0);
  }
  return c;
};
hfa("anim/warden-reload.hfa", [
  wardenReload("HF_Warden_Reload", "Reload", 241, 110 / 30, ["Magazine_Reserve", "Magazine"]),
  wardenReload("HF_Warden_Reload_Empty", "Reload_Empty", 313, 110 / 30, ["Magazine_Reserve"]),
  wardenReload("HF_Warden_Quick", "Reload_Quick", 241, 110 / 30, []),
  wardenReload("HF_Warden_Quick_Empty", "Reload_Quick", 313, 110 / 30, []),
]);

// ---- Hands on guns: in the gun's frame, metres, for the body others see; in its carrier's, centimetres, for one's own

const support = (name: string, h: { at: number[]; turn: number[] }, frames = 2): Clip => ({
  name,
  frames,
  fps: 60,
  q: { hand_l: h.turn, ...fingers("l") },
  p: { hand_l: h.at },
});
const supportThird = (name: string, frames = 2): Clip =>
  support(name, { at: LEFT.at.toArray(), turn: LEFT.turn.toArray() }, frames);
const supportFirst = (name: string, frames = 2): Clip => support(name, inCarrier(LEFT), frames);
const fitted = (name: string): Clip => ({
  name,
  frames: 1,
  fps: 60,
  p: { hand_r: [0, 0, 0], hand_l: [0, 0, 0] },
  q: {
    ...Object.fromEntries(
      (["r", "l"] as const)
        .flatMap((s) => [`hand_${s}`, ...DIGITS(s).filter((d) => !d.includes("metacarpal"))])
        .map((n) => [n, still]),
    ),
    ...Object.fromEntries(Object.entries(fingers("r")).map(([n, q]) => [`carry_${n}`, q])),
  },
});
hfa(
  "anim/infima-glove-fit.hfa",
  ["g17", "warden", "pathfinder"].flatMap((n) => [fitted(n), supportThird(`${n}_support`)]),
);
hfa("anim/compact-palms.hfa", [
  fitted("g17_body"),
  supportThird("g17_support"),
  onGun("g17"),
  fitted("rhino_body"),
  supportThird("rhino_support"),
]);
hfa("anim/fab-warden-vertical.hfa", [
  supportFirst("FP_vertical"),
  supportThird("TP_vertical"),
  { name: "ART_vertical", frames: 1, fps: 60, q: { support: still }, p: { support: FORE_END } },
]);
const GRIPS = ["infima-angled", "infima-vertical", "grip-angled", "grip-vertical", "grip-handstop"];
hfa(
  "anim/warden-support-exit.hfa",
  GRIPS.flatMap((g) => [
    supportFirst(`held_FP_${g}`),
    supportFirst(`FP_${g}`, 15),
    supportThird(`held_TP_${g}`),
    supportThird(`TP_${g}`, 15),
  ]),
);
// Small corrections of the bought hands' contact, of which boxes need none.
hfa(
  "anim/warden-contact.hfa",
  ["warden", ...GRIPS.map((g) => `warden-${g}`)].flatMap((g) =>
    ["first", "third"].flatMap((v) =>
      ["standard", "quickdraw", "extended", "extended-quickdraw"].flatMap((style) =>
        ["reload", "empty"].map(
          (take): Clip => ({
            name: `${g}-${v}/${style}/${take}`,
            frames: 3,
            fps: 60,
            q: { hand_l: still },
            p: { phase: [0, 0, 0, 0.5, 0, 0, 0.9, 0, 0] },
          }),
        ),
      ),
    ),
  ),
);

// The body's shots, reloads and gun changes, as the change from its hold, in the gun's frame at 60 frames a second.
const ELBOW: V = [-0.25, -0.25, 0.05];
const bodyTake = (
  name: string,
  frames: number,
  reload: string | undefined,
  at: (t: number, f: number) => { move?: V; tip?: number },
): Clip => {
  const c: Clip = {
    name,
    frames,
    fps: 60,
    q: { poseDelta: [], supportWrist: LEFT.turn.toArray(), supportElbow: still },
    p: { poseDelta: [], supportWrist: [], supportElbow: ELBOW },
  };
  Object.assign(
    c.q,
    Object.fromEntries(Object.entries(fingers("l")).filter(([n]) => reload || !n.includes("metacarpal"))),
  );
  if (reload) {
    Object.assign(c.q, { spent: still, replacement: still, carry: inverse(LEFT.turn).toArray() });
    Object.assign(c.p, { spent: [], replacement: [], carry: [], events: [] });
  }
  const hand = reload ? reloading(reload) : undefined;
  for (let f = 0; f < frames; f++) {
    const t = f / (frames - 1),
      { move = [0, 0, 0], tip = 0 } = at(t, f),
      h = hand?.(t);
    c.p.poseDelta.push(...move);
    c.q.poseDelta.push(...about([1, 0, 0], tip).toArray());
    c.p.supportWrist.push(...(h?.left ?? LEFT).at.toArray());
    if (!h || !reload) continue;
    const { old, fresh } = RELOADS[reload],
      swap = old[old.length - 1][0],
      shown = t >= fresh[0][0];
    c.p.spent.push(...(t < swap ? h.old : LOW));
    c.p.replacement.push(...h.fresh);
    c.p.carry.push(...vec(h.fresh).sub(h.left.at).applyQuaternion(inverse(LEFT.turn)).toArray());
    c.p.events.push(ease(t / 0.1) * (1 - ease((t - 0.9) / 0.1)), t >= swap ? 2 : shown ? 1 : 0, t >= old[1][0] ? 1 : 0);
  }
  return c;
};
const jolt = (_: number, f: number): { move: V } => ({
  move: [0, 0, 0.02 * (f < 3 ? f / 3 : Math.max(0, 1 - (f - 3) / 10))],
});
const gone = (u: number): { move: V; tip: number } => ({ move: [0.08 * u, -0.35 * u, 0.05 * u], tip: -0.9 * u });
const bodyTakes = (equip: number, fire: number, empty: number, away: number, reloads: [string, number][]): Clip[] => [
  bodyTake("Equip", equip, undefined, (_, f) => gone(1 - ease(f / 70))),
  bodyTake("Fire", fire, undefined, jolt),
  bodyTake("Fire_Empty", empty, undefined, () => ({})),
  bodyTake("Holster", away, undefined, (_, f) => gone(ease(f / 26))),
  ...reloads.flatMap(([n, frames]) =>
    ["", "_Aimed"].map((a) => bodyTake(n + a, frames, n, (t) => ({ tip: Math.sin(t * Math.PI) * 0.12 }))),
  ),
];
hfa(
  "anim/infima-rifle-body.hfa",
  bodyTakes(145, 93, 73, 29, [["Reload", 225], ["Reload_Empty", 225], ["Reload_Quick", 163]]),
);
const slid = (name: string, frames: number, back: (f: number) => number): Clip => ({
  name,
  frames,
  fps: 60,
  q: {},
  p: { upper: Array.from({ length: frames }, (_, f) => [0, 0, back(f)]).flat() },
});
hfa("anim/infima-pistol-body.hfa", [
  ...bodyTakes(109, 41, 77, 81, [["Reload", 173], ["Reload_Empty", 225], ["Reload_Quick", 147]]),
  bodyTake("Fire_Aimed", 41, undefined, jolt),
  bodyTake("Fire_Auto", 41, undefined, jolt),
  slid("Upper_Fire", 41, (f) => (f < 6 ? 0.03 * Math.sin((f / 6) * Math.PI) : 0)),
  slid("Upper_Empty", 221, (f) => (f < 170 ? 0.03 : 0)),
]);

// ---- Pushing an armour plate into the vest: both hands at its rim, from the belt to the chest and away again

const RIM = axes(vec([0, 1, 0]), vec([0, 0, -1])),
  wristAt = (side: number): number[] => [side * 0.08, -0.08, 0.03];
const grip = (name: string, s: "l" | "r", frames: number, extra: Record<string, number[]> = {}): Clip => ({
  name,
  frames,
  fps: 60,
  q: { wrist: RIM.toArray(), ...fingers(s) },
  p: { wrist: wristAt(s === "r" ? 1 : -1), ...extra },
});
const SPOT = { centre: [0, 0, 0], shape: [0.14, 0.18, 0.02] };
const plateWay = (name: string, own: boolean): Clip => {
  const keys: [number, V][] = [
      [0, [-0.1, -0.35, 0.15]],
      [0.3, [0, -0.15, 0.3]],
      [0.55, [0, 0.05, 0.25]],
      [0.75, [0, -0.1, 0.18]],
      [1, [0, -0.12, 0.16]],
    ],
    at = Array.from({ length: 121 }, (_, f) => f / 120);
  const c: Clip = {
    name,
    frames: 121,
    fps: 60,
    q: { edge: still },
    p: {
      edge: at.flatMap((t) => along(keys, t)),
      pole: [-0.4, -0.4, -0.1],
      brace: [0.12, -0.05, 0.16],
      close: at.flatMap((t) => [ease(t / 0.15) * (1 - ease((t - 0.75) / 0.1)), 0, 0]),
    },
  };
  if (!own) {
    Object.assign(c.q, { core: still, look: still });
    Object.assign(c.p, { return: [0, 0, 0], elbow: [0, 0, 0] });
  }
  return c;
};
hfa("anim/armor-plate-vest.hfa", [
  grip("Shared_plate_grip", "r", 2, SPOT),
  grip("Shared_plate_grip_low", "r", 2, SPOT),
  { ...grip("Shared_plate_brace", "l", 2), p: {} },
  plateWay("Shared_plate_FP", true),
  plateWay("Shared_plate_TP", false),
  plateWay("Shared_plate_TP_Low", true),
  grip("Shared_plate_tab", "l", 2, SPOT),
  grip("Shared_plate_press", "r", 13),
]);

// ---- The gun's pictures on the HUD, its marks and dust, and the sounds of steps

const outline = [...RIFLE.map((p) => p.box), { ...MAGAZINE, at: MAGAZINE.at.clone().add(vec(WELL)) }];
const gunPicture = (w: number, h: number): Uint8Array =>
  png(w, h, (x, y) => {
    // Seen from its left side, the barrel to the left: 0.9 m across.
    const z = ((x + 0.5) / w - 0.5) * 0.9 - 0.23,
      up = (0.5 - (y + 0.5) / h) * 0.9 * (h / w) - 0.03;
    return [
      255,
      255,
      255,
      outline.some((b) => Math.abs(z - b.at.z) < b.half[2] && Math.abs(up - b.at.y) < b.half[1]) ? 255 : 0,
    ];
  });
write("hud/guns/warden.png", gunPicture(512, 192));
write("hud/feed/warden.png", gunPicture(96, 32));

const HOLE_ROWS = 9,
  HOLE = 32;
/** Cells of a sheet, each drawn by how far a point is from its middle, 0 to 1 at the rim. */
const sheet = (
  across: number,
  rows: number,
  cell: number,
  at: (r: number, column: number, row: number, x: number, y: number) => Colour,
): Uint8Array =>
  png(across * cell, rows * cell, (x, y) => {
    const u = (((x % cell) + 0.5) / cell) * 2 - 1,
      v = (((y % cell) + 0.5) / cell) * 2 - 1;
    return at(Math.hypot(u, v), Math.floor(x / cell), Math.floor(y / cell), u, v);
  });
// The left half is the mark, its right half the same cell's normals: a pock whose floor (the green) lies under the face at
// its rim. The marks in metal, by their rows in range.ts, are drawn on a far smaller square.
const METAL = [2, 7, 8];
write(
  "textures/holes.webp",
  sheet(8, HOLE_ROWS, HOLE, (r, column, row) => {
    if (column > 3) return [128, 128, 255, 255];
    const wide = METAL.includes(row) ? 0.45 : 0.14,
      up = ease(r / wide);
    return [Math.round(25 + 130 * up), Math.round(60 + 144 * up), 0, Math.round(255 * (1 - ease((r - wide) / 0.12)))];
  }),
);
write(
  "textures/groundfx.webp",
  sheet(8, 6, 24, (r, column, row, x, y) => {
    const rough = 0.8 + 0.2 * Math.sin(x * 7 + column) * Math.cos(y * 6 + row);
    return [230, 230, 230, Math.round(12 * rough * (1 - ease(r / 0.95))) * 16];
  }),
);

/** A short burst of noise as a WAV: 8 bits, 11 kHz. `dull` rounds it off, `seed` tells takes apart. */
function burst(seconds: number, dull: number, seed: number): Buffer {
  const rate = 11025,
    n = Math.round(seconds * rate),
    out = Buffer.alloc(44 + n);
  out.write("RIFF");
  out.writeUInt32LE(36 + n, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate, 28);
  out.writeUInt16LE(1, 32);
  out.writeUInt16LE(8, 34);
  out.write("data", 36);
  out.writeUInt32LE(n, 40);
  let state = seed * 7919 + 1,
    low = 0;
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    low += (state / 2 ** 31 - 1 - low) * (1 - dull);
    out[44 + i] = 128 + Math.round(110 * low * Math.min(1, i / 40) * Math.exp((-6 * i) / n));
  }
  return out;
}
function soundPack(path: string, takes: [string, Buffer][]): void {
  // The offsets count from the file's start, so they move with the length of the index that holds them.
  let text = "",
    before = -1;
  while (text.length !== before) {
    before = text.length;
    let at = 8 + before;
    text = JSON.stringify(
      takes.map(([name, b]) => {
        const row = [name, at, b.length];
        at += b.length;
        return row;
      }),
    );
  }
  const head = Buffer.alloc(8);
  head.write("HFPK");
  head.writeUInt32LE(text.length, 4);
  write(path, Buffer.concat([head, Buffer.from(text), ...takes.map(([, b]) => b)]));
}
const takesOf = (set: string, count: number, seconds: number, dull: number): [string, Buffer][] =>
  Array.from({ length: count }, (_, i) => [`steps/${set}-${i + 1}`, burst(seconds, dull, i + count + set.length)]);
soundPack("audio/packs/steps.pack", [
  ...takesOf("leafpath-kirk", 6, 0.16, 0.4),
  ...takesOf("gravel-kirk", 6, 0.14, 0.1),
  ...takesOf("wood-kirk", 4, 0.12, 0.8),
]);
soundPack("audio/packs/twig.pack", takesOf("twig", 6, 0.05, 0));
console.log(`${String(written).padStart(8)} in all`);
