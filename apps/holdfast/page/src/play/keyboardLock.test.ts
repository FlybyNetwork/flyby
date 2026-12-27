import { describe, expect, it, vi } from "vitest";
import { canLockKeys, ctrlBindWarning, fullScreenKeys, lockedKeys } from "./keyboardLock.ts";

const lockable = (lock = vi.fn((_keys: string[]) => Promise.resolve()), extra: object = {}) =>
  ({ keyboard: { lock, unlock: vi.fn() }, ...extra }) as unknown as Navigator & {
    keyboard: { lock: typeof lock; unlock: ReturnType<typeof vi.fn> };
  };
const page = () => Object.assign(new EventTarget(), { fullscreenElement: null as unknown }) as unknown as Document;
const change = (doc: Document, full: boolean) => {
  (doc as { fullscreenElement: unknown }).fullscreenElement = full ? {} : null;
  doc.dispatchEvent(new Event("fullscreenchange"));
};
const settle = () => new Promise((r) => setTimeout(r));
const NO_CTRL = { crouch: "KeyC" },
  CTRL = { crouch: "ControlLeft" };
const BASE = ["Escape", "KeyW", "KeyT", "KeyN"];

describe("the keyboard lock in full screen", () => {
  it("locks Escape and the Ctrl tab keys as full screen is asked for, and unlocks on leaving it", async () => {
    const nav = lockable(),
      doc = page(),
      keys = fullScreenKeys(doc, nav);
    expect(nav.keyboard.lock).not.toHaveBeenCalled();
    keys.ask(NO_CTRL);
    change(doc, true);
    expect(nav.keyboard.lock).toHaveBeenCalledWith(BASE);
    expect(nav.keyboard.unlock).not.toHaveBeenCalled();
    await settle();
    expect(keys.held()).toBe(true);
    change(doc, false);
    expect(nav.keyboard.unlock).toHaveBeenCalledTimes(1);
    expect(keys.held()).toBe(false);
  });

  it("locks Tab and F4 too only while a Ctrl key is bound (Ctrl+Tab, Ctrl+F4); without, Alt+Tab stays the system's", () => {
    expect(lockedKeys(NO_CTRL)).toEqual(BASE);
    expect(lockedKeys(CTRL)).toEqual([...BASE, "Tab", "F4"]);
    expect(lockedKeys({ crouch: "KeyC", walk: "ControlRight" })).toContain("Tab");
  });

  it("locks again when the binds change in full screen, and not when the keys are the same, out of full screen or before a lock", async () => {
    const nav = lockable(),
      doc = page(),
      keys = fullScreenKeys(doc, nav);
    keys.binds(CTRL);
    expect(nav.keyboard.lock).not.toHaveBeenCalled();
    keys.ask(NO_CTRL);
    change(doc, true);
    await settle();
    keys.binds({ crouch: "KeyX" });
    expect(nav.keyboard.lock).toHaveBeenCalledTimes(1);
    keys.binds(CTRL);
    expect(nav.keyboard.lock).toHaveBeenLastCalledWith([...BASE, "Tab", "F4"]);
    keys.binds(NO_CTRL);
    expect(nav.keyboard.lock).toHaveBeenLastCalledWith(BASE);
    expect(nav.keyboard.lock).toHaveBeenCalledTimes(3);
    change(doc, false);
    keys.binds(CTRL);
    expect(nav.keyboard.lock).toHaveBeenCalledTimes(3);
  });

  it("a refused lock is let pass: nothing is held and the game goes on as in a browser without one", async () => {
    const nav = lockable(vi.fn(() => Promise.reject(new DOMException("no", "NotAllowedError")))),
      doc = page(),
      told = vi.fn(),
      keys = fullScreenKeys(doc, nav, told);
    keys.ask(NO_CTRL);
    change(doc, true);
    await settle();
    expect(nav.keyboard.lock).toHaveBeenCalledTimes(1);
    expect([keys.held(), keys.worked(), told.mock.calls.length]).toEqual([false, false, 0]);
  });

  it("says it worked only once a lock has held in full screen, and keeps saying so after leaving", async () => {
    const nav = lockable(),
      doc = page(),
      told = vi.fn(),
      keys = fullScreenKeys(doc, nav, told);
    expect(keys.worked()).toBe(false);
    keys.ask(NO_CTRL);
    await settle();
    expect([keys.worked(), told.mock.calls.length]).toEqual([false, 1]);
    change(doc, true);
    expect(keys.worked()).toBe(true);
    change(doc, false);
    expect([keys.worked(), keys.held()]).toEqual([true, false]);
  });

  it("does nothing in a browser without navigator.keyboard.lock (Firefox, Safari)", () => {
    for (const nav of [{}, { keyboard: {} }, { keyboard: { getLayoutMap() {} } }] as unknown as Navigator[]) {
      const doc = page(),
        keys = fullScreenKeys(doc, nav);
      expect(() => {
        keys.ask(CTRL);
        change(doc, true);
        keys.binds(NO_CTRL);
        change(doc, false);
      }).not.toThrow();
      expect([canLockKeys(nav), keys.held(), keys.worked()]).toEqual([false, false, false]);
    }
    expect(canLockKeys(lockable())).toBe(true);
  });
});

describe("binding a Ctrl key", () => {
  it("warns where the browser cannot keep Ctrl+W from closing the tab, and where it can only in full screen; only for Ctrl", () => {
    const none = {} as Navigator;
    expect(ctrlBindWarning(NO_CTRL, CTRL, none)).toMatch(
      /Ctrl\+W closing the tab.*Chrome or Edge, or pick another key/,
    );
    expect(ctrlBindWarning(NO_CTRL, { crouch: "ControlRight" }, none)).not.toBeNull();
    expect(ctrlBindWarning(NO_CTRL, CTRL, lockable())).toMatch(/in a window: play in full screen/);
    expect([
      ctrlBindWarning(NO_CTRL, { crouch: "KeyX" }, none),
      ctrlBindWarning(NO_CTRL, { crouch: "KeyX" }, lockable()),
    ]).toEqual([null, null]);
  });

  it("warns when a swap moves another action onto Ctrl, and not for a rebind that leaves an old Ctrl bind where it was", () => {
    const none = {} as Navigator;
    expect(
      ctrlBindWarning({ crouch: "ControlLeft", jump: "Space" }, { crouch: "Space", jump: "ControlLeft" }, none),
    ).toMatch(/Ctrl\+W/);
    expect(
      ctrlBindWarning({ crouch: "ControlLeft", jump: "Space" }, { crouch: "ControlLeft", jump: "KeyJ" }, none),
    ).toBeNull();
  });

  it("on a Mac speaks of Ctrl+Tab, not Ctrl+W (Cmd closes tabs there), and sends nobody to another browser", () => {
    const mac = { platform: "MacIntel" } as Navigator,
      macChrome = lockable(undefined, { userAgentData: { platform: "macOS" } });
    const plain = ctrlBindWarning(NO_CTRL, CTRL, mac)!,
      locked = ctrlBindWarning(NO_CTRL, CTRL, macChrome)!;
    expect(locked).toMatch(/Ctrl\+Tab still switches browser tabs in a window: play in full screen/);
    expect(plain).toMatch(/Tab switches browser tabs/);
    for (const w of [plain, locked]) expect(w).not.toMatch(/Ctrl\+W|Chrome or Edge/);
    expect(ctrlBindWarning(NO_CTRL, CTRL, { platform: "Win32" } as Navigator)).toMatch(/Ctrl\+W/);
  });
});
