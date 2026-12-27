// The game's own animation container. Raw source files (GLB, FBX) never ship; only this baked form does.
// Layout: 'HFA1', u32 json length, json (padded to 4 bytes), then per clip: positions as f32, rotations as i16 (padded to 4).
// Each track is stored contiguously (all frames of one node), so a runtime can hand out views without copying.

interface ClipData {
  name: string;
  fps: number;
  frames: number;
  quatNodes: string[];
  posNodes: string[];
  /** quatNodes.length * frames * 4 */
  q: Float32Array;
  /** posNodes.length * frames * 3 */
  p: Float32Array;
}

const MAGIC = 0x31414648;
const pad4 = (n: number): number => (n + 3) & ~3;

// HFA2 keeps the HFA1 metadata, then one byte per track (0 constant,
// 1 moving), zero padded to four bytes, then the track data. Position
// words stay integers until HFA1 decoding, preserving even negative zero.
const COMPACT = 0x32414648;
function expandAnimation(buffer: ArrayBuffer): ArrayBuffer {
  const src = new DataView(buffer);
  if (buffer.byteLength < 8 || src.getUint32(0, true) !== COMPACT) throw Error("Expected HFA2");
  const length = src.getUint32(4, true);
  if (length > buffer.byteLength - 8 || length > 67108864) throw Error("Invalid animation header");
  const clips = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(buffer, 8, length)));
  if (!Array.isArray(clips) || !clips.length) throw Error("Missing clips");
  const header = 8 + pad4(length);
  let size = header,
    tracks = 0;
  for (const { frames, posNodes, quatNodes } of clips) {
    if (
      !Number.isSafeInteger(frames) ||
      frames <= 0 ||
      !Array.isArray(posNodes) ||
      !Array.isArray(quatNodes) ||
      !(posNodes.length + quatNodes.length)
    )
      throw Error("Invalid track layout");
    size += frames * (posNodes.length * 12 + quatNodes.length * 8);
    tracks += posNodes.length + quatNodes.length;
  }
  // Bound expansion by the HFP1 decoded package ceiling before allocating.
  const start = header + pad4(tracks);
  if (size > 67108864 || start > buffer.byteLength) throw Error("Invalid expanded size");
  let expected = start,
    flag = header;
  for (const { frames, posNodes, quatNodes } of clips) {
    for (const width of [12, 8]) {
      const count = width === 12 ? posNodes.length : quatNodes.length;
      for (let i = 0; i < count; i++) {
        const moving = src.getUint8(flag++);
        if (moving > 1) throw Error("Invalid animation flag");
        expected += width * (moving ? frames : 1);
      }
    }
  }
  while (flag < start) if (src.getUint8(flag++)) throw Error("Invalid flag padding");
  if (expected !== buffer.byteLength) throw Error("Invalid animation length");

  const out = new ArrayBuffer(size),
    dst = new DataView(out);
  new Uint8Array(out, 0, header).set(new Uint8Array(buffer, 0, header));
  dst.setUint32(0, MAGIC, true);
  flag = header;
  let read = start,
    write = header;
  for (const { frames, posNodes, quatNodes } of clips) {
    for (const width of [12, 8]) {
      const count = width === 12 ? posNodes.length : quatNodes.length;
      for (let t = 0; t < count; t++) {
        const moving = src.getUint8(flag++);
        const end = write + frames * width;
        for (let i = 0; i < width; i += 4) {
          dst.setUint32(write, src.getUint32(read, true), true);
          write += 4;
          read += 4;
        }
        if (!moving) {
          for (; write < end; write += 4) dst.setUint32(write, dst.getUint32(write - width, true), true);
          continue;
        }
        const second = write + width;
        const step = width === 12 ? 4 : 2;
        for (; write < end; write += step, read += step) {
          const z = step === 4 ? src.getUint32(read, true) : src.getUint16(read, true);
          const delta = (z >>> 1) ^ -(z & 1);
          if (step === 4) {
            const last = dst.getUint32(write - width, true);
            const velocity = write < second ? 0 : last - dst.getUint32(write - 2 * width, true);
            dst.setUint32(write, last + velocity + delta, true);
          } else {
            const last = dst.getUint16(write - width, true);
            const velocity = write < second ? 0 : last - dst.getUint16(write - 2 * width, true);
            dst.setUint16(write, last + velocity + delta, true);
          }
        }
      }
    }
  }
  return out;
}

export function decodePack(buffer: ArrayBuffer): ClipData[] {
  if (buffer.byteLength >= 4 && new DataView(buffer).getUint32(0, true) === COMPACT) buffer = expandAnimation(buffer);
  const view = new DataView(buffer);
  if (buffer.byteLength < 8 || view.getUint32(0, true) !== MAGIC) throw new Error("not an animation pack");
  const jsonLength = view.getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, jsonLength))) as Omit<
    ClipData,
    "q" | "p"
  >[];
  let at = 8 + pad4(jsonLength);
  return meta.map((m) => {
    const p = new Float32Array(m.posNodes.length * m.frames * 3);
    for (let i = 0; i < p.length; i++, at += 4) p[i] = view.getFloat32(at, true);
    const q = new Float32Array(m.quatNodes.length * m.frames * 4);
    for (let i = 0; i < q.length; i += 4) {
      const x = view.getInt16(at + i * 2, true),
        y = view.getInt16(at + i * 2 + 2, true);
      const z = view.getInt16(at + i * 2 + 4, true),
        w = view.getInt16(at + i * 2 + 6, true);
      const len = Math.hypot(x, y, z, w) || 1;
      q[i] = x / len;
      q[i + 1] = y / len;
      q[i + 2] = z / len;
      q[i + 3] = w / len;
    }
    at += pad4(q.length * 2);
    return { ...m, q, p };
  });
}
