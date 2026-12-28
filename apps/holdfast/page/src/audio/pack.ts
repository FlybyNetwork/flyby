// A pack: many recordings in one file, so none is served at an address of its own.
//   bytes 0-3   "HFPK"
//   bytes 4-7   n, the index's length in bytes (u32, little-endian)
//   bytes 8..   the index: UTF-8 JSON [[name, offset, length], ...], offsets counted from the start of the file
//   then        each recording's bytes, in the index's order, end to end, and nothing after the last
const MAGIC = "HFPK";

/** Where each recording lies in a pack, [offset, length] by name. Throws unless the index and the data agree: each
 *  recording once, end to end from the index's end to the file's. */
export function readPack(buf: ArrayBuffer): Map<string, [number, number]> {
  const bytes = new Uint8Array(buf),
    fail = (why: string): never => {
      throw new Error(`not a whole pack: ${why}`);
    };
  if (bytes.length < 8 || new TextDecoder().decode(bytes.subarray(0, 4)) !== MAGIC) fail("no HFPK mark");
  const len = new DataView(buf).getUint32(4, true);
  if (8 + len > bytes.length) fail("the index runs past the end");
  let index: unknown;
  try {
    index = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + len)));
  } catch {
    fail("the index is not JSON");
  }
  if (!Array.isArray(index)) fail("the index is not a list");
  const out = new Map<string, [number, number]>();
  let at = 8 + len;
  for (const e of index as unknown[]) {
    if (!Array.isArray(e) || typeof e[0] !== "string" || !Number.isInteger(e[1]) || !Number.isInteger(e[2]) || e[2] < 0)
      fail(`a bad entry ${JSON.stringify(e)}`);
    const [name, offset, length] = e as [string, number, number];
    if (out.has(name)) fail(`${name} twice`);
    if (offset !== at) fail(`${name} at ${offset}, not ${at}`);
    out.set(name, [offset, length]);
    at += length;
  }
  if (at !== bytes.length) fail(`the recordings end at ${at}, the file at ${bytes.length}`);
  return out;
}
