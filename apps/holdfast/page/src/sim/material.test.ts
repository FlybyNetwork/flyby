import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MATERIALS } from "./material.ts";

describe("materials", () => {
  it("are the rules list, by name and in order", () => {
    const rs = readFileSync(new URL("../../rules/src/material.rs", import.meta.url), "utf8");
    const list = /pub const MATERIALS: \[&str; (\d+)\] = \[([^\]]*)\]/.exec(rs);
    expect(list, "material.rs has no MATERIALS list").not.toBeNull();
    const names = [...list![2].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(names).toEqual([...MATERIALS]);
    expect(Number(list![1])).toBe(MATERIALS.length);
  });
});
