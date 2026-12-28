import { expect, it } from "vitest";
import * as P from "./protocol.ts";
import { Others } from "./others.ts";

const other = (generation: number): P.Other => ({
  seat: 3,
  pos: [1, 0, 2],
  yaw: 0,
  pitch: 0,
  stance: 0,
  flags: P.FLAGS.grounded,
  weapon: 0,
  health: 100,
  shots: 0,
  generation,
  eye: 0,
});

it("the players who left are the same array frame after frame until another goes", () => {
  const o = new Others();
  o.apply(10, [other(1)]);
  o.apply(12, [other(2)]);
  const a = o.leftRecently();
  expect(a.map((p) => p.generation)).toEqual([1]);
  o.apply(14, [other(2)]);
  expect(o.leftRecently()).toBe(a);
  o.apply(16, [other(3)]);
  expect(o.leftRecently()).not.toBe(a);
  expect(o.leftRecently().map((p) => p.generation)).toEqual([1, 2]);
});
