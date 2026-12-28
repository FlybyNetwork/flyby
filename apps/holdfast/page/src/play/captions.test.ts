import { describe, expect, it } from "vitest";
import { SOUND_SPEED, Sfx } from "../audio/sfx.ts";
import { MUFFLED, othersStep, type V3 } from "../audio/steps.ts";
import { bearing, CAPTION_FADE_MS, CAPTION_MS, CAPTIONS_AT_ONCE, Captions } from "./captions.ts";

const GUN = { id: "warden", class: "rifle" } as const;
// Ears at the origin looking down -z, as the camera does unturned: +x is the right.
const EAR: V3 = [0, 1.6, 0],
  AHEAD: V3 = [0, 0, -1];
// The sounds' clock, in seconds: `at(s)` reads the captions at s, `now()` once every sound asked for has arrived.
const rig = (on = true) => {
  const sfx = new Sfx(() => {
      throw new Error("no sound in node");
    }),
    c = new Captions();
  let clock = 0;
  c.on = on;
  c.hear(EAR, AHEAD);
  sfx.heardClock = () => clock;
  sfx.heardBy = (h) => c.add(h, clock * 1000);
  const at = (s: number) => {
    clock = s;
    sfx.heardNow();
    return c.lines(clock * 1000).map((l) => `${l.arrow} ${l.text}`);
  };
  return { sfx, c, at, now: () => at(clock + 1) };
};
const away = (to: V3) => Math.hypot(to[0] - EAR[0], to[1] - EAR[1], to[2] - EAR[2]);

describe("sound captions", () => {
  it("bearing: ahead 0, right 90, left -90, behind 180, turning with the view", () => {
    expect(bearing(EAR, AHEAD, [0, 0, -10])).toBeCloseTo(0);
    expect(bearing(EAR, AHEAD, [10, 0, 0])).toBeCloseTo(90);
    expect(bearing(EAR, AHEAD, [-10, 0, 0])).toBeCloseTo(-90);
    expect(Math.abs(bearing(EAR, AHEAD, [0, 0, 10]))).toBeCloseTo(180);
    expect(bearing(EAR, [1, 0, 0], [10, 0, 0])).toBeCloseTo(0);
  });

  it("another's shot is captioned with the way it came from, near or far", () => {
    const { sfx, now } = rig(),
      left: V3 = [-25, 1.5, 0],
      right: V3 = [150, 1.5, 0];
    sfx.shot(GUN, undefined, "seat3", away(left), left);
    sfx.shot(GUN, undefined, "seat4", away(right), right);
    expect(now()).toEqual(["← Gunfire, near", "→ Gunfire, far"]);
  });

  it("a shot behind and ahead points that way, and the arrow turns with the view", () => {
    const { sfx, c, now } = rig(),
      behind: V3 = [0, 1.5, 30];
    sfx.shot(GUN, undefined, "seat3", away(behind), behind);
    expect(now()).toEqual(["↓ Gunfire, near"]);
    c.hear(EAR, [0, 0, 1]);
    expect(now()).toEqual(["↑ Gunfire, near"]);
  });

  it("none for the player's own shot, a shot too far off to be played, or with captions off", () => {
    const { sfx, now } = rig(),
      far: V3 = [5000, 0, 0];
    sfx.shot(GUN, 1);
    sfx.shot(GUN, undefined, "seat3", away(far), far);
    expect(now()).toEqual([]);
    const off = rig(false),
      near: V3 = [10, 1.5, 0];
    off.sfx.shot(GUN, undefined, "seat3", away(near), near);
    expect(off.now()).toEqual([]);
  });

  it("a shot is captioned only where it is clearly heard: about two thirds of its range", () => {
    const captioned = (metres: number) => {
      const { sfx, at } = rig(),
        from: V3 = [metres, 1.6, 0];
      sfx.shot(GUN, undefined, "seat3", metres, from);
      return at(metres / SOUND_SPEED + 0.1).length;
    };
    expect([captioned(445), captioned(465)]).toEqual([1, 0]);
  });

  it("another's footsteps in earshot are captioned, muffled ones as behind cover; out of earshot or the player's own, none", () => {
    const { sfx, now } = rig(),
      step = (at: V3, walled = false) => {
        const heard = othersStep(EAR, at, 0.6, () => (walled ? MUFFLED.cover : null));
        if (heard) sfx.step("grass", 0.6, 0, undefined, heard);
      };
    step([4, 0, 0]);
    step([0, 0, -5], true);
    step([400, 0, 0]);
    sfx.step("grass", 0.6);
    expect(now()).toEqual(["→ Footsteps, near", "↑ Footsteps, near, behind cover"]);
  });

  it("a bullet of another's striking near is captioned; the player's own, or one past the impact sound's reach, is not", () => {
    const { sfx, now } = rig(),
      near: V3 = [-3, 0, 0];
    sfx.impact(away(near), near, undefined, "seat3");
    sfx.impact(away([2, 0, 0]), [2, 0, 0], undefined);
    sfx.impact(away([0, 0, -40]), [0, 0, -40], undefined, "seat3");
    expect(now()).toEqual(["← Bullet impact, near"]);
  });

  it("a repeat from the same place refreshes its caption; a few at once, oldest out; each fades and goes", () => {
    const c = new Captions();
    c.on = true;
    c.hear(EAR, AHEAD);
    const shot = (x: number, at: number) => c.add({ kind: "shot", who: "seat3", from: [x, 0, 0], level: 1 }, at);
    shot(10, 0);
    shot(11, 100);
    expect(c.lines(100)).toHaveLength(1);
    for (let i = 0; i < CAPTIONS_AT_ONCE + 2; i++) shot(-20 * (i + 1), 200);
    expect(c.lines(200)).toHaveLength(CAPTIONS_AT_ONCE);
    expect(c.lines(200 + CAPTION_MS - CAPTION_FADE_MS / 2)[0].alpha).toBeCloseTo(0.5);
    expect(c.lines(200 + CAPTION_MS)).toEqual([]);
  });

  it("a shot or an impact is captioned when its sound arrives, never before; a shot heard at once, at once", () => {
    const { sfx, at } = rig(),
      far: V3 = [250, 1.5, 0],
      hit: V3 = [-20, 0, 0],
      arrives = away(far) / SOUND_SPEED;
    sfx.shot(GUN, undefined, "seat3", away(far), far);
    sfx.impact(away(hit), hit, undefined, "seat4");
    expect(at(0)).toEqual([]);
    expect(at(away(hit) / SOUND_SPEED + 0.001)).toEqual(["← Bullet impact, far"]);
    const gunfire = (s: number) => at(s).filter((l) => l.includes("Gunfire"));
    expect(gunfire(arrives - 0.01)).toEqual([]);
    expect(gunfire(arrives + 0.01)).toEqual(["→ Gunfire, far"]);
    const now = rig();
    now.sfx.shot(GUN, undefined, "seat3", away(far), far, false);
    expect(now.at(0)).toEqual(["→ Gunfire, far"]);
  });

  it("a sound the death cam's cut silences before it starts is never captioned; one already sounding is", () => {
    const { sfx, at } = rig(),
      near: V3 = [10, 1.5, 0],
      far: V3 = [-600, 1.5, 0];
    sfx.shot(GUN, undefined, "seat3", away(near), near);
    sfx.shot(GUN, undefined, "seat4", away(far), far);
    at(0.5);
    sfx.hush();
    expect(at(2)).toEqual(["→ Gunfire, near"]);
  });

  it("none for the player's own seat replayed in the death cam; none at all once turned off or cut", () => {
    const { sfx, c, now } = rig(),
      near: V3 = [10, 1.5, 0];
    c.self = "seat2";
    sfx.shot(GUN, undefined, "seat2", away(near), near);
    sfx.impact(away(near), near, undefined, "seat2");
    expect(now()).toEqual([]);
    sfx.shot(GUN, undefined, "seat3", away(near), near);
    expect(now()).toHaveLength(1);
    c.clear();
    expect(now()).toEqual([]);
    sfx.shot(GUN, undefined, "seat3", away(near), near);
    expect(now()).toHaveLength(1);
    c.on = false;
    c.on = true;
    expect(now()).toEqual([]);
  });

  it("footsteps too faint to be played are not captioned", () => {
    const { sfx, now } = rig();
    sfx.step("grass", 0.6, 0, undefined, { where: [3, 0, 0], left: 0.01, muffled: null });
    expect(now()).toEqual([]);
  });

  it("captions what is said by its words, from nowhere, refreshing the same words", () => {
    const { c, at } = rig(),
      say = (words: string) => c.add({ kind: "area", who: "area", from: [0, 0, 0], level: 1, words }, 0);
    say("Warden: single shot");
    say("Warden: full auto");
    say("Warden: full auto");
    expect(at(0)).toEqual(["! Warden: single shot", "! Warden: full auto"]);
  });
});
