import { describe, expect, it } from "vitest";
import { asksFull, BACK_TO_FULL, fullScreenPush, fullWanted, TO_FULL } from "./fullScreenPush.ts";
import { DEFAULT_BINDS } from "../core/settings.ts";

const page = () => {
  const doc = Object.assign(new EventTarget(), {
    fullscreenElement: null as unknown,
    fullscreenEnabled: true,
    pointerLockElement: null as unknown,
    documentElement: { requestFullscreen: () => Promise.resolve() },
    createElement: () => ({ id: "", textContent: "", style: { cssText: "", display: "" } }),
  });
  const full = (on: boolean) => {
    doc.fullscreenElement = on ? {} : null;
    doc.dispatchEvent(new Event("fullscreenchange"));
  };
  return {
    doc: doc as unknown as Document & {
      fullscreenElement: unknown;
      fullscreenEnabled: boolean;
      pointerLockElement: unknown;
    },
    full,
  };
};
const key = (code: string, o: { repeat?: boolean; altKey?: boolean; metaKey?: boolean; target?: object } = {}) => {
  const { target, ...flags } = o;
  const e = Object.assign(new Event("keydown", { cancelable: true }), {
    code,
    repeat: false,
    altKey: false,
    metaKey: false,
    ...flags,
  });
  if (target) Object.defineProperty(e, "target", { value: target });
  return e;
};
const press = (target: object) => {
  const e = new Event("mousedown", { cancelable: true });
  Object.defineProperty(e, "target", { value: target });
  return e;
};

/** The prompt on a page whose play listens after it on the same window, as playMode's handlers do. */
const rig = (refuse = false) => {
  const { doc, full } = page(),
    win = new EventTarget(),
    canvas = new EventTarget();
  const s = { on: true, inPlay: true, asks: 0, played: [] as string[] };
  const p = fullScreenPush(doc, win, canvas, {
    wanted: () => fullWanted(doc, s.on),
    inPlay: () => s.inPlay,
    playKey: (code) => asksFull(DEFAULT_BINDS, code),
    ask: () => {
      s.asks++;
      return refuse ? Promise.reject(new Error("refused")) : Promise.resolve();
    },
  });
  win.addEventListener("keydown", (e) => s.played.push((e as KeyboardEvent).code));
  win.addEventListener("mousedown", () => s.played.push("mouse"));
  return { doc, full, win, canvas, p, s };
};

describe("pushing play into full screen", () => {
  it("asks only while wanted: the setting on, the page able to, not full screen already", () => {
    const { doc, full } = page();
    expect([fullWanted(doc, true), fullWanted(doc, false)]).toEqual([true, false]);
    full(true);
    expect(fullWanted(doc, true)).toBe(false);
    full(false);
    doc.fullscreenEnabled = false;
    expect(fullWanted(doc, true)).toBe(false);
    (doc as { documentElement: unknown }).documentElement = {};
    doc.fullscreenEnabled = true;
    expect(fullWanted(doc, true), "no full screen in this browser (an iPhone)").toBe(false);
  });

  it("shows the prompt in play out of full screen; the next press of play asks and does nothing else, and leaving brings it back", async () => {
    const { full, win, canvas, p, s } = rig();
    p.sync();
    expect([p.up, p.el.style.display, p.el.textContent]).toEqual([true, "block", TO_FULL]);
    expect(TO_FULL + BACK_TO_FULL, "no key named: every key has a use in play").not.toMatch(/press/i);
    win.dispatchEvent(key("Escape"));
    expect([s.asks, s.played], "Esc is the menu key and never asks").toEqual([0, ["Escape"]]);
    const f = key(DEFAULT_BINDS.reload);
    win.dispatchEvent(f);
    win.dispatchEvent(press(canvas));
    expect(
      [s.asks, s.played, f.defaultPrevented],
      "one request at a time, and the click is the prompt's too: no reload, no shot",
    ).toEqual([1, ["Escape"], true]);
    await Promise.resolve();
    win.dispatchEvent(press(canvas));
    expect(s.asks).toBe(2);
    full(true);
    p.sync();
    expect([p.up, p.el.style.display]).toEqual([false, "none"]);
    win.dispatchEvent(key("KeyW"));
    win.dispatchEvent(press(canvas));
    expect([s.asks, s.played], "in full screen play has every press").toEqual([2, ["Escape", "KeyW", "mouse"]]);
    full(false);
    p.sync();
    expect([p.up, p.el.textContent]).toEqual([true, BACK_TO_FULL]);
    await Promise.resolve();
    win.dispatchEvent(key("KeyW"));
    expect(s.asks).toBe(3);
    s.on = false;
    p.sync();
    expect([p.up, p.el.style.display]).toEqual([false, "none"]);
    win.dispatchEvent(key("KeyW"));
    expect(s.asks).toBe(3);
  });

  it("a screen, the menu or the note box opening asks nothing, even before the next frame hides the prompt", () => {
    const { win, canvas, p, s } = rig();
    p.sync();
    s.inPlay = false;
    win.dispatchEvent(key("KeyW"));
    win.dispatchEvent(press(canvas));
    expect([s.asks, s.played]).toEqual([0, ["KeyW", "mouse"]]);
  });

  it("only keys of play ask: no modifier alone, no Alt or Cmd chord, no key typed into a box, no unbound key", () => {
    const { win, p, s } = rig();
    p.sync();
    for (const c of ["MetaLeft", "AltLeft", "ControlLeft", "ShiftLeft"]) win.dispatchEvent(key(c));
    win.dispatchEvent(key("Tab", { altKey: true }));
    win.dispatchEvent(key("Tab", { metaKey: true }));
    win.dispatchEvent(key("KeyW", { target: { tagName: "TEXTAREA" } }));
    win.dispatchEvent(key("F13"));
    expect(s.asks).toBe(0);
    win.dispatchEvent(key("KeyW"));
    win.dispatchEvent(key("KeyW", { repeat: true }));
    expect(
      [s.asks, s.played.filter((c) => c === "KeyW").length],
      "a held key asks once and stays the prompt's (the one W play saw was typed into the box)",
    ).toEqual([1, 1]);
  });

  it("a browser that refuses full screen ends the prompt, so play keeps its input", async () => {
    const { win, p, s } = rig(true);
    p.sync();
    win.dispatchEvent(key("KeyW"));
    await Promise.resolve();
    await Promise.resolve();
    p.sync();
    win.dispatchEvent(key("KeyW"));
    expect([p.up, s.asks, s.played]).toEqual([false, 1, ["KeyW"]]);
  });

  it("a refusal while a request is pending, or with full screen won meanwhile, does not end the prompt", async () => {
    const { doc } = page(),
      win = new EventTarget(),
      s = { asks: 0 };
    const pend: { fail: (e: unknown) => void }[] = [];
    const p2 = fullScreenPush(doc, win, new EventTarget(), {
      wanted: () => true,
      inPlay: () => true,
      playKey: () => true,
      ask: () => {
        s.asks++;
        return new Promise((_, rej) => pend.push({ fail: rej }));
      },
    });
    win.dispatchEvent(key("KeyW"));
    win.dispatchEvent(key("KeyS"));
    expect(s.asks, "one request at a time").toBe(1);
    (doc as { fullscreenElement: unknown }).fullscreenElement = {};
    pend[0].fail(new Error("superseded"));
    await Promise.resolve();
    await Promise.resolve();
    (doc as { fullscreenElement: unknown }).fullscreenElement = null;
    p2.sync();
    expect(p2.up, "refused but full screen followed: still asks").toBe(true);
  });

  it("Enter that rejoins and the note key ask nothing", () => {
    const { win, p, s } = rig();
    p.sync();
    for (const c of ["Enter", "NumpadEnter"]) win.dispatchEvent(key(c));
    expect([s.asks, s.played]).toEqual([0, ["Enter", "NumpadEnter"]]);
    expect(asksFull(DEFAULT_BINDS, "KeyW")).toBe(true);
  });
});
