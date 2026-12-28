import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodePack, packedPicture, packsReady, pictureBlob, readIndex, servePacks, type Pack } from "./packs.ts";

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const bytes = (n: number, by: number) => Uint8Array.from({ length: n }, (_, i) => (i * by + (i >> 8)) & 255);
/** A pack file and its row in the index: the entries end to end, each 64 KiB page split into its four byte lanes, then gzip. */
function makePack(name: string, files: Record<string, Uint8Array>): { data: Uint8Array; pack: Pack } {
  const plain = Buffer.concat(Object.values(files)),
    lanes: number[] = [];
  for (let base = 0; base < plain.length; base += 65536)
    for (let lane = 0; lane < 4; lane++)
      for (let p = base + lane; p < Math.min(base + 65536, plain.length); p += 4) lanes.push(plain[p]);
  const gz = gzipSync(Uint8Array.from(lanes)),
    data = new Uint8Array(16 + gz.length),
    v = new DataView(data.buffer);
  data.set(new TextEncoder().encode("HFP1"));
  [plain.length, gz.length, Object.keys(files).length].forEach((n, i) => v.setUint32(4 + 4 * i, n, true));
  data.set(gz, 16);
  return {
    data,
    pack: {
      path: `packs/${name}-${sha(data).slice(0, 16)}.hfp`,
      bytes: data.length,
      decodedBytes: plain.length,
      sha256: sha(data),
      entries: Object.entries(files).map(([id, b]) => ({ id, bytes: b.length, sha256: sha(b) })),
    },
  };
}
type Made = ReturnType<typeof makePack>;
const indexOf = (made: Made[]) => ({ version: 1, format: "HFP1", packages: made.map((m) => m.pack) });
const pinOf = (made: Made[]) =>
  Object.fromEntries(
    made.map(({ pack }) => [
      pack.path.slice(6, -21),
      { digest: sha(JSON.stringify(pack)), entries: pack.entries.map((e) => e.id) },
    ]),
  );
/** `whole` as a pack ships one that shares its bytes 10 to 40 with bytes 20 to 50 of `from`. */
function shared(whole: Uint8Array, from: string): Uint8Array {
  const names = new TextEncoder().encode(`${sha(whole)}\n${from}`),
    out = new Uint8Array(32 + names.length + whole.length - 30),
    v = new DataView(out.buffer);
  v.setUint32(0, 0x48465232);
  [whole.length, 1, names.length].forEach((n, i) => v.setUint32(4 + 4 * i, n, true));
  out.set(names, 16);
  [10, 0, 20, 30].forEach((n, i) => v.setUint32(16 + names.length + 4 * i, n, true));
  out.set(whole.subarray(0, 10), 32 + names.length);
  out.set(whole.subarray(40), 42 + names.length);
  return out;
}

const gun = bytes(70000, 7),
  clip = bytes(3001, 3),
  sheet = bytes(90, 11);
const guns = makePack("gun", { "/models/a.glb": gun, "/anim/b.hfa": clip });
const hud = makePack("hud", { "/hud/a.png": sheet, "/hud/b.png": bytes(40, 5) });

describe("decodePack", () => {
  it("rebuilds each entry, across the page boundary and the short last page", async () => {
    const got = await decodePack(guns.data, guns.pack);
    expect([...got.keys()]).toEqual(["/models/a.glb", "/anim/b.hfa"]);
    expect([sha(got.get("/models/a.glb")!), sha(got.get("/anim/b.hfa")!)]).toEqual([sha(gun), sha(clip)]);
  });
  it("refuses a pack cut short, changed, or whose entries are other than the index says", async () => {
    const changed = guns.data.slice();
    changed[100] ^= 1;
    await expect(decodePack(guns.data.subarray(0, 500), guns.pack)).rejects.toThrow("500 bytes, the index says");
    await expect(decodePack(changed, guns.pack)).rejects.toThrow("digest");
    await expect(
      decodePack(guns.data, { ...guns.pack, entries: guns.pack.entries.map((e) => ({ ...e, sha256: sha("x") })) }),
    ).rejects.toThrow("/models/a.glb decodes to other bytes");
  });
});

describe("readIndex", () => {
  it("takes an index of packs named by their digests, and refuses one that is not", () => {
    expect(readIndex(indexOf([guns, hud])).packages).toHaveLength(2);
    expect(() => readIndex({ ...indexOf([guns]), version: 2 })).toThrow("not an HFP1 index");
    expect(() => readIndex(indexOf([guns, guns]))).toThrow("repeated package path");
    expect(() =>
      readIndex(indexOf([{ ...guns, pack: { ...guns.pack, path: "packs/gun-0000000000000000.hfp" } }])),
    ).toThrow("not named by its digest");
  });
});

describe("servePacks", () => {
  const own = globalThis.fetch;
  let asked: string[] = [];
  beforeEach(() => {
    asked = [];
    vi.stubGlobal("location", { href: "http://h/", origin: "http://h" });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    globalThis.fetch = own;
  });
  const net = (made: Made[], index: unknown = indexOf(made)) =>
    (async (input: RequestInfo | URL) => {
      const path = String(input);
      asked.push(path);
      if (path === "/packs/index.json") return new Response(JSON.stringify(index));
      const m = made.find((x) => `/${x.pack.path}` === path);
      return m
        ? new Response(m.data as Uint8Array<ArrayBuffer>)
        : new Response(`loose ${path}`, { status: path.startsWith("/packs/") ? 404 : 200 });
    }) as typeof fetch;
  const read = async (path: string) => new Uint8Array(await (await fetch(path)).arrayBuffer());

  it("answers a pinned entry from its pack and never asks for the loose file; the rest goes to the network", async () => {
    servePacks(pinOf([guns, hud]), net([guns, hud]));
    expect(await (await fetch("/release.json")).text()).toBe("loose /release.json");
    expect(asked).toEqual(["/release.json"]);
    expect(sha(await read("/models/a.glb"))).toBe(sha(gun));
    await packsReady();
    expect(asked).toHaveLength(4);
    expect(asked).not.toContain("/models/a.glb");
  });
  it("gives a packed picture an address once the packs are ready, and names one asked for that is not packed", async () => {
    servePacks(pinOf([guns, hud]), net([guns, hud]));
    expect(() => packedPicture("/hud/a.png")).toThrow("before the packs loaded");
    await packsReady();
    expect(packedPicture("/hud/a.png")).toMatch(/^blob:/);
    expect(() => packedPicture("/hud/none.png")).toThrow("no packed picture");
  });
  it("with nothing pinned, asks for every file by its own path and is ready at once", async () => {
    servePacks({}, net([]));
    await packsReady();
    expect(asked).toEqual([]);
    expect(await (await fetch("/models/a.glb")).text()).toBe("loose /models/a.glb");
    expect(packedPicture("/hud/a.png")).toBe("/hud/a.png");
  });
  it("refuses an index other than the pinned one", async () => {
    servePacks(pinOf([guns, hud]), net([guns, hud], indexOf([guns])));
    await expect(packsReady()).rejects.toThrow("has no hud");
    servePacks(pinOf([guns]), net([guns, hud]));
    await expect(packsReady()).rejects.toThrow("names hud");
    servePacks({ gun: { ...pinOf([guns]).gun, digest: sha("x") } }, net([guns]));
    await expect(packsReady()).rejects.toThrow("not the pinned");
  });
  it("fails only the entries of a bad pack, never falling back to the loose file, and has them at the next ask once it is right", async () => {
    const bad = { ...hud, data: hud.data.map((b, i) => (i === 40 ? b ^ 1 : b)) },
      made = [guns, bad];
    servePacks(pinOf([guns, hud]), net(made));
    await expect(fetch("/hud/a.png")).rejects.toThrow("digest");
    expect(sha(await read("/anim/b.hfa"))).toBe(sha(clip));
    made[1] = hud;
    expect(sha(await read("/hud/a.png"))).toBe(sha(sheet));
    await packsReady();
    expect(asked).not.toContain("/hud/a.png");
  });
  it("rebuilds a model that shares bytes with one in another pack, and refuses one shared with nothing packed", async () => {
    const model = bytes(100, 13);
    model.set(gun.subarray(20, 50), 10);
    const made = [guns, makePack("body", { "/models/c.glb": shared(model, "/models/a.glb"), "/models/d.glb": clip })];
    servePacks(pinOf(made), net(made));
    expect(sha(await read("/models/c.glb"))).toBe(sha(model));
    const lost = [guns, makePack("body", { "/models/c.glb": shared(model, "/models/z.glb"), "/models/d.glb": clip })];
    servePacks(pinOf(lost), net(lost));
    await expect(fetch("/models/c.glb")).rejects.toThrow("/models/z.glb, which is in no pack");
  });
});

it("names a packed picture by what it is, whatever its address ends in", () => {
  expect([pictureBlob(Uint8Array.of(0x89, 0x50)).type, pictureBlob(Uint8Array.of(0x52, 0x49)).type]).toEqual([
    "image/png",
    "image/webp",
  ]);
});
