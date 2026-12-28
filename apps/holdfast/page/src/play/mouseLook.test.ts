import { describe, expect, it, vi } from "vitest";
import { MouseAsk, REFUSED_MS } from "./mouseLook.ts";

describe("lockPointer", () => {
  // A fresh module each time: whether raw movement was refused is the module's to remember.
  const mod = async () => {
    vi.resetModules();
    return import("./mouseLook.ts");
  };

  it("keeps asking for raw movement after a refusal for another reason, and swallows a refused plain lock", async () => {
    const { lockPointer, rawInput } = await mod(),
      asks: unknown[] = [];
    const el = {
      requestPointerLock: (o?: unknown) => {
        asks.push(o);
        return Promise.reject(new DOMException("soon", "SecurityError"));
      },
    } as unknown as Element;
    await expect(lockPointer(el)).resolves.toBeUndefined();
    await lockPointer(el);
    expect(asks).toEqual([{ unadjustedMovement: true }, undefined, { unadjustedMovement: true }, undefined]);
    expect(rawInput()).toBeNull();
  });
});

describe("the mouse as play begins", () => {
  const after = REFUSED_MS + 1;
  it("is asked for once, as play first shows", () => {
    let asks = 0;
    const m = new MouseAsk(() => {
      asks++;
    });
    m.refused(false, false, 0);
    expect(asks).toBe(0);
    for (const t of [100, 200, 5000]) m.refused(true, false, t);
    expect(asks).toBe(1);
  });
  it("is not asked for by a player who has it already", () => {
    let asks = 0;
    new MouseAsk(() => {
      asks++;
    }).refused(true, true, 0);
    expect(asks).toBe(0);
  });
  it("is called refused only once play has gone on without it for a while, and no more once it is held", () => {
    const m = new MouseAsk(() => {});
    expect(m.refused(true, false, 1000)).toBe(false);
    expect(m.refused(true, false, 1000 + REFUSED_MS)).toBe(false);
    expect(m.refused(true, false, 1000 + after)).toBe(true);
    expect(m.refused(true, true, 2000)).toBe(false);
    // The menu opened and closed, and the browser refused it again.
    expect(m.refused(false, false, 9000)).toBe(false);
    expect(m.refused(true, false, 9100)).toBe(false);
    expect(m.refused(true, false, 9000 + after)).toBe(true);
  });
  it("is not called refused behind the loading cover or a screen, however long", () => {
    const m = new MouseAsk(() => {});
    expect(m.refused(false, false, 60_000)).toBe(false);
    expect(m.refused(true, false, 60_100)).toBe(false);
  });
});
