import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { otherShot } from "./otherShot.ts";

const hit = new THREE.Vector3(1, 2, 3);

describe("another's shot as playMode hands it to Range.fire", () => {
  it("a replayed shot leaves no holes, from the killer's gun or from their body", () => {
    expect(otherShot({ hit, arrive: 0.2 }, true, false)).toMatchObject({
      killer: true,
      marks: false,
      streak: hit,
      arrive: 0.2,
    });
    expect(otherShot({ hit: null }, false, false)).toMatchObject({
      killer: false,
      marks: false,
      streak: true,
      line: true,
    });
  });
  it("a live shot leaves its holes", () => {
    expect(otherShot(null, false, true)).toMatchObject({ killer: false, marks: true, streak: undefined, line: true });
    expect(otherShot(null, true, true)).toMatchObject({ killer: false, marks: true, quiet: false, line: true });
  });
});
