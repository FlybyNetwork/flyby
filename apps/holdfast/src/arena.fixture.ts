import { readFileSync } from "node:fs";
import { plan } from "./plan.ts";

const source = readFileSync(new URL("../contract/src/arena.rs", import.meta.url), "utf8");
export const blocks = plan(source);
export const starts = [...source.slice(source.indexOf("pub const STARTS")).matchAll(/^    at\((-?\d+), (-?\d+), 0\)/gm)]
  .map((found) => ({ x: Number(found[1]), y: Number(found[2]), z: 0 }));
