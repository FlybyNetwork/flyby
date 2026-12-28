import { describe, expect, it } from "vitest";
import { ammoTag, sweeper, type Status } from "./statusHud.ts";

const base: Status = {
  up: true,
  name: "Warden",
  mag: 30,
  ammo: 30,
  spare: 120,
  reloading: 0,
  health: 100,
  armor: 0,
  carrier: 1,
};
function made() {
  const sweep = sweeper();
  return (v: Partial<Status>) => {
    const s = { ...base, ...v };
    return Math.round(sweep(s, ammoTag(s)) * 40) / 40;
  };
}

describe("ammoTag", () => {
  it("names each state of the gun", () => {
    expect(ammoTag(base)).toBe("");
    expect(ammoTag({ ...base, ammo: 8 })).toBe("");
    expect(ammoTag({ ...base, ammo: 7 })).toBe("Low");
    expect(ammoTag({ ...base, ammo: 0 })).toBe("Reload");
    expect(ammoTag({ ...base, ammo: 0, spare: 0 })).toBe("No ammo");
    expect(ammoTag({ ...base, ammo: 0, spare: Infinity })).toBe("Reload");
    expect(ammoTag({ ...base, ammo: 0, spare: NaN }), "spare rounds unknown, as in the killer's view").toBe("");
    expect(ammoTag({ ...base, ammo: 0, reloading: 1 })).toBe("Reloading");
  });
});

describe("sweeper", () => {
  it("sweeps a reload from its first time left, whatever the gun", () => {
    const show = made();
    expect(show({ ammo: 4, reloading: 2.6 })).toBe(0);
    expect(show({ ammo: 4, reloading: 1.3 })).toBe(0.5);
    expect(show({ ammo: 30 })).toBe(0);
    // A second reload is measured on its own.
    expect(show({ reloading: 5 })).toBe(0);
  });

  it("starts empty after a life ends", () => {
    const show = made();
    show({ reloading: 2 });
    show({ up: false });
    expect(show({ reloading: 1 })).toBe(0);
  });
});
