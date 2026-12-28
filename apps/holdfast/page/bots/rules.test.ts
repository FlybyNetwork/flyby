import { expect, it } from "vitest";
import type { Solid } from "./mind.ts";
import { Dock, Path } from "./rules.ts";

/** A wall across the way, 1.3 m high and 10 cm through, from 2 m ahead. */
const wall = {
  low: { x: 200, y: -300, z: 0 },
  high: { x: 210, y: 300, z: 130 },
  body: true,
  line: true,
} as unknown as Solid;
const at = (x: number, z: number) => ({ x, y: 0, z });

it("a climb that leans into the wall goes straight up and then across", () => {
  const dock = new Dock([wall]),
    path = new Path(dock, at(170, 0));
  // The body leans in before the feet are over it.
  const way = [
    at(171, 5),
    at(176, 30),
    at(185, 70),
    at(200, 110),
    at(215, 130),
    at(230, 100),
    at(245, 20),
    at(250, 0),
  ];
  const told = [path.sent];
  way.forEach((p, i) => {
    path.walked(p, i === way.length - 1);
    expect(path.lost).toBe(0);
    if (i % 3 === 2) told.push(...path.take());
  });
  told.push(...path.take());
  expect(told.at(-1)).toEqual(at(250, 0));
  for (let i = 1; i < told.length; i++) expect(dock.passes(told[i - 1], told[i]), `corner ${i}`).toBe(true);
});

it("whoever is inside a wall and goes no higher is lost", () => {
  const path = new Path(new Dock([wall]), at(170, 0));
  path.walked(at(190, 0), true);
  path.walked(at(195, 0), true);
  expect([path.lost, path.last]).toEqual([2, at(170, 0)]);
  path.walked(at(165, 0), true);
  expect(path.lost).toBe(0);
});
