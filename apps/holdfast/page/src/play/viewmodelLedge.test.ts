import { describe, expect, it } from "vitest";
import type { Box, Traversing } from "../sim/types.ts";
import { ledgePoint } from "./viewmodelLedge.ts";

const t: Traversing = { x: 0, y: 0, z: 2, dx: 0, dz: -1, height: 1.2, travel: 1, kind: 2, t: 0 };
const wall: Box = { min: [-1, 0, 0], max: [1, 1.2, 1.4] };

describe("viewmodel ledge", () => {
  it("tracks the near lip at the climb height, independent of box order", () => {
    const far: Box = { min: [-1, 0, -1], max: [1, 1.2, 1.1] };
    const low: Box = { min: [-1, 0, 1], max: [1, 0.4, 1.8] };
    const p = ledgePoint(t, [far, low, wall])!;
    expect(p.x).toBeCloseTo(-0.16);
    expect(p.y).toBeCloseTo(1.24);
    expect(p.z).toBeCloseTo(1.28);
    expect(ledgePoint(t, [wall], 0.045)!.z).toBeCloseTo(1.355);
    expect(ledgePoint(t, [wall, far, low])).toEqual(p);
  });
  it("stays on a narrow top", () => {
    expect(ledgePoint(t, [{ min: [-0.02, 0, 1.36], max: [0.02, 1.2, 1.4] }])!.x).toBeCloseTo(0);
  });
  it("keeps the gesture when no surface on the path matches", () => {
    expect(ledgePoint({ ...t, height: 1.5 }, [wall])).toBeNull();
    expect(ledgePoint({ ...t, travel: 0.3 }, [wall])).toBeNull();
    expect(ledgePoint({ ...t, dx: 1, dz: 0 }, [wall])).toBeNull();
  });
});
