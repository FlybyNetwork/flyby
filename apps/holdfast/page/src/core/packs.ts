// The bought models, their clips and HUD pictures may reach a release only inside packs (HFP1), pinned as the page is
// built. Play takes each packed entry from its pack by its ordinary URL.

interface PackEntry {
  id: string;
  bytes: number;
  sha256: string;
}
export interface Pack {
  path: string;
  bytes: number;
  decodedBytes: number;
  sha256: string;
  entries: PackEntry[];
}
interface PackIndex {
  version: 1;
  format: "HFP1";
  packages: Pack[];
}

import { lostBy, retried } from "./download.ts";

const HEADER = 16,
  PAGE = 65536,
  MOST = 64 * 1024 * 1024;
const HEX = /^[0-9a-f]{64}$/;

const sha256 = async (bytes: Uint8Array): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** The index as the format allows it, or an error naming what is wrong. */
export function readIndex(json: unknown): PackIndex {
  const ix = json as PackIndex,
    ids = new Set<string>(),
    paths = new Set<string>();
  const fail = (why: string): never => {
    throw new Error(`packs/index.json: ${why}`);
  };
  if (ix?.version !== 1 || ix.format !== "HFP1" || !Array.isArray(ix.packages) || !ix.packages.length)
    fail("not an HFP1 index");
  for (const p of ix.packages) {
    if (typeof p?.path !== "string" || !/^packs\/[a-z0-9-]+-[0-9a-f]{16}\.hfp$/.test(p.path) || paths.has(p.path))
      fail(`bad or repeated package path ${p?.path}`);
    paths.add(p.path);
    if (
      !HEX.test(p.sha256) ||
      !Number.isSafeInteger(p.bytes) ||
      !Number.isSafeInteger(p.decodedBytes) ||
      p.decodedBytes < 1 ||
      p.decodedBytes > MOST
    )
      fail(`${p.path}: bad size or digest`);
    // The server keeps a pack a year by its name , so the name must change with its bytes.
    if (!p.path.endsWith(`-${p.sha256.slice(0, 16)}.hfp`))
      fail(`${p.path}: not named by its digest ${p.sha256.slice(0, 16)}`);
    if (!Array.isArray(p.entries) || p.entries.length < 2) fail(`${p.path}: fewer than two entries`);
    let sum = 0;
    for (const e of p.entries) {
      if (
        typeof e?.id !== "string" ||
        !/^\/(models|anim|hud)\/[A-Za-z0-9_/-]+\.(glb|hfa|png)$/.test(e.id) ||
        e.id.includes("//") ||
        ids.has(e.id)
      )
        fail(`${p.path}: bad or repeated entry ${e?.id}`);
      if (!HEX.test(e.sha256) || !Number.isSafeInteger(e.bytes) || e.bytes < 1) fail(`${e.id}: bad size or digest`);
      ids.add(e.id);
      sum += e.bytes;
    }
    if (sum !== p.decodedBytes) fail(`${p.path}: its entries hold ${sum} bytes, not ${p.decodedBytes}`);
  }
  return ix;
}

/** One pinned pack: the digest of the pack's row in the index, and its entries in the pack's order. */
interface PackRow {
  digest: string;
  entries: readonly string[];
}
export type PackPin = Readonly<Record<string, PackRow>>;

/** A pack's name in the pin: its file name without its digest. */
const packName = (path: string): string => path.replace(/^packs\/|-[0-9a-f]{16}\.hfp$/g, "");
/** The digest a pin holds: over the pack's index row, which holds its file's and each entry's. */
const rowDigest = (row: Pack): Promise<string> => sha256(new TextEncoder().encode(JSON.stringify(row)));

/** Throws unless the index is exactly the pinned packs. */
async function checkPin(ix: PackIndex, pin: PackPin): Promise<void> {
  const held = new Map(ix.packages.map((p) => [packName(p.path), p]));
  if (held.size !== ix.packages.length) throw new Error("packs/index.json: two packs of one name");
  for (const name of Object.keys(pin))
    if (!held.has(name)) throw new Error(`packs/index.json has no ${name}, which the page pins`);
  await Promise.all(
    [...held].map(async ([name, p]) => {
      const row = Object.hasOwn(pin, name) ? pin[name] : undefined,
        digest = await rowDigest(p);
      if (!row) throw new Error(`packs/index.json names ${name}, which the page does not pin`);
      if (digest !== row.digest)
        throw new Error(`packs/index.json: ${name} is ${digest}, not the pinned ${row.digest}`);
      if (p.entries.map((e) => e.id).join() !== row.entries.join())
        throw new Error(`packs/index.json: ${name} packs other entries than the pin names`);
    }),
  );
}

/** One pack's entries by id, after its bytes, header, gzip stream (CRC and length, from the inflater), layout and every
 *  entry's digest all match the index; anything else is refused. */
export async function decodePack(data: Uint8Array, pack: Pack): Promise<Map<string, Uint8Array>> {
  const fail = (why: string): never => {
    throw new Error(`${pack.path}: ${why}`);
  };
  if (data.length !== pack.bytes) fail(`${data.length} bytes, the index says ${pack.bytes}`);
  if (data.length < HEADER + 18) fail("too short to be a pack");
  const head = new DataView(data.buffer, data.byteOffset, data.length);
  if (String.fromCharCode(...data.subarray(0, 4)) !== "HFP1") fail("not an HFP1 pack");
  const size = head.getUint32(4, true);
  if (size !== pack.decodedBytes) fail(`decodes to ${size} bytes, the index says ${pack.decodedBytes}`);
  if (head.getUint32(8, true) !== data.length - HEADER)
    fail(`its header gives ${head.getUint32(8, true)} bytes after it, the file has ${data.length - HEADER}`);
  if (head.getUint32(12, true) !== pack.entries.length)
    fail(`holds ${head.getUint32(12, true)} entries, the index names ${pack.entries.length}`);
  if ((await sha256(data)) !== pack.sha256) fail("its digest is not the index's");
  const gz = data.subarray(HEADER);
  // One plain gzip member (method 8, no flags) whose trailer length is the pack's: no extra fields, no second member.
  if (head.getUint32(HEADER, false) !== 0x1f8b0800 || head.getUint32(data.length - 4, true) !== size)
    fail("not one plain gzip stream of the declared size");
  const planes = new Uint8Array(size),
    reader = new Blob([gz as Uint8Array<ArrayBuffer>])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"))
      .getReader();
  let at = 0;
  try {
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      if (at + r.value.length > size) {
        void reader.cancel();
        at = size + 1;
        break;
      }
      planes.set(r.value, at);
      at += r.value.length;
    }
  } catch (e) {
    fail(`its gzip stream is broken (${e instanceof Error ? e.message || e.name : e})`);
  }
  if (at !== size) fail(at > size ? "inflates past its declared size" : `inflates to ${at} bytes, not ${size}`);
  // The packer splits each 64 KiB page into its four byte lanes: put each byte back at its place in the page.
  const out = new Uint8Array(size);
  for (let base = 0, c = 0; base < size; base += PAGE) {
    const end = Math.min(base + PAGE, size);
    for (let lane = 0; lane < 4; lane++) for (let p = base + lane; p < end; p += 4) out[p] = planes[c++];
  }
  const entries = new Map<string, Uint8Array>();
  let from = 0;
  for (const e of pack.entries) {
    entries.set(e.id, out.subarray(from, from + e.bytes));
    from += e.bytes;
  }
  const sums = await Promise.all(pack.entries.map((e) => sha256(entries.get(e.id)!)));
  pack.entries.forEach((e, k) => {
    if (sums[k] !== e.sha256) fail(`${e.id} decodes to other bytes than the index's`);
  });
  return entries;
}

const sharing = (b: Uint8Array) =>
  b.length >= 16 && new DataView(b.buffer, b.byteOffset, 4).getUint32(0) === 0x48465232;

/** Rebuilds, in place, each entry that leaves out bytes another entry holds (HFR2), so a picture two models carry is
 *  packed once. After its sizes come the whole file's digest and the ids it copies from, a line each (whole entries of this
 *  pack or another, or itself for bytes further up), the regions copied, then every byte between them. */
async function restoreShared(
  pack: Pack,
  entries: Map<string, Uint8Array>,
  packOf: ReadonlyMap<string, Pack>,
  open: (p: Pack) => Promise<Map<string, Uint8Array>>,
): Promise<void> {
  const whole = new Map(entries);
  for (const [id, b] of whole) {
    if (!sharing(b)) continue;
    const fail = (why: string): never => {
      throw new Error(`${pack.path}: ${id}: ${why}`);
    };
    const view = new DataView(b.buffer, b.byteOffset, b.length);
    const length = view.getUint32(4, true),
      count = view.getUint32(8, true),
      table = 16 + view.getUint32(12, true),
      start = table + 16 * count;
    if (!count || count > 65536 || start > b.length || !length || length > MOST) fail("invalid shared layout");
    const out = new Uint8Array(length),
      [digest, ...ids] = new TextDecoder().decode(b.subarray(16, table)).split("\n");
    const from = await Promise.all(
      ids.map(async (s) => {
        if (s === id) return out;
        const p = packOf.get(s);
        if (!p) return fail(`shares with ${s}, which is in no pack`);
        const held = (p === pack ? whole : await open(p)).get(s);
        return held && !sharing(held) ? held : fail(`shares with ${s}, which is not whole`);
      }),
    );
    let cursor = 0,
      literal = start;
    for (let i = table; i < start; i += 16) {
      const [at, k, begin, size] = [0, 4, 8, 12].map((o) => view.getUint32(i + o, true)),
        next = literal + at - cursor;
      const source = from[k];
      if (
        !source ||
        !size ||
        at < cursor ||
        at + size > length ||
        begin + size > (source === out ? at : source.length) ||
        next > b.length
      )
        fail(`invalid shared region ${(i - table) / 16}`);
      out.set(b.subarray(literal, next), cursor);
      out.set(source.subarray(begin, begin + size), at);
      literal = next;
      cursor = at + size;
    }
    if (b.length - literal !== length - cursor) fail("invalid shared tail");
    out.set(b.subarray(literal), cursor);
    if ((await sha256(out)) !== digest) fail("the rebuilt model is not the one packed");
    entries.set(id, out);
  }
}

let ready: (() => Promise<void>) | undefined;
type Heard = (got: number, total: number, firstAt: number) => void;
let heard: Heard | undefined;
const sofar = { got: 0, total: 0, firstAt: NaN };

/** Bytes of the packs arrived so far, how many the index says there are (0 before it arrives) and when the first came
 *  (NaN before), as they come: what arrived before the call is told at once. */
export const onPackBytes = (each: Heard): void => {
  heard = each;
  if (sofar.got || sofar.total) each(sofar.got, sofar.total, sofar.firstAt);
};
const hear = () => heard?.(sofar.got, sofar.total, sofar.firstAt);
let loadSpan: (name: string, from: number) => void = () => {};
/** Hears each pack's download and unpack, by name and when it began, as each ends. */
export const onPackSpans = (each: typeof loadSpan): void => {
  loadSpan = each;
};
/** The packed pictures' addresses once they are in; 'loose' where nothing is packed. */
let pictures: Map<string, string> | "loose" | undefined;
type Unpack = (bytes: Uint8Array, pack: Pack) => Promise<Map<string, Uint8Array>>;
let unpack: Unpack = decodePack;

/** Unpacks each pack in the worker `make` starts (packWorker.ts), off the page's thread. Set from
 *  game.ts, so the worker's own copy of this file starts none. */
export const unpackIn = (make: () => Worker): void => {
  let worker: Worker | undefined,
    up = false,
    n = 0;
  // A pack's bytes go over only once the worker says it is up, so one that never starts leaves them here to unpack.
  const waiting = new Map<
    number,
    { bytes: Uint8Array; pack: Pack; ok: (m: Map<string, Uint8Array>) => void; no: (e: Error) => void }
  >();
  const send = (k: number) => {
    const w = waiting.get(k)!;
    worker!.postMessage({ n: k, bytes: w.bytes, pack: w.pack }, [w.bytes.buffer]);
  };
  // A worker that dies fails what it holds, and the next pack starts another; one that never started hands the page
  // the unpacking for good.
  const lost = (why: string) => {
    worker?.terminate();
    worker = undefined;
    const left = [...waiting.values()],
      started = up;
    waiting.clear();
    up = false;
    if (started) {
      for (const w of left) w.no(new Error(why));
      return;
    }
    unpack = decodePack;
    console.warn(`${why}: the packs unpack on the page`);
    for (const w of left) decodePack(w.bytes, w.pack).then(w.ok, w.no);
  };
  unpack = (bytes, pack) =>
    new Promise((ok, no) => {
      if (!worker) {
        worker = make();
        worker.onmessage = ({
          data,
        }: MessageEvent<{ up?: true; n: number; entries?: [string, Uint8Array][]; error?: string }>) => {
          if (data.up) {
            up = true;
            [...waiting.keys()].forEach(send);
            return;
          }
          const w = waiting.get(data.n);
          waiting.delete(data.n);
          if (data.entries) w?.ok(new Map(data.entries));
          else w?.no(new Error(data.error));
        };
        // A module worker's error event carries no message.
        worker.onerror = () => lost(up ? "the pack unpacker stopped" : "the pack unpacker could not start");
        worker.onmessageerror = () => lost("a pack came back from the unpacker unreadable");
      }
      waiting.set(++n, { bytes, pack, ok, no });
      if (up) send(n);
    });
};

/** From now on a fetch of a pinned entry's URL is answered with its bytes from the packs, never the loose file; any other
 *  fetch goes to the network untouched; a fetch whose pack is still on its way waits for it. The packs load at the first
 *  such fetch or at packsReady: the index must hold exactly the pinned packs, so a copy left with another delivery's packs
 *  fails rather than plays them. `net` fetches the packs, `loose` everything that is not packed: every file where `pin`
 *  is empty. */
export function servePacks(pin: PackPin, net: typeof fetch = globalThis.fetch.bind(globalThis), loose = net): void {
  Object.assign(sofar, { got: 0, total: 0, firstAt: NaN });
  if (!Object.keys(pin).length) {
    pictures = "loose";
    globalThis.fetch = loose;
    ready = async () => {};
    return;
  }
  pictures = undefined;
  const count = (n: number) => {
    if (Number.isNaN(sofar.firstAt)) sofar.firstAt = performance.now();
    sofar.got += n;
    hear();
  };
  const get = (path: string, name?: string): Promise<Uint8Array> => retried(() => getOnce(path, name));
  const getOnce = async (path: string, name?: string) => {
    const from = performance.now(),
      r = await net(path);
    if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status}`), { status: r.status });
    if (name === undefined || !r.body) {
      const whole = new Uint8Array(await r.arrayBuffer().catch(lostBy()));
      if (name !== undefined) {
        count(whole.length);
        loadSpan(`${name} download`, from);
      }
      return whole;
    }
    // Read as it arrives, for the loading screen's count; a body longer than the index says is refused by decodePack.
    const parts: Uint8Array[] = [],
      reader = r.body.getReader();
    let n = 0;
    try {
      for (let c = await reader.read(); !c.done; c = await reader.read()) {
        parts.push(c.value);
        n += c.value.length;
        count(c.value.length);
      }
    } catch (e) {
      sofar.got -= n;
      hear();
      throw e;
    }
    loadSpan(`${name} download`, from);
    const out = new Uint8Array(n);
    parts.reduce((at, p) => {
      out.set(p, at);
      return at + p.length;
    }, 0);
    return out;
  };
  let loading: Promise<{ packOf: Map<string, Pack>; packs: Pack[] }> | undefined;
  const fetched = new Map<Pack, Promise<Map<string, Uint8Array>>>();
  const want = (p: Pack): ReturnType<Unpack> => {
    const had = fetched.get(p);
    if (had) return had;
    const name = packName(p.path);
    const pack = get(`/${p.path}`, name).then(async (b) => {
      const from = performance.now(),
        n = b.length;
      // A pack that came but failed to unpack is fetched again at the next ask: its bytes come off the count.
      try {
        let entries: Map<string, Uint8Array>;
        try {
          entries = await unpack(b, p);
        } finally {
          loadSpan(`${name} unpack`, from);
        }
        // Rebuilt before the map is published, so an ask never sees an entry with parts left out.
        await restoreShared(p, entries, (await load()).packOf, want);
        return entries;
      } catch (e) {
        sofar.got -= n;
        hear();
        throw e;
      }
    });
    // Reported by whoever asks for one of its entries; the next ask fetches it again.
    pack.catch(() => {
      if (fetched.get(p) === pack) fetched.delete(p);
    });
    fetched.set(p, pack);
    return pack;
  };
  const load = () =>
    (loading ??= !Object.keys(pin).length
      ? Promise.resolve({ packOf: new Map<string, Pack>(), packs: [] })
      : keep(
          get("/packs/index.json").then(async (bytes) => {
            const ix = readIndex(JSON.parse(new TextDecoder().decode(bytes)));
            await checkPin(ix, pin);
            const packOf = new Map(ix.packages.flatMap((p) => p.entries.map((e) => [e.id, p] as const)));
            sofar.total += ix.packages.reduce((a, p) => a + p.bytes, 0);
            hear();
            ix.packages.forEach(want);
            return { packOf, packs: ix.packages };
          }),
          () => {
            loading = undefined;
          },
        ));
  const packed = new Set(Object.values(pin).flatMap((r) => r.entries));
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (url.origin !== location.origin || method !== "GET" || !packed.has(url.pathname)) return loose(input, init);
    return new Response(
      (await want((await load()).packOf.get(url.pathname)!)).get(url.pathname) as Uint8Array<ArrayBuffer>,
    );
  };
  let done: Promise<void> | undefined;
  ready = () =>
    (done ??= keep(
      load().then(async ({ packs }) => {
        const held = await Promise.all(packs.map(want));
        // An <img> cannot go through fetch: each packed picture gets an object URL, kept for the page's life as the HUD reuses it.
        pictures = new Map(
          held.flatMap((entries) =>
            [...entries]
              .filter(([id]) => id.endsWith(".png"))
              .map(([id, bytes]) => [id, URL.createObjectURL(pictureBlob(bytes))] as const),
          ),
        );
      }),
      () => {
        done = undefined;
      },
    ));
}

/** A packed picture under its own type: a lossless WebP keeps the .png address its lists give it. */
export const pictureBlob = (b: Uint8Array): Blob =>
  new Blob([b as Uint8Array<ArrayBuffer>], { type: b[0] === 0x52 ? "image/webp" : "image/png" });
/** `p`, forgotten by `drop` when it fails, so the next ask tries again. */
const keep = <T>(p: Promise<T>, drop: () => void): Promise<T> => {
  p.catch(drop);
  return p;
};

/** Loads the packs if nothing has yet and resolves once each is loaded and checked. */
export const packsReady = (): Promise<void> =>
  ready?.() ?? Promise.reject(new Error("packs: servePacks was never called"));

/** A picture's address for an <img>. */
export function packedPicture(id: string): string {
  if (pictures === "loose") return id;
  const url = pictures?.get(id);
  if (!url && pictures && !pictures.size) return id;
  if (!url)
    throw new Error(pictures ? `packs: no packed picture ${id}` : `packs: ${id} asked for before the packs loaded`);
  return url;
}
