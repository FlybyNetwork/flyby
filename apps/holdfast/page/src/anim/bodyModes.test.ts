import { describe, expect, it } from "vitest";
import { deathClip, hitClip } from "./bodyModes.ts";

describe("impact direction", () => {
  for (const [source, angle, fall] of [
    ["F", 0, "B"],
    ["L", Math.PI / 2, "R"],
    ["B", Math.PI, "F"],
    ["R", -Math.PI / 2, "L"],
  ] as const) {
    for (const stance of ["stand", "crouch"] as const) {
      for (const head of [false, true]) {
        it(`${stance} ${head ? "head" : "body"} from ${source} keeps the reaction separate from the fall`, () => {
          for (const yaw of [0, 2.7, -3.1]) {
            const impact = { head, from: Math.atan2(Math.sin(yaw + angle), Math.cos(yaw + angle)) };
            const death = deathClip(stance, false, impact, yaw);
            const hit = hitClip(stance, impact, yaw);
            const tail = head && stance === "stand" ? "_01" : "";
            expect(death.endsWith("_Medium_" + fall + tail)).toBe(true);
            expect(hit.endsWith("_Medium_" + source)).toBe(true);
          }
        });
      }
    }
  }

  it("falls by the blast clip in the air, and away from its own front when the cause is unknown", () => {
    expect(deathClip("stand", true, { head: true, from: 0 })).toBe("MM_Common_Death_Inair_Explosion_F");
    expect(deathClip("stand", false, undefined, Math.PI)).toBe("MM_Common_Stand_Death_01_MidBody_Medium_F");
    expect(deathClip("crouch", false, { head: false }, -2)).toBe("MM_Common_Crouch_Death_01_MidBody_Medium_F");
  });
});
