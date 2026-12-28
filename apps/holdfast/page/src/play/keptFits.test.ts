import { describe, expect, it } from "vitest";
import { keptFits, watchedGun } from "./keptFits.ts";

describe("keptFits", () => {
  it("has nothing ready before a load settles, then the fit for those keys without waiting", async () => {
    let settle!: (v: { fit: string }) => void;
    const fits = keptFits(
      () =>
        new Promise<{ fit: string }>((r) => {
          settle = r;
        }),
    );
    const loading = fits.prepare("warden", ["dot"]);
    expect(fits.ready("warden", ["dot"])).toBeUndefined();
    settle({ fit: "warden+dot" });
    await loading;
    expect(fits.ready("warden", ["dot"])).toBe("warden+dot");
    expect(fits.ready("warden", [])).toBeUndefined();
    expect(fits.ready("other", ["dot"])).toBeUndefined();
  });

  it("hands a kept fit over in the same call, one still to load once it has", async () => {
    const fits = keptFits((id, keys) => Promise.resolve({ fit: `${id}+${keys.join()}` })),
      got: string[] = [],
      failed = () => {
        throw new Error("failed");
      };
    await fits.prepare("warden", ["dot"]);
    fits.use("warden", ["dot"], (f) => got.push(f), failed);
    expect(got).toEqual(["warden+dot"]);
    fits.use("warden", [], (f) => got.push(f), failed);
    expect(got).toHaveLength(1);
    await new Promise((r) => setTimeout(r));
    expect(got).toEqual(["warden+dot", "warden+"]);
  });

  it("keeps nothing from a failed load", async () => {
    const fits = keptFits<string>(() => Promise.reject(new Error("missing")));
    await expect(fits.prepare("other", [])).rejects.toThrow("missing");
    expect(fits.ready("other", [])).toBeUndefined();
  });
});

describe("watchedGun", () => {
  const failed = (e: unknown) => {
    throw e;
  };
  it("has the killer's loaded gun in hand in the frame that asks for it", async () => {
    const fits = keptFits((id) => Promise.resolve({ fit: id })),
      hand = watchedGun(fits),
      put: string[] = [];
    await fits.prepare("other", []);
    hand.hold("other", [], (f) => put.push(f), failed);
    expect([put, hand.held()]).toEqual([["other"], true]);
    hand.drop();
    expect(hand.held()).toBe(false);
  });
  it("holds no gun until one still loading is here, and never one asked for before it", async () => {
    const settle = new Map<string, () => void>(),
      put: string[] = [];
    const hand = watchedGun(
      keptFits(
        (id) =>
          new Promise<{ fit: string }>((r) => {
            settle.set(id, () => r({ fit: id }));
          }),
      ),
    );
    hand.hold("warden", [], (f) => put.push(f), failed);
    hand.hold("other", [], (f) => put.push(f), failed);
    settle.get("warden")!();
    await new Promise((r) => setTimeout(r));
    expect([put, hand.held()]).toEqual([[], false]);
    settle.get("other")!();
    await new Promise((r) => setTimeout(r));
    expect([put, hand.held()]).toEqual([["other"], true]);
  });
  it("is not in hand when putting it there fails, which is told once", async () => {
    const fits = keptFits((id) => Promise.resolve({ fit: id })),
      hand = watchedGun(fits),
      told: string[] = [];
    await fits.prepare("warden", []);
    hand.hold(
      "warden",
      [],
      () => {
        throw new Error("broken");
      },
      (e) => told.push(String(e)),
    );
    expect([told, hand.held()]).toEqual([["Error: broken"], false]);
  });
});
