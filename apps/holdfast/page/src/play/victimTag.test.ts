import * as THREE from "three/webgpu";
import { describe, expect, it } from "vitest";
import { gunHides } from "./victimTag.ts";

const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 500);
camera.position.set(0, 1.65, 0);
const look = (pitch: number) => {
  camera.rotation.x = pitch;
  camera.updateMatrixWorld();
};
const AIMED = [0, -0.075, -0.75],
  HIP = [0.14, -0.12, -0.75];
const gun = ([x, y, z]: number[]) => new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorld);
const tagOf = (top: number[]) => new THREE.Vector3(top[0], top[1] + 0.05, top[2]).project(camera);
const step = (h: ReturnType<typeof gunHides>, held: number[], at: number[], top: number[]) =>
  h.step(camera, gun(held), tagOf(top), at, top);

describe('the "You" tag and the killer\'s gun', () => {
  it("goes when the body has fallen behind the aimed gun, close", () => {
    look(0);
    expect(step(gunHides(), AIMED, [0, 0, -2], [0.1, 0.25, -3.4])).toBe(true);
  });
  it("stays over a body standing close or far down the sights, and over one the hip gun is clear of", () => {
    look(0);
    for (const d of [1.6, 4, 12, 40]) expect(step(gunHides(), AIMED, [0, 0, -d], [0, 1.8, -d]), `${d} m`).toBe(false);
    look(-0.3);
    expect(step(gunHides(), HIP, [-0.6, 0, -2.5], [-0.9, 0.25, -3.6])).toBe(false);
  });
  it("does not flicker as the gun shakes over the edge of the body", () => {
    look(0);
    const h = gunHides();
    let turns = 0,
      was = false;
    for (let i = 0; i < 240; i++) {
      // Falling through the gun's edge over 4 s while the gun shakes 2 mm.
      const y = 1.8 - 1.5 * (i / 240),
        now = step(
          h,
          [0.002 * Math.sin(i * 2.1), AIMED[1] + 0.002 * Math.cos(i * 1.7), AIMED[2]],
          [0, 0, -2.5],
          [0, y, -2.5 - (1.8 - y) * 0.6],
        );
      if (now !== was) turns++;
      was = now;
    }
    expect([turns, was]).toEqual([1, true]);
  });
});
