/** A pack of recordings laid out as audio/pack.ts reads one: tests make their own, as the real ones are not in the repository. */
export function madePack(takes: readonly (readonly [name: string, bytes: Uint8Array])[]): ArrayBuffer {
  const text = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
  let index = new Uint8Array(),
    size = -1;
  // The offsets are counted from the file's start, so their digits move them: laid out until the length holds.
  while (index.length !== size) {
    size = index.length;
    let at = 8 + size;
    index = text(takes.map(([name, b]) => [name, (at += b.length) - b.length, b.length]));
  }
  const out = new Uint8Array(8 + size + takes.reduce((n, [, b]) => n + b.length, 0));
  out.set(new TextEncoder().encode("HFPK"));
  new DataView(out.buffer).setUint32(4, size, true);
  out.set(index, 8);
  let at = 8 + size;
  for (const [, b] of takes) {
    out.set(b, at);
    at += b.length;
  }
  return out.buffer;
}
