import { describe, expect, it } from "vitest";
import { EYE } from "../sim/numbers.ts";
import { PITCH_STEP } from "../sim/input.ts";
import { DEFAULT_BINDS, keysOf, second } from "../core/settings.ts";
import type { Stance } from "../sim/types.ts";
import {
  aim,
  altKept,
  keepNav,
  CmdHeld,
  metaRelease,
  wheelBinds,
  navKept,
  boundPress,
  ctrlKept,
  boundRelease,
  browserKept,
  scoreboardHeld,
  carriedStance,
  FlagHeld,
  keptFromBrowser,
  wheelKept,
  reticleKey,
  sightWheelMode,
  wheelGesture,
  TurnLog,
  freshLife,
  heldModifiers,
  heldStance,
  holdTaps,
  dropPress,
  Trigger,
  keyDown,
  tapMove,
  letGo,
  LOOK_LIMIT,
  surfacedStance,
  swamStance,
  tappedStance,
  type LifeInput,
  type StanceKeys,
  RuledPitch,
} from "./controls.ts";

describe("the look the player set", () => {
  it("after a tick the request moves by what the rules held it off the pitch sent, and only that", () => {
    let r = new RuledPitch();
    r.sent(1, 1.4);
    r.sent(2, 1.4);
    expect(r.tick(1.4, 1, 1.4 + PITCH_STEP / 2), "rounded for the wire: the request kept").toBe(1.4);
    expect(r.tick(1.4, 2, 1.35), "held: the request takes it").toBeCloseTo(1.35, 12);
    // Two ticks sampled before the first is read back (a frame of two ticks, or the backup timer's), each followed as
    // play mode's afterTick does: the recoil the first gave, and a mouse move since, are kept.
    r = new RuledPitch();
    r.sent(1, 0);
    r.sent(2, 0);
    let q = r.tick(0.2, 1, 0) + 0.01;
    q = r.tick(q, 2, 0);
    expect(q, "the mouse move and the first tick's recoil kept").toBeCloseTo(0.21, 12);
    // Gliding, both ticks sent 1.4 and the second stored a glide on from the first: the request at the second's.
    r = new RuledPitch();
    r.sent(1, 1.4);
    r.sent(2, 1.4);
    q = r.tick(1.4, 1, 1.35);
    expect(r.tick(q + 0.02, 2, 1.3), "the second tick's glide, and the mouse move since").toBeCloseTo(1.32, 12);
    // One tick held, the next stood up and taken as sent: the request the mouse's again.
    r = new RuledPitch();
    r.sent(1, 1.4);
    r.sent(2, 1.4);
    expect(r.tick(r.tick(1.4, 1, 1.35), 2, 1.4)).toBeCloseTo(1.4, 12);
  });

  it("placed or respawned with ticks in flight: the view set outright stays, and no glide is owed", () => {
    const r = new RuledPitch();
    let q = -0.8;
    for (let t = 1; t <= 4; t++) r.sent(t, q);
    q = r.tick(q, 1, -0.75);
    // Placed: the view level, and the ticks sent looking down read back with the placing's pitch.
    q = 0;
    r.reset();
    for (let t = 2; t <= 4; t++) q = r.tick(q, t, 0);
    expect(q).toBe(0);
    expect(q - r.owed(1.5), "nothing owed").toBe(0);
  });

  it("a drawn moment moved back mid-glide never steps the view back", () => {
    const r = new RuledPitch();
    r.sent(10, 1.4);
    const q = r.tick(1.4, 10, 1.3),
      drawn: number[] = [];
    for (const m of [9.2, 9.5, 9.8, 6.8, 7.5, 9.9, 10]) drawn.push(q - r.owed(m));
    drawn.forEach((v, i) => i && expect(v, `moment ${i}`).toBeLessThanOrEqual(drawn[i - 1] + 1e-12));
    expect(drawn.at(-1)).toBeCloseTo(1.3, 12);
  });

  it("the glide is drawn over the tick it is made in, not in tick steps", () => {
    const r = new RuledPitch();
    r.sent(10, 1.4);
    const q = r.tick(1.4, 10, 1.35);
    expect(q - r.owed(9), "at the tick before: none of it").toBeCloseTo(1.4, 12);
    expect(q - r.owed(9.5), "half way: half").toBeCloseTo(1.375, 12);
    expect(q - r.owed(10), "at its tick: all").toBeCloseTo(1.35, 12);
  });

  it("the mouse never takes the view farther outside the limits, and always back toward them", () => {
    const up = LOOK_LIMIT;
    expect(aim(up + 0.2, 0.1)).toBe(up + 0.2);
    expect(aim(up + 0.2, -0.1)).toBeCloseTo(up + 0.1, 12);
    expect([aim(0, 2), aim(0, -2)]).toEqual([up, -up]);
  });
});

describe("the recoil turn between ticks", () => {
  it("spreads a tick's turn from the moment of the tick before to its own, and is whole before it and none after", () => {
    const log = new TurnLog();
    log.add(10, 0, 0.004);
    expect(log.owed(9)[1]).toBeCloseTo(0.004, 12);
    expect(log.owed(9.25)[1]).toBeCloseTo(0.003, 12);
    expect(log.owed(10)[1]).toBe(0);
    expect(log.owed(7)[1]).toBeCloseTo(0.004, 12);
    expect(log.owed(12)[1]).toBe(0);
    expect(log.owed(Infinity)).toEqual([0, 0]);
  });
  it("is continuous in the drawn moment through a catch-up: no dip as the drawing reaches the newest pair", () => {
    // A catch-up steps ticks 8 to 10 at once; the drawing then runs on from behind.
    const log = new TurnLog(),
      pitch = 0.05;
    for (const k of [8, 9, 10]) log.add(k, -0.001, 0.004);
    let last = -Infinity;
    for (let m = 7.5; m <= 10.0001; m += 0.01) {
      const view = pitch - log.owed(m)[1];
      expect(view).toBeGreaterThanOrEqual(last - 1e-12);
      if (last > -Infinity) expect(view - last).toBeLessThan(0.004 * 0.011);
      last = view;
    }
    expect(last).toBeCloseTo(pitch, 12);
  });
  it("keeps each tick once and only the last few", () => {
    const log = new TurnLog();
    log.add(5, 0, 0.002);
    log.add(5, 0, 0.003);
    expect(log.owed(4)[1]).toBeCloseTo(0.003, 12);
    log.add(20, 0, 0.001);
    expect(log.owed(0)[1]).toBeCloseTo(0.001, 12);
    log.add(21, 0, 0);
    log.clear();
    expect(log.owed(0)).toEqual([0, 0]);
  });
});

describe("letting go of held keys", () => {
  it("lets go of a person's keys and keeps the ones a script holds", () => {
    const keys = new Set(["KeyW", "ShiftLeft", "KeyD", "Mouse0"]),
      pressed = new Set(["KeyD", "KeyC"]),
      scripted = new Set(["KeyW", "ShiftLeft", "KeyC"]);
    letGo(keys, pressed, new Set(), scripted);
    expect([...keys].sort()).toEqual(["KeyW", "ShiftLeft"]);
    expect([...pressed]).toEqual(["KeyC"]);
  });
});

describe("keys held as Cmd goes down", () => {
  const binds = {
    ...DEFAULT_BINDS,
    forward: "KeyW",
    right: "KeyD",
    crouch: "KeyC",
    ads: "KeyQ",
    jump: "Space",
    walk: "AltLeft",
  };
  const k = (o: Partial<StanceKeys> = {}): StanceKeys => ({ crouch: ["KeyC"], toggleCrouch: false, ...o });
  const none = new Set<string>();
  /** A player's keys through play mode's listeners and its check each frame. `flag` is the event's metaKey: Cmd as it is
   *  after the event. `seen` holds the keys at each event and frame. */
  const player = (mac = true) => {
    const keys = new Set<string>(),
      pressed = new Set<string>(),
      spent = new Set<string>(),
      cmd = new CmdHeld(mac),
      seen: string[][] = [];
    let stance: Stance = "stand",
      flag = false;
    const after = (go: boolean) => {
      if (go) stance = metaRelease(binds, stance, keys, none, k(), false);
      seen.push([...keys].filter((c) => !/^Meta/.test(c)));
    };
    const event = (type: "keydown" | "keyup", code: string, timeStamp: number, repeat = false) => {
      if (type === "keyup") {
        keys.delete(code);
        stance = boundRelease(code, binds, stance, keys, k(), false);
      } else {
        const down = keyDown(keys, pressed, spent, code, repeat);
        if (down === "back") stance = carriedStance(stance, code, k());
        if (down === "press") stance = boundPress(code, binds, stance, k());
      }
      after(cmd.event({ type, code, metaKey: flag, repeat, timeStamp }));
    };
    return {
      keys,
      pressed,
      seen,
      cmd,
      stance: () => stance,
      held: () => seen[seen.length - 1],
      down: (code: string, t: number) => event("keydown", code, t),
      repeat: (code: string, t: number) => event("keydown", code, t, true),
      up: (code: string, t: number) => event("keyup", code, t),
      cmdDown: (t: number, code = "MetaLeft") => {
        flag = true;
        event("keydown", code, t);
      },
      cmdUp: (t: number, code = "MetaLeft", other = false) => {
        flag = other;
        event("keyup", code, t);
      },
      frame: (t: number) => after(cmd.over(t)),
    };
  };
  /** One holding `codes`, their presses taken by an input already. */
  const holding = (codes: string[], mac = true) => {
    const p = player(mac);
    codes.forEach((c, i) => p.down(c, i));
    p.pressed.clear();
    p.seen.length = 0;
    return p;
  };

  it("a brush of Cmd keeps every held key, though only the last one repeats", () => {
    const p = holding(["KeyW", "KeyD"]);
    p.cmdDown(1000);
    p.frame(1016);
    p.repeat("KeyD", 1100);
    p.frame(1249);
    p.cmdUp(1250);
    p.frame(2000);
    p.repeat("KeyD", 2010);
    for (const held of p.seen) expect(held).toEqual(["KeyW", "KeyD"]);
  });
  it("a long hold lets go of them as the time passes, with Cmd still down; the last is back by its repeats once it is up", () => {
    const p = holding(["KeyW", "KeyD"]);
    p.cmdDown(1000);
    p.frame(1250);
    expect(p.held()).toEqual(["KeyW", "KeyD"]);
    p.frame(1251);
    expect(p.held()).toEqual([]);
    p.repeat("KeyD", 1300);
    expect(p.held(), "a repeat under Cmd holds nothing").toEqual([]);
    p.cmdUp(1500);
    p.repeat("KeyD", 1530);
    p.frame(3000);
    expect(p.held()).toEqual(["KeyD"]);
    expect(p.pressed.has("KeyD"), "no new press").toBe(false);
  });
  it("a long hold no frame saw ends as Cmd comes up", () => {
    const p = holding(["KeyW"]);
    p.cmdDown(1000);
    p.cmdUp(1251);
    expect(p.held()).toEqual([]);
  });
  it("jump held through a brush is never seen let go, and is no new press", () => {
    const p = holding(["Space"]);
    p.cmdDown(1000);
    p.repeat("Space", 1050);
    p.frame(1060);
    p.cmdUp(1200);
    p.repeat("Space", 1230);
    p.frame(1240);
    for (const held of p.seen) expect(held).toEqual(["Space"]);
    expect(p.pressed.has("Space")).toBe(false);
  });
  it("a shortcut (Cmd+C) lets go of the held keys at once, and its key is one tap", () => {
    const p = holding(["KeyW", "KeyD"]);
    p.cmdDown(1000);
    p.down("KeyC", 1050);
    expect(p.held()).toEqual([]);
    expect([p.pressed.has("KeyC"), p.stance()]).toEqual([true, "stand"]);
    p.repeat("KeyC", 1080);
    p.cmdUp(1100);
    p.frame(1110);
    expect(p.held()).toEqual([]);
  });
  it("a held crouch stays through a brush and ends with a long hold", () => {
    const p = holding(["KeyC", "KeyW"]);
    expect(p.stance()).toBe("crouch");
    p.cmdDown(1000);
    p.frame(1100);
    p.cmdUp(1200);
    p.frame(1210);
    expect([p.stance(), p.held()]).toEqual(["crouch", ["KeyC", "KeyW"]]);
    p.cmdDown(2000);
    p.frame(2300);
    expect([p.stance(), p.held()]).toEqual(["stand", []]);
  });
  it("off a Mac Cmd (the Windows key) changes nothing", () => {
    const p = holding(["KeyW", "KeyD"], false);
    p.cmdDown(1000);
    p.frame(1400);
    p.down("KeyC", 1500);
    p.frame(1600);
    expect([p.held(), p.stance()]).toEqual([["KeyW", "KeyD", "KeyC"], "crouch"]);
    p.up("KeyC", 1700);
    p.cmdUp(1800);
    expect([p.held(), p.stance()]).toEqual([["KeyW", "KeyD"], "stand"]);
  });
  it("a key's own keyup under Cmd lets go of that key only", () => {
    const p = holding(["KeyW", "KeyD"]);
    p.cmdDown(1000);
    p.up("KeyD", 1100);
    p.cmdUp(1200);
    expect(p.held()).toEqual(["KeyW"]);
  });
  it("with both Cmd keys the time runs from the first down to the last up", () => {
    const p = holding(["KeyW"]);
    p.cmdDown(1000);
    p.cmdDown(1100, "MetaRight");
    p.cmdUp(1200, "MetaLeft", true);
    p.frame(1240);
    expect(p.held()).toEqual(["KeyW"]);
    p.frame(1260);
    expect(p.held()).toEqual([]);
    const q = holding(["KeyW"]);
    q.cmdDown(1000);
    q.cmdDown(1050, "MetaRight");
    q.cmdUp(1100, "MetaLeft", true);
    q.cmdUp(1200, "MetaRight");
    q.frame(2000);
    expect(q.held()).toEqual(["KeyW"]);
  });
  it("after a focus loss a Cmd still down is no brush, and one let go elsewhere is forgotten", () => {
    const p = holding(["KeyW"]);
    p.cmdDown(1000);
    p.cmd.lost();
    p.repeat("KeyW", 1100);
    expect(p.held()).toEqual([]);
    const q = holding([]);
    q.cmdDown(1000);
    q.cmd.lost();
    q.keys.add("KeyW");
    q.frame(5000);
    expect(q.held()).toEqual(["KeyW"]);
  });
  it("a Cmd whose keyup never came ends with the next event that says it is up", () => {
    const p = holding([]);
    p.cmd.event({ type: "keydown", code: "MetaLeft", metaKey: true, repeat: false, timeStamp: 1000 });
    p.down("KeyW", 5000);
    p.frame(6000);
    expect(p.held()).toEqual(["KeyW"]);
  });
  it("lets go of every held key but modifiers, mouse buttons and a script's", () => {
    const keys = new Set([
      "KeyW",
      "KeyQ",
      "Tab",
      "KeyD",
      "ShiftLeft",
      "AltLeft",
      "ControlRight",
      "MetaLeft",
      "Mouse0",
      "Mouse3",
    ]);
    metaRelease(binds, "stand", keys, new Set(["KeyD"]), k(), false);
    expect([...keys]).toEqual(["KeyD", "ShiftLeft", "AltLeft", "ControlRight", "MetaLeft", "Mouse0", "Mouse3"]);
  });
  it("a hold stance ends with its key, in the water with jump held too; a toggled one, or one held on a modifier, stays", () => {
    expect(metaRelease(binds, "crouch", new Set(["Space", "KeyC"]), none, k(), true)).toBe("stand");
    expect(metaRelease(binds, "crouch", new Set(["KeyC"]), none, k({ toggleCrouch: true }), false)).toBe("crouch");
    expect(
      metaRelease(binds, "crouch", new Set(["ControlLeft", "KeyW"]), none, k({ crouch: ["ControlLeft"] }), false),
    ).toBe("crouch");
  });
});

describe("the browser's Alt shortcuts", () => {
  it("with Alt bound to walk, Alt and its chords are kept from the browser; with it unbound they are not", () => {
    const binds = { walk: "AltLeft", right: "KeyD" };
    expect([
      altKept(binds, { altKey: true, code: "KeyD" }),
      altKept(binds, { altKey: false, code: "AltLeft" }),
      altKept(binds, { altKey: false, code: "KeyD" }),
    ]).toEqual([true, true, false]);
    expect(altKept({ walk: "KeyX" }, { altKey: true, code: "KeyD" })).toBe(false);
  });

  it("with a Ctrl key bound, Ctrl and its chords (Ctrl+R, Ctrl+W) are kept in play, not while typing; unbound they are not", () => {
    const binds = { crouch: "ControlLeft", reload: "KeyR" };
    expect([
      ctrlKept(binds, { ctrlKey: true, code: "KeyR" }),
      ctrlKept(binds, { ctrlKey: true, code: "KeyW" }),
      ctrlKept(binds, { code: "ControlRight" }),
      ctrlKept(binds, { ctrlKey: false, code: "KeyR" }),
    ]).toEqual([true, true, true, false]);
    expect(ctrlKept({ crouch: "KeyC" }, { ctrlKey: true, code: "KeyR" })).toBe(false);
    expect(
      ctrlKept(binds, { ctrlKey: true, code: "KeyV", target: { tagName: "INPUT" } as unknown as EventTarget }),
    ).toBe(false);
    expect([
      keptFromBrowser(true, false, binds, { altKey: false, ctrlKey: true, code: "KeyR" }, false),
      keptFromBrowser(true, true, binds, { altKey: false, ctrlKey: true, code: "KeyR" }, false),
    ]).toEqual([true, false]);
  });

  it("with the keys locked and no Ctrl bound, Ctrl+W, Ctrl+T and Ctrl+N are still kept in play; not unlocked, in the menu or typing", () => {
    const binds = { crouch: "KeyC" },
      chord = (code: string) => ({ altKey: false, ctrlKey: true, code });
    expect(["KeyW", "KeyT", "KeyN"].map((c) => keptFromBrowser(true, false, binds, chord(c), true))).toEqual([
      true,
      true,
      true,
    ]);
    expect(["KeyW", "KeyT", "KeyN"].map((c) => keptFromBrowser(true, false, binds, chord(c), false))).toEqual([
      false,
      false,
      false,
    ]);
    expect([
      keptFromBrowser(true, false, binds, chord("KeyR"), true),
      keptFromBrowser(true, true, binds, chord("KeyW"), true),
      keptFromBrowser(false, false, binds, chord("KeyW"), true),
    ]).toEqual([false, false, false]);
    expect(
      keptFromBrowser(
        true,
        false,
        binds,
        { ...chord("KeyW"), target: { tagName: "INPUT" } as unknown as EventTarget },
        true,
      ),
    ).toBe(false);
    expect(keptFromBrowser(true, false, binds, { altKey: false, ctrlKey: false, code: "KeyW" }, true)).toBe(false);
  });

  it("with a Ctrl key bound, a wheel turn with Ctrl is kept from the browser in play (the page would zoom), and not otherwise", () => {
    const ctrl = { crouch: "ControlLeft" },
      none = { crouch: "KeyC" };
    expect(wheelKept(true, false, ctrl, { ctrlKey: true })).toBe(true);
    expect([
      wheelKept(true, false, ctrl, { ctrlKey: false }),
      wheelKept(true, false, none, { ctrlKey: true }),
      wheelKept(true, true, ctrl, { ctrlKey: true }),
      wheelKept(false, false, ctrl, { ctrlKey: true }),
    ]).toEqual([false, false, false, false]);
  });

  it("while a text field has focus (a name) Alt and its chords type: AltGr and Option characters", () => {
    const binds = { walk: "AltLeft" },
      field = (tagName: string, editable = false) =>
        ({ tagName, isContentEditable: editable }) as unknown as EventTarget;
    expect(altKept(binds, { altKey: true, code: "KeyE", target: field("INPUT") })).toBe(false);
    expect(altKept(binds, { altKey: true, code: "Digit2", target: field("TEXTAREA") })).toBe(false);
    expect(altKept(binds, { altKey: false, code: "AltRight", target: field("DIV", true) })).toBe(false);
    expect(altKept(binds, { altKey: true, code: "KeyE", target: field("CANVAS") })).toBe(true);
  });
});

describe("a tap between two inputs", () => {
  it("a click pressed and let go between two ticks is held for the next one, and only those not still held are let go after", () => {
    const keys = new Set(["KeyW"]),
      pressed = new Set(["Mouse0", "KeyW"]);
    expect(holdTaps(keys, pressed)).toEqual(["Mouse0"]);
    expect([...keys].sort()).toEqual(["KeyW", "Mouse0"]);
    expect(pressed.size).toBe(0);
  });
});

describe("the move an input is made from", () => {
  const k: StanceKeys = { crouch: ["KeyC"], toggleCrouch: false };
  const reader = (keys: Set<string>) => () => ({ stance: "stand" as Stance, fire: keys.has("Mouse0") });

  it("a click and a hold-crouch tap between two ticks are read held, crouching, and let go once the tick is made", () => {
    const keys = new Set(["KeyW"]),
      pressed = new Set(["Mouse0", "KeyC"]);
    const taps = tapMove(keys, pressed, k, reader(keys));
    expect(taps.move).toEqual({ stance: "crouch", fire: true });
    expect(taps.done()).toBe(true);
    expect([...keys]).toEqual(["KeyW"]);
  });

  it("an input the server will not take reads the new presses as not made, and leaves them for the next", () => {
    const keys = new Set(["KeyW", "Mouse0"]),
      pressed = new Set(["Mouse0", "KeyC"]);
    const late = tapMove(keys, pressed, k, reader(keys), false);
    expect([late.move, late.done(), [...keys]]).toEqual([{ stance: "stand", fire: false }, true, ["KeyW", "Mouse0"]]);
    const next = tapMove(keys, pressed, k, reader(keys));
    expect([next.move, next.done(), [...keys]]).toEqual([{ stance: "crouch", fire: true }, true, ["KeyW", "Mouse0"]]);
  });

  it("without taps there is no new move and nothing to let go", () => {
    const keys = new Set(["KeyW", "Mouse0"]),
      pressed = new Set(["Mouse0"]);
    const taps = tapMove(keys, pressed, k, reader(keys));
    expect([taps.move, taps.done(), [...keys]]).toEqual([null, false, ["KeyW", "Mouse0"]]);
  });
});

describe("fire as the inputs carry it", () => {
  const TICK_MS = 1000 / 64;
  /** A press at a yaw, made `ticks` in. */
  const at = (yaw: number, ticks = 0) => ({
    yaw,
    pitch: yaw / 10,
    drawn: 100 + yaw,
    held: 98,
    at: 5000 + ticks * TICK_MS,
  });
  const levels = (t: Trigger, held: boolean, n: number, takes = true, busy = false) =>
    Array.from({ length: n }, () => t.next(held, { takes, busy })).map((r) => (r.press ? r.press.yaw : r.fire));

  it("a press goes with the aim it was made at, and the ticks after it with the live aim", () => {
    const t = new Trigger();
    t.press(false, at(1));
    expect(levels(t, true, 3)).toEqual([1, true, true]);
    expect(levels(t, false, 2)).toEqual([false, false]);
  });

  it("let go and pressed again between two inputs: one input let go, then the press with its own aim", () => {
    const t = new Trigger();
    t.press(false, at(1));
    expect(levels(t, true, 2)).toEqual([1, true]);
    t.press(false, at(2));
    expect(levels(t, true, 3)).toEqual([false, 2, true]);
    t.press(false, at(3));
    expect(levels(t, false, 3), "the second press already let go").toEqual([false, 3, false]);
  });

  it("many presses between two inputs leave two at most, and none follows once they are sent", () => {
    const t = new Trigger();
    for (let i = 1; i < 9; i++) t.press(false, at(i));
    expect(levels(t, false, 6)).toEqual([1, false, 2, false, false, false]);
  });

  it("a second fire key pressed while the first is held is no new press", () => {
    const t = new Trigger();
    t.press(false, at(1));
    t.next(true);
    t.press(true, at(2));
    expect(levels(t, true, 2)).toEqual([true, true]);
  });

  it("an input the server will not take carries neither the press nor the letting go before it", () => {
    const t = new Trigger();
    t.press(false, at(1));
    t.next(true);
    t.press(false, at(2));
    expect(levels(t, false, 3, false)).toEqual([false, false, false]);
    expect(levels(t, true, 3)).toEqual([false, 2, true]);
  });

  it("cleared, a press waiting is gone", () => {
    const t = new Trigger();
    t.press(false, at(1));
    t.clear();
    expect(levels(t, false, 2)).toEqual([false, false]);
  });

  it("a press goes out with its whole record", () => {
    const t = new Trigger();
    t.press(false, at(1, 3));
    expect(t.next(true).press).toEqual(at(1, 3));
  });

  it("while the rules hold a press over it keeps its record, until it is let go or no longer held over", () => {
    const t = new Trigger();
    t.press(false, at(1));
    t.next(true);
    expect([
      t.next(true, { kept: true }).press?.yaw,
      t.next(true, { kept: true }).press?.yaw,
      t.next(true).press,
    ]).toEqual([1, 1, null]);
    t.press(false, at(2));
    t.next(true);
    t.next(true);
    expect(t.next(false, { kept: true })).toEqual({ fire: false, press: null });
    expect(t.next(true, { kept: true }).press, "not picked up again").toBe(null);
  });

  it("two presses in one freeze go out as far apart as they were made while the gun may not fire, and at one instant two inputs apart", () => {
    const t = new Trigger();
    t.press(false, at(1));
    t.press(false, at(2, 7.5));
    expect(levels(t, false, 10, true, true)).toEqual([1, false, false, false, false, false, false, false, 2, false]);
    t.press(false, at(3, 60));
    t.press(false, at(4, 60));
    expect(levels(t, false, 3)).toEqual([3, false, 4]);
  });

  it("a press just after a freeze waits for a gun not ready no longer than its distance from the one made in it, and for a ready one not at all", () => {
    const t = new Trigger();
    t.press(false, at(1));
    levels(t, false, 8, false);
    expect(levels(t, false, 1)).toEqual([1]);
    t.press(false, at(2, 9));
    expect(levels(t, false, 10, true, true)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      2,
      false,
    ]);
    t.press(false, at(3, 20));
    expect([...levels(t, false, 1, true, true), ...levels(t, false, 1)]).toEqual([false, 3]);
    const far = new Trigger();
    far.press(false, at(1));
    levels(far, false, 3, false);
    far.next(false);
    levels(far, false, 495);
    far.press(false, at(2, 500));
    expect(levels(far, false, 2), "long after").toEqual([2, false]);
  });

  it("after a press sent on time the next goes on the first input, wherever in their ticks both were made", () => {
    for (let a = 0; a < 1; a += 0.1)
      for (let b = 0; b < 1; b += 0.1) {
        const t = new Trigger();
        t.press(false, at(1, a));
        levels(t, false, 4);
        t.press(false, at(2, 4 + b));
        expect(levels(t, false, 1)).toEqual([2]);
      }
  });

  it("the first press waits for nothing, whatever the gun does", () => {
    const t = new Trigger();
    for (const yaw of [1, 2]) {
      t.press(false, at(yaw));
      expect(levels(t, false, 1, true, true)).toEqual([yaw]);
      t.clear();
      t.next(false);
    }
  });

  it("quick presses made on time to a gun not ready never fall more than an input behind", () => {
    const t = new Trigger(),
      went: number[] = [];
    for (let i = 1, made = 0.3; i < 200; i++) {
      if (made <= i) {
        t.press(false, at(made, made));
        made += 3.1;
      }
      const { press } = t.next(false, { busy: true });
      if (press) went.push(i - press.yaw);
    }
    expect(went.length).toBeGreaterThan(60);
    expect(Math.max(...went)).toBeLessThan(2);
  });

  it("put somewhere else, a tap waiting fires nothing, and a button still held fires at the live aim", () => {
    for (const held of [false, true]) {
      const t = new Trigger(),
        keys = new Set(held ? ["KeyW", "Mouse0"] : ["KeyW"]),
        pressed = new Set(["Mouse0", "KeyR"]);
      t.press(false, at(1));
      dropPress(t, pressed, ["Mouse0", "KeyF"]);
      const taps = tapMove(keys, pressed, { crouch: [], toggleCrouch: false }, () => ({ stance: "stand" as const }));
      expect(keys.has("KeyR"), "other taps kept").toBe(true);
      expect(t.next(keys.has("Mouse0")), `held ${held}`).toEqual({ fire: held, press: null });
      taps.done();
    }
  });

  it("an automatic held down again waits for nothing", () => {
    const t = new Trigger();
    t.press(false, at(1));
    t.press(false, at(2, 20));
    expect([0, 1, 2].map(() => t.next(true, { auto: true })).map((r) => r.press?.yaw ?? r.fire)).toEqual([1, false, 2]);
  });
});

describe("a key going down", () => {
  it("a key still held as the page regains focus is held again by its repeats, and acts as no new press", () => {
    const keys = new Set(["KeyW"]),
      pressed = new Set<string>(),
      spent = new Set<string>();
    letGo(keys, pressed, spent, new Set());
    expect(keyDown(keys, pressed, spent, "KeyW", true)).toBe("back");
    expect(keyDown(keys, pressed, spent, "KeyW", true)).toBe(null);
    expect([...keys, ...pressed]).toEqual(["KeyW"]);
    expect(keyDown(keys, pressed, spent, "KeyC", false)).toBe("press");
    expect([keys.has("KeyC"), pressed.has("KeyC")]).toEqual([true, true]);
  });

  it("a key a life let go is not held again by its repeats, only by a new press", () => {
    const s: LifeInput = {
      keys: new Set(["KeyR", "KeyW"]),
      pressed: new Set(),
      spent: new Set(),
      latched: {},
      stance: "stand",
      yaw: 0,
      pitch: 0,
    };
    freshLife(s, new Set(["KeyW"]), null);
    keyDown(s.keys, s.pressed, s.spent, "KeyR", true);
    expect(s.keys.has("KeyR")).toBe(false);
    expect(keyDown(s.keys, s.pressed, s.spent, "KeyR", false)).toBe("press");
    expect(s.keys.has("KeyR")).toBe(true);
  });

  it("a key a life let go and still held when the page loses focus is held again by its repeats once focus is back", () => {
    const s: LifeInput = {
      keys: new Set(["KeyC"]),
      pressed: new Set(),
      spent: new Set(),
      latched: {},
      stance: "crouch",
      yaw: 0,
      pitch: 0,
    };
    freshLife(s, new Set(), null);
    letGo(s.keys, s.pressed, s.spent, new Set());
    expect(keyDown(s.keys, s.pressed, s.spent, "KeyC", true)).toBe("back");
    expect(s.keys.has("KeyC")).toBe(true);
  });
});

describe("a held key after the page regains focus", () => {
  const hold: StanceKeys = { crouch: ["KeyC"], toggleCrouch: false };
  const binds = { sprint: "ShiftLeft", walk: "AltLeft", crouch: "ControlLeft", forward: "KeyW" };
  const flags = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };

  it("a hold stance key brought back by its repeats puts its stance back; a toggled one does not", () => {
    expect(carriedStance("stand", "KeyC", hold)).toBe("crouch");
    expect(carriedStance("stand", "KeyC", { ...hold, toggleCrouch: true })).toBe("stand");
    expect(carriedStance("stand", "KeyW", hold)).toBe("stand");
  });

  it("a bound modifier is held again from the next event's flags, as macOS never repeats one", () => {
    const keys = new Set(["KeyW"]),
      spent = new Set<string>();
    expect(heldModifiers({ ...flags, shiftKey: true, code: "KeyW" }, binds, keys, spent)).toEqual(["ShiftLeft"]);
    expect([...keys].sort()).toEqual(["KeyW", "ShiftLeft"]);
    expect(heldModifiers({ ...flags, shiftKey: true }, binds, keys, spent)).toEqual([]);
    expect(heldModifiers({ ...flags, ctrlKey: true, altKey: true, metaKey: true }, binds, keys, spent).sort()).toEqual([
      "AltLeft",
      "ControlLeft",
    ]);
  });

  it("a modifier is not held from flags when it is the event's own key, a life let it go, or no action has it", () => {
    expect(heldModifiers({ ...flags, shiftKey: true, code: "ShiftLeft" }, binds, new Set(), new Set())).toEqual([]);
    expect(heldModifiers({ ...flags, shiftKey: true }, binds, new Set(), new Set(["ShiftLeft"]))).toEqual([]);
    expect(heldModifiers({ ...flags, metaKey: true }, binds, new Set(), new Set())).toEqual([]);
  });

  it("Tab and Space are kept from the browser on every press and repeat, but not while typing in a field", () => {
    const at = (code: string, tagName?: string) => ({
      code,
      target: tagName ? ({ tagName } as unknown as EventTarget) : null,
    });
    expect(["Tab", "Space", "KeyW", "F5"].map((c) => browserKept(at(c)))).toEqual([true, true, false, false]);
    expect(["Tab", "Space"].map((c) => browserKept(at(c, "INPUT")))).toEqual([false, false]);
  });

  it("browser keys are kept only once play is ready and with the menu closed: Tab and Alt+Left work while loading or after a failed start", () => {
    const walk = { walk: "AltLeft" },
      tab = { code: "Tab", altKey: false, target: null },
      held = { ...tab, repeat: true },
      back = { code: "ArrowLeft", altKey: true, target: null };
    expect([keptFromBrowser(false, false, walk, tab, false), keptFromBrowser(false, false, walk, back, false)]).toEqual(
      [false, false],
    );
    expect([
      keptFromBrowser(true, false, walk, tab, false),
      keptFromBrowser(true, false, walk, held, false),
      keptFromBrowser(true, false, walk, back, false),
    ]).toEqual([true, true, true]);
    expect(keptFromBrowser(true, true, walk, tab, false)).toBe(false);
    expect(
      keptFromBrowser(
        true,
        false,
        walk,
        { ...tab, code: "Space", target: { tagName: "INPUT" } as unknown as EventTarget },
        false,
      ),
    ).toBe(false);
  });

  const ev = (
    o: Partial<{
      type: string;
      code: string;
      repeat: boolean;
      shiftKey: boolean;
      altKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
      altGraph: boolean;
    }>,
  ) => ({
    type: "mousemove",
    code: "",
    repeat: false,
    isTrusted: true,
    ...flags,
    ...o,
    getModifierState: (k: string) => k === "AltGraph" && !!o.altGraph,
  });

  it("a modifier is held again from flags only once the page has focus: a move before focus waits", () => {
    const f = new FlagHeld(),
      keys = new Set<string>();
    f.lost();
    expect(f.event(ev({ shiftKey: true }), false, binds, keys, new Set()).back).toEqual([]);
    expect(keys.has("ShiftLeft")).toBe(false);
    expect(f.event(ev({ shiftKey: true }), true, binds, keys, new Set()).back).toEqual(["ShiftLeft"]);
  });

  it("back holding right Shift with sprint on left Shift: sprint ends when right Shift is let up", () => {
    const f = new FlagHeld(),
      keys = new Set<string>();
    f.lost();
    f.event(ev({ shiftKey: true }), true, binds, keys, new Set());
    expect(keys.has("ShiftLeft")).toBe(true);
    keys.delete("ShiftRight");
    expect(
      f.event(ev({ type: "keyup", code: "ShiftRight", shiftKey: true }), true, binds, keys, new Set()).gone,
    ).toEqual(["ShiftLeft"]);
    expect(keys.has("ShiftLeft")).toBe(false);
  });

  it("a modifier held by flag is let go by any later event with its flag off; one pressed for real is not", () => {
    const f = new FlagHeld(),
      keys = new Set<string>();
    f.lost();
    f.event(ev({ shiftKey: true, ctrlKey: true }), true, binds, keys, new Set());
    expect(f.event({ ...ev({ ctrlKey: true }), isTrusted: false }, true, binds, keys, new Set()).gone).toEqual([]);
    expect(f.event(ev({ shiftKey: false, ctrlKey: true }), true, binds, keys, new Set()).gone).toEqual(["ShiftLeft"]);
    expect([...keys]).toEqual(["ControlLeft"]);
    f.event(ev({ type: "keydown", code: "ControlLeft", ctrlKey: true }), true, binds, keys, new Set());
    expect(
      f.event(ev({ type: "keyup", code: "ControlRight", ctrlKey: true }), true, binds, keys, new Set()).gone,
    ).toEqual([]);
  });

  it("AltGr held as focus comes back holds neither Alt nor Ctrl", () => {
    const f = new FlagHeld(),
      keys = new Set<string>();
    f.lost();
    expect(f.event(ev({ altKey: true, ctrlKey: true, altGraph: true }), true, binds, keys, new Set()).back).toEqual([]);
    expect(keys.size).toBe(0);
  });
});

describe("a stance key tapped between two inputs", () => {
  const k = (toggleCrouch: boolean) => ({ crouch: ["KeyC"], toggleCrouch });
  it("hold-crouch: a C tap asks for crouch in one input; held keys and toggle crouch are as held", () => {
    expect(tappedStance("stand", ["KeyC"], k(false))).toBe("crouch");
    expect(tappedStance("stand", [], k(false))).toBe("stand");
    expect(tappedStance("stand", ["KeyC"], k(true))).toBe("stand");
  });
});

describe("a held stance with its key up", () => {
  const k = (toggleCrouch: boolean) => ({ crouch: ["KeyC"], toggleCrouch });
  it("stands when the keys are let go: a held crouch does, a toggled one is kept", () => {
    expect(heldStance("crouch", new Set(), k(false))).toBe("stand");
    expect(heldStance("crouch", new Set(["KeyC"]), k(false))).toBe("crouch");
    expect(heldStance("crouch", new Set(), k(true))).toBe("crouch");
  });
});

describe("a life ends or begins", () => {
  const at = (over: Partial<LifeInput> = {}): LifeInput => ({
    keys: new Set(),
    pressed: new Set(),
    spent: new Set(),
    latched: { sprint: false, walk: false, ads: false },
    stance: "stand",
    yaw: 1,
    pitch: -0.4,
    ...over,
  });
  const MOVES = new Set(["KeyW", "KeyA", "KeyS", "KeyD"]);

  it("a stance crouched by toggle stands", () => {
    const s = at({ stance: "crouch" });
    freshLife(s, MOVES, null);
    expect(s.stance).toBe("stand");
  });

  it("toggled aim, sprint and walk are let go", () => {
    const s = at({ latched: { sprint: true, walk: true, ads: true } });
    freshLife(s, MOVES, null);
    expect(Object.values(s.latched).some(Boolean)).toBe(false);
  });

  it("a held trigger, aim button and hold-crouch key act again only when pressed again; the moves stay held", () => {
    const s = at({
      keys: new Set(["Mouse0", "Mouse2", "ControlLeft", "KeyW"]),
      pressed: new Set(["Mouse0", "KeyD"]),
      stance: "crouch",
    });
    freshLife(s, MOVES, null);
    expect([[...s.keys], [...s.pressed], s.stance]).toEqual([["KeyW"], ["KeyD"], "stand"]);
  });

  it("placed with a facing: looks level along it; with none (a death) the view is left where it was", () => {
    const placed = at();
    freshLife(placed, MOVES, 2.5);
    expect([placed.yaw, placed.pitch]).toEqual([2.5, 0]);
    const died = at();
    freshLife(died, MOVES, null);
    expect([died.yaw, died.pitch]).toEqual([1, -0.4]);
  });
});

describe("the stance asked as the body starts to swim", () => {
  it("drops a toggled crouch from land and keeps a held key, so a latch never dives", () => {
    const keys = (toggleCrouch: boolean): StanceKeys => ({ crouch: ["KeyC"], toggleCrouch });
    expect([
      swamStance("crouch", keys(true)),
      swamStance("crouch", keys(false)),
      swamStance("stand", keys(true)),
    ]).toEqual(["stand", "crouch", "stand"]);
  });
  it("gives a held crouch back when jump is let go, so a tap to rise does not end a held dive", () => {
    const keys = (toggleCrouch: boolean): StanceKeys => ({ crouch: ["KeyC"], toggleCrouch });
    const held = (...k: string[]) => new Set(k);
    expect([
      surfacedStance("stand", held("KeyC"), keys(false)),
      surfacedStance("stand", held(), keys(false)),
      surfacedStance("stand", held("KeyC"), keys(true)),
      surfacedStance("crouch", held(), keys(true)),
    ]).toEqual(["crouch", "stand", "stand", "crouch"]);
  });
});

describe("a bound press, from a key or a mouse button alike", () => {
  const k = (b: Record<string, string>, toggleCrouch = false): StanceKeys => ({
    crouch: keysOf(b, "crouch"),
    toggleCrouch,
  });
  it("crouch and jump on a mouse button act on the press, and a held stance stands on its release", () => {
    const b = { ...DEFAULT_BINDS, crouch: "Mouse1", jump: "Mouse3" };
    const press = (code: string, s: Stance, kk = k(b)) => boundPress(code, b, s, kk);
    expect(press("Mouse1", "stand")).toBe("crouch");
    expect(boundRelease("Mouse1", b, "crouch", new Set(), k(b), false)).toBe("stand");
    expect(boundRelease("Mouse1", b, "crouch", new Set(["Mouse1"]), k(b), false)).toBe("crouch");
    expect(press("Mouse3", "crouch")).toBe("stand");
    expect(boundRelease("Mouse3", b, "stand", new Set(["Mouse1"]), k(b), true)).toBe("crouch");
  });
  it("an event with no code is no action's, though an action is unbound", () => {
    const b = { ...DEFAULT_BINDS, crouch: "", scoreboard: "" };
    expect(boundPress("", b, "stand", k(b))).toBe("stand");
    expect(boundRelease("", b, "crouch", new Set(), k(b, true), false)).toBe("crouch");
    expect(scoreboardHeld(new Set([""]), b)).toBe(false);
    expect([
      scoreboardHeld(new Set(["Mouse1"]), { ...b, scoreboard: "Mouse1" }),
      scoreboardHeld(new Set(["Tab"]), DEFAULT_BINDS),
    ]).toEqual([true, true]);
  });
});

describe("the red dot controls in play", () => {
  const play = { ready: true, menuOpen: false, screens: false, firstPerson: true, aim: "aim" as const, reflex: true };
  const B = DEFAULT_BINDS;

  it("gives the wheel to the red dot only while it is looked through", () => {
    expect(sightWheelMode(play)).toBe("reflex");
    expect(
      [{ ready: false }, { menuOpen: true }, { aim: "hip" as const }, { reflex: false }].map((o) =>
        sightWheelMode({ ...play, ...o }),
      ),
    ).toEqual(Array(4).fill("none"));
  });

  it("steps the shape on its binds while a red dot is fitted, aimed or not, and never under the menu", () => {
    expect([
      reticleKey("PageUp", B, play),
      reticleKey("PageDown", B, play),
      reticleKey("PageUp", B, { ...play, aim: "hip" }),
    ]).toEqual([1, -1, 1]);
    expect(
      [{ reflex: false }, { menuOpen: true }, { ready: false }].map((o) => reticleKey("PageUp", B, { ...play, ...o })),
    ).toEqual([0, 0, 0]);
    expect(reticleKey("KeyR", B, play)).toBe(0);
    const moved = { ...B, reticleNext: "KeyK", reticlePrev: "" };
    expect([reticleKey("KeyK", moved, play), reticleKey("PageUp", moved, play), reticleKey("", moved, play)]).toEqual([
      1, 0, 0,
    ]);
    // Bound to mouse buttons, read from the press as Mouse<n> (playMode's mousedown).
    const mouse = { ...B, reticleNext: "Mouse4", reticlePrev: "Mouse3" };
    expect([
      reticleKey("Mouse4", mouse, play),
      reticleKey("Mouse3", mouse, play),
      reticleKey("Mouse0", mouse, play),
      reticleKey("Mouse4", mouse, { ...play, reflex: false }),
    ]).toEqual([1, -1, 0, 0]);
  });
});

describe("mouse side buttons and wheel turns as binds", () => {
  it("keeps a side button from the browser only while a bind holds it", () => {
    const binds = { ...DEFAULT_BINDS, reload: "Mouse3" };
    expect([navKept(3, binds), navKept(4, binds), navKept(3, DEFAULT_BINDS), navKept(1, DEFAULT_BINDS)]).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });
  it("in play neither side button reaches the browser, bound or not; in the menu an unbound one does, unless its press was made in play", () => {
    const t = new EventTarget();
    let play = true;
    keepNav(
      t,
      () => play,
      () => ({ ...DEFAULT_BINDS, reload: "Mouse4" }),
    );
    const fire = (type: string, button: number) => {
      const e = Object.assign(new Event(type, { cancelable: true }), { button });
      t.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect([3, 4].flatMap((b) => [fire("mousedown", b), fire("mouseup", b)])).toEqual([true, true, true, true]);
    expect([0, 1, 2].flatMap((b) => [fire("mousedown", b), fire("mouseup", b)])).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    fire("mousedown", 3);
    play = false;
    expect(fire("mouseup", 3), "pressed in play, let go in the menu").toBe(true);
    expect([fire("mousedown", 3), fire("mouseup", 3), fire("mousedown", 4), fire("mouseup", 4)]).toEqual([
      false,
      false,
      true,
      true,
    ]);
    fire("mousedown", 3);
    play = true;
    expect(fire("mouseup", 3), "pressed in the menu, let go in play").toBe(true);
  });
  it("a wheel turn taps the actions on its way", () => {
    const binds = { ...DEFAULT_BINDS, reload: "WheelDown" };
    expect([wheelBinds("WheelDown", binds), wheelBinds("WheelUp", binds)]).toEqual([
      { taps: true, brightness: false },
      { taps: false, brightness: false },
    ]);
  });
  it("aimed through a red dot, a wheel turn that taps nothing else sets its brightness", () => {
    const b = { ...DEFAULT_BINDS, reload: "WheelDown" };
    expect(
      [wheelBinds("WheelUp", b, "reflex"), wheelBinds("WheelDown", b, "reflex"), wheelBinds("WheelUp", b, "none")].map(
        (w) => w.brightness,
      ),
    ).toEqual([true, false, false]);
  });
});

describe("the wheel in play", () => {
  it("one step a wheel gesture: a sideways swipe, a pinch and a swipe's tail step nothing", () => {
    const g = wheelGesture(),
      t = (deltaY: number, timeStamp: number, o = {}) =>
        g({ deltaY, deltaX: 0, deltaMode: 0, timeStamp, ctrlKey: false, metaKey: false, ...o });
    expect([t(-30, 0), t(-20, 10), t(-10, 30), t(-5, 100)]).toEqual([1, 0, 0, 0]);
    expect(t(40, 300)).toBe(-1);
    expect([t(-4, 500, { deltaX: 30 }), t(-4, 700, { ctrlKey: true }), t(-4, 900, { metaKey: true })]).toEqual([
      null,
      null,
      null,
    ]);
    expect(g({ deltaY: -4, deltaX: 0, deltaMode: 0, timeStamp: 1100, ctrlKey: true, metaKey: false }, true)).toBe(1);
    expect([t(3, 1300, { deltaMode: 1 }), t(3, 1301, { deltaMode: 1 })]).toEqual([-1, -1]);
  });
});
