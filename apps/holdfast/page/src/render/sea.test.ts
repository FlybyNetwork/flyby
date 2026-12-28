import { expect, test } from "vitest";
import { time, vec2, vec3 } from "three/tsl";
import { swash } from "./sea.ts";
import { drift, frameClock, gust, type N } from "./noise.ts";

const reaches = (root: N, target: N) => {
  let hit = false;
  root.traverse((n: N) => {
    if (n === target) hit = true;
  });
  return hit;
};

test("the shore breath runs on the frame clock, not the wall clock, so stepped captures repeat", () => {
  const s = swash(vec3(1, 2, 3));
  expect(reaches(s, time)).toBe(false);
  expect(reaches(s, frameClock)).toBe(true);
});

test("the wind carries the cloud, grass, leaves and sea on the frame clock, so stepped captures of them repeat", () => {
  for (const n of [drift(12), gust(vec2(1, 2))]) {
    expect(reaches(n, time)).toBe(false);
    expect(reaches(n, frameClock)).toBe(true);
  }
});
