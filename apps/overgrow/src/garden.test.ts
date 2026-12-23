import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as garden from "./garden.ts";

test("the page's constants are the contract's", () => {
  const rust = ["lib.rs", "garden.rs"]
    .map((file) => readFileSync(new URL(`../contract/src/${file}`, import.meta.url), "utf8"))
    .join("\n");
  for (const name of ["SIDE", "SEATS", "BEAT_MS", "ROUND", "REST", "SEED_MS"] as const) {
    assert.equal(garden[name], Number(rust.match(new RegExp(`const ${name}: \\w+ = (\\d+);`))?.[1]), name);
  }
});
