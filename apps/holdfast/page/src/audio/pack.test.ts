import { describe, expect, it } from "vitest";
import { madePack } from "./madePack.ts";
import { readPack } from "./pack.ts";
import { PACKS, STEP_COUNT, packOf, packTakes } from "./steps.ts";

describe("a pack", () => {
  // More takes than any one set holds, of sizes whose offsets cross digit counts, and one empty.
  const takes = Array.from({ length: 40 }, (_, k) => {
    const n = k === 7 ? 0 : 13 + k * 397;
    return [`steps/set${k % 3}-${k + 1}`, Uint8Array.from({ length: n }, (_, i) => (i * 31 + k) & 255)] as const;
  });

  it("gives each recording back whole", () => {
    const buf = madePack(takes),
      index = readPack(buf);
    expect([...index.keys()]).toEqual(takes.map(([name]) => name));
    for (const [name, bytes] of takes) {
      const [at, n] = index.get(name)!;
      expect(new Uint8Array(buf, at, n), name).toEqual(bytes);
    }
  });

  it("is refused when it is cut short, longer than its index says, no pack, or names a recording twice", () => {
    const buf = madePack(takes),
      longer = new Uint8Array(buf.byteLength + 1);
    longer.set(new Uint8Array(buf));
    for (const bad of [buf.slice(0, -1), buf.slice(0, 40), longer.buffer, new ArrayBuffer(4), new ArrayBuffer(64)])
      expect(() => readPack(bad)).toThrow(/not a whole pack/);
    expect(() => readPack(madePack([takes[0], takes[0]]))).toThrow(/twice/);
  });

  it("holds the sets the licence covers and no other", () => {
    expect(Object.values(PACKS).flat().sort()).toEqual(["gravel-kirk", "leafpath-kirk", "twig", "wood-kirk"]);
    expect(packTakes("steps").length).toBeGreaterThan(Math.max(...Object.values(STEP_COUNT)));
    expect(packOf("steps/mud-owlish-1")).toBeUndefined();
    expect(packOf("guns/glock-1")).toBeUndefined();
  });
});
