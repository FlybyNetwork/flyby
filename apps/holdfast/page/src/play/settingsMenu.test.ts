import { afterEach, describe, expect, it, vi } from "vitest";
import { defaults, SettingsStore } from "../core/settings.ts";
import { keyName, peekWhileHeld, settingsMenu } from "./settingsMenu.ts";
import { WORKS } from "./credits.ts";
import { noteSetup } from "../core/setup.ts";

/** Opens a tab of the settings page by its button. */
const selectTab = (menu: { el: unknown }, tab: string | number): void => {
  const name = typeof tab === "number" ? ["Graphics", "Sound", "Controls", "Keys", "Interface"][tab] : tab;
  const find = (e: any): any =>
    e?.onclick && e.textContent === name ? e : [...(e?.kids ?? e?.children ?? [])].map(find).find(Boolean);
  find(menu.el).onclick();
};

const el = () => {
  const on = new Set<string>();
  return {
    on,
    classList: { add: (c: string) => on.add(c), remove: (c: string) => on.delete(c) },
  } as unknown as Element & { on: Set<string> };
};

describe("a held slider", () => {
  it("steps the menu aside until the release, a cancelled pointer, Escape or the menu closing", () => {
    for (const how of ["pointerup", "pointercancel", "Escape", "close"]) {
      const set = el(),
        row = el(),
        on = new EventTarget();
      const end = peekWhileHeld(set, row, on);
      expect([...set.on, ...row.on]).toEqual(["peek", "held"]);
      on.dispatchEvent(Object.assign(new Event("keydown"), { key: "a" }));
      expect(set.on.has("peek"), how).toBe(true);
      if (how === "Escape") on.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
      else if (how === "close") end();
      else on.dispatchEvent(new Event(how));
      expect([...set.on, ...row.on], how).toEqual([]);
    }
  });
});

describe("which sliders step the menu aside", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("only Field of view and the other picture and HUD-layout sliders; volumes and crosshair sliders keep the menu up", () => {
    page();
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    const menu = settingsMenu(new SettingsStore(null), { canvas: {} as HTMLCanvasElement });
    menu.show("settings");
    const held = (tab: string, label: string) => {
      selectTab(menu, tab);
      const r = [...menu.el.querySelectorAll(".row")].find((x) => x.querySelector("label")?.textContent === label)!;
      expect(r, label).toBeTruthy();
      (r.querySelector("input") as unknown as HTMLInputElement).onpointerdown?.({} as PointerEvent);
      const peeked = menu.el.classList.contains("peek");
      return peeked;
    };
    expect(held("Sound", "Master volume")).toBe(false);
    expect(held("Interface", "Crosshair length")).toBe(false);
    expect(held("Interface", "Kill feed lines")).toBe(false);
    expect(held("Graphics", "Field of view")).toBe(true);
  });
});

describe("the words under the settings", () => {
  afterEach(() => vi.unstubAllGlobals());
  const opened = (store: SettingsStore) => {
    page();
    vi.stubGlobal("innerWidth", 800);
    vi.stubGlobal("innerHeight", 600);
    vi.stubGlobal("navigator", {});
    const menu = settingsMenu(store, { canvas: {} as HTMLCanvasElement });
    menu.show("settings");
    return menu;
  };
  it("have room for the longest on every page from the start, so pointing at a row moves nothing", () => {
    const menu = opened(new SettingsStore(null));
    const tabs = [...menu.el.querySelectorAll("nav button")].map((b) => b.textContent!);
    expect(tabs.length).toBeGreaterThan(3);
    for (const tab of tabs) {
      selectTab(menu, tab);
      const box = menu.el.querySelector(".helpbox")!,
        room = () => [...box.querySelectorAll(".room")].map((r) => r.textContent),
        before = room();
      for (const r of menu.el.querySelectorAll<HTMLElement>(".row")) {
        r.onmouseenter!({} as MouseEvent);
        expect(before, tab).toContain(box.querySelector(".help")!.textContent);
      }
      expect(room()).toEqual(before);
    }
  });
  it("say whether the browser keeps the settings, before the first change", () => {
    const held = new Map<string, string>(),
      shelf = {
        getItem: (k: string) => held.get(k) ?? null,
        setItem: (k: string, v: string) => {
          held.set(k, v);
        },
        removeItem: (k: string) => {
          held.delete(k);
        },
      };
    const refuses = {
      ...shelf,
      setItem: () => {
        throw new DOMException("no", "QuotaExceededError");
      },
    };
    const idle = (s: ConstructorParameters<typeof SettingsStore>[0]) =>
      opened(new SettingsStore(s)).el.querySelector(".help")!.textContent;
    expect(idle(shelf)).toBe(
      "Point at a setting to see what it does. Every change is used at once and kept in this browser.",
    );
    expect(held.size).toBe(0);
    for (const s of [refuses, null])
      expect(idle(s)).toBe(
        "Point at a setting to see what it does. Every change is used at once, but this browser won't save it: it is gone when you close or reload the page.",
      );
    // Room for a small write but not for the settings: known once a change is refused.
    const full = {
        ...shelf,
        setItem: (k: string, v: string) => {
          if (v.length > 9) throw new DOMException("no", "QuotaExceededError");
          held.set(k, v);
        },
      },
      store = new SettingsStore(full);
    expect(store.keeps).toBe(true);
    store.update({ hud: { feedLines: 3 } });
    expect(store.keeps).toBe(false);
  });
});

describe("the kill feed lines row", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("runs from none to the feed's five", () => {
    page();
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    const menu = settingsMenu(new SettingsStore(null), { canvas: {} as HTMLCanvasElement });
    menu.show("settings");
    selectTab(menu, "Interface");
    const r = [...menu.el.querySelectorAll(".row")].find(
        (x) => x.querySelector("label")?.textContent === "Kill feed lines",
      )!,
      track = r.querySelector("input") as unknown as HTMLInputElement;
    expect([track.min, track.max, track.step]).toEqual(["0", "5", "1"]);
  });
});

describe("the key help in play", () => {
  it("shows each fixed key on the Keys tab by its mark, from the keys the game reads", () => {
    expect(
      ["BracketLeft", "BracketRight", "Comma", "Period", "Semicolon", "Quote", "Backslash", "Escape"]
        .map(keyName)
        .join(" "),
    ).toBe("[ ] , . ; ' \\ Esc");
  });
});

/** Just enough of a page for the menu: elements with classes, ids, children, focus and simple selectors. */
class El {
  kids: (El | string)[] = [];
  parent: El | null = null;
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  className = "";
  id = "";
  tabIndex = 0;
  onclick: (() => void) | null = null;
  on: Record<string, (() => void)[]> = {};
  constructor(
    readonly tagName: string,
    private readonly doc: { activeElement: El | null },
  ) {}
  get textContent(): string {
    return this.kids.map((k) => (typeof k === "string" ? k : k.textContent)).join("");
  }
  set textContent(t: string) {
    this.replaceChildren(t);
  }
  classList = {
    add: (c: string) => this.cls(c, true),
    remove: (c: string) => this.cls(c, false),
    toggle: (c: string, on?: boolean) => this.cls(c, on ?? !this.classes().includes(c)),
    contains: (c: string) => this.classes().includes(c),
  };
  private classes() {
    return this.className.split(" ").filter(Boolean);
  }
  private cls(c: string, on: boolean) {
    this.className = [...this.classes().filter((k) => k !== c), ...(on ? [c] : [])].join(" ");
    return on;
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  addEventListener(t: string, f: () => void) {
    (this.on[t] ??= []).push(f);
  }
  removeEventListener() {}
  append(...k: (El | string)[]) {
    for (const n of k) {
      if (typeof n !== "string") {
        n.remove();
        n.parent = this;
      }
      this.kids.push(n);
    }
  }
  prepend(...k: (El | string)[]) {
    const was = this.kids;
    this.kids = [];
    this.append(...k);
    this.kids.push(...was);
  }
  replaceChildren(...k: (El | string)[]) {
    for (const n of this.kids) if (typeof n !== "string") n.parent = null;
    this.kids = [];
    this.append(...k);
  }
  remove() {
    if (this.parent) this.parent.kids = this.parent.kids.filter((k) => k !== this);
    this.parent = null;
  }
  get children() {
    return this.kids.filter((k): k is El => typeof k !== "string");
  }
  get offsetParent() {
    return this.parent;
  }
  contains(n: unknown): boolean {
    return n === this || this.children.some((k) => k.contains(n));
  }
  all(): El[] {
    return this.children.flatMap((k) => [k, ...k.all()]);
  }
  private is(one: string) {
    const [, tag, rest] = /^([a-z0-9]*)(.*)$/.exec(one)!;
    return (
      (!tag || this.tagName === tag) &&
      [...rest.matchAll(/\.([\w-]+)|\[(\w+)="?([^"\]]*)"?\]/g)].every(([, c, k, v]) =>
        c
          ? this.classes().includes(c)
          : (this.attrs[k] ??
              String((this as unknown as Record<string, unknown>)[k === "tabindex" ? "tabIndex" : k])) === v,
      )
    );
  }
  matches(sel: string): boolean {
    return sel.split(",").some((s) => {
      const chain = s.trim().split(/\s+/);
      if (!this.is(chain.pop()!)) return false;
      let at = this.parent;
      for (const c of chain.reverse()) {
        while (at && !at.is(c)) at = at.parent;
        if (!at) return false;
        at = at.parent;
      }
      return true;
    });
  }
  querySelectorAll(sel: string) {
    return this.all().filter((n) => n.matches(sel));
  }
  querySelector(sel: string) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  closest(sel: string): El | null {
    return this.matches(sel) ? this : (this.parent?.closest(sel) ?? null);
  }
  focus() {
    this.doc.activeElement = this;
  }
  blur() {}
  select() {}
  click() {
    this.onclick?.();
    for (const f of this.on.click ?? []) f();
  }
  scrollIntoView() {}
  scrollBy() {}
  scrollTo() {}
}
function page() {
  const doc = { activeElement: null as El | null, pointerLockElement: null, fullscreenElement: null } as Record<
    string,
    unknown
  > & { activeElement: El | null };
  Object.assign(doc, {
    createElement: (t: string) => new El(t, doc),
    head: new El("head", doc),
    body: new El("body", doc),
    documentElement: new El("html", doc),
    getElementById: () => null,
    addEventListener() {},
    exitPointerLock() {},
  });
  const errors: unknown[] = [];
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", El);
  vi.stubGlobal("Node", El);
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible" }));
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no server")));
  vi.stubGlobal("reportError", (e: unknown) => errors.push(e));
  return { doc, errors };
}
const btn = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === text)!;

describe("where the focus goes as the menu redraws", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("stays where the player put it as a typed figure is taken; a change from elsewhere hands a lost one to its row", () => {
    const { doc } = page();
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    const settings = new SettingsStore(null),
      menu = settingsMenu(settings, { canvas: {} as HTMLCanvasElement });
    menu.show("settings");
    const root = menu.el as unknown as El,
      row = root.querySelectorAll(".row").find((r) => r.textContent.startsWith("Render scale"))!;
    const box = row.querySelector(".num") as unknown as El & { value: string; onchange(): void };
    for (const e of [root, ...root.all()])
      for (const f of e.on.focusin ?? []) (f as (e: { target: El }) => void)({ target: box });
    const body = doc.body as El;
    body.focus();
    box.value = "70";
    box.onchange();
    expect(settings.value.video.renderScale).toBe(0.7);
    expect(doc.activeElement === body).toBe(true);
    btn(row as unknown as HTMLElement, "↺").click();
    expect(row.all().some((e) => e === doc.activeElement)).toBe(true);
  });
});

describe("the Credits panel in the menu", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock("./credits");
  });

  it("opens from the menu with every credited work, and Esc or Back returns to the menu on Credits; closing clears it", async () => {
    const { doc } = page();
    const menu = settingsMenu(new SettingsStore(null), { canvas: {} as HTMLCanvasElement });
    menu.show("pause");
    btn(menu.el, "Credits").click();
    expect(menu.el.textContent).toContain("Loading the credits…");
    await vi.waitFor(() => expect(menu.el.querySelector(".credits")).not.toBeNull());
    const list = menu.el.querySelector(".credits")!;
    expect([...list.querySelectorAll("h3")].map((h) => h.textContent)).toEqual([
      ...WORKS.map((w) => w.title),
      "Licences",
    ]);
    expect(doc.activeElement?.textContent).toBe("Back");
    for (const back of [() => menu.escape(true), () => btn(menu.el, "Back").click()]) {
      back();
      expect([menu.page, menu.el.querySelector(".credits"), doc.activeElement?.textContent]).toEqual([
        "pause",
        null,
        "Credits",
      ]);
      expect(menu.el.querySelector("h2")?.textContent).toBe("Menu");
      btn(menu.el, "Credits").click();
      expect(menu.el.querySelector(".credits")).not.toBeNull();
    }
    menu.show(null);
    expect([menu.open, menu.el.style.display]).toEqual([false, "none"]);
    menu.show("pause");
    expect([menu.el.querySelector(".credits"), menu.el.querySelector("h2")?.textContent]).toEqual([null, "Menu"]);
  });

  it("opens straight at Credits over the front door, where Back closes the menu", async () => {
    page();
    let closed = 0;
    const menu = settingsMenu(new SettingsStore(null), {
      onClose: () => {
        closed++;
      },
    });
    menu.credits();
    await vi.waitFor(() => expect(menu.el.querySelector(".credits")).not.toBeNull());
    btn(menu.el, "Back").click();
    expect([menu.open, closed]).toEqual([false, 1]);
  });

  it("says so on the panel and reports a page error when the credits fail to load", async () => {
    const { errors } = page();
    vi.doMock("./credits.ts", () => {
      throw new Error("offline");
    });
    const menu = settingsMenu(new SettingsStore(null), { canvas: {} as HTMLCanvasElement });
    menu.show("pause");
    btn(menu.el, "Credits").click();
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    expect(menu.el.textContent).toContain("The credits could not load.");
    expect(menu.el.querySelector(".credits")).toBeNull();
  });
});

describe("the keyboard lock and Ctrl binds in the menu", () => {
  afterEach(() => vi.unstubAllGlobals());
  const open = (tab: string, store = new SettingsStore(null)) => {
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    const menu = settingsMenu(store, { canvas: {} as HTMLCanvasElement });
    menu.show("settings");
    selectTab(menu, tab);
    return menu;
  };

  it("lists what the start check found in a Your setup line on the Graphics tab, and says when it has not run", () => {
    page();
    const line = (menu: ReturnType<typeof open>) =>
      [...menu.el.querySelectorAll<HTMLElement>(".row")]
        .find((x) => x.querySelector("label")?.textContent === "Your setup")
        ?.querySelector(".val")?.textContent;
    noteSetup(null);
    expect(line(open("Graphics"))).toBe("Not checked yet");
    noteSetup([]);
    expect(line(open("Graphics"))).toBe("Nothing found to fix");
    noteSetup([
      { id: "software", title: "In software.", step: "" },
      { id: "linux", title: "Linux.", step: "" },
    ]);
    expect(line(open("Graphics"))).toBe("Drawing in software · Linux");
    noteSetup(null);
  });

  it("fills in the Your setup line when the start check finishes while the menu is open", () => {
    page();
    noteSetup(null);
    const menu = open("Graphics"),
      line = () =>
        [...menu.el.querySelectorAll<HTMLElement>(".row")]
          .find((x) => x.querySelector("label")?.textContent === "Your setup")
          ?.querySelector(".val")?.textContent;
    expect(line()).toBe("Not checked yet");
    noteSetup([{ id: "linux", title: "Linux.", step: "" }]);
    expect(line()).toBe("Linux");
    noteSetup(null);
  });

  it("asks for the key lock in the full screen click, before full screen, where the browser has it", () => {
    const { doc } = page(),
      order: string[] = [];
    vi.stubGlobal("navigator", {
      keyboard: {
        lock: () => {
          order.push("lock");
          return Promise.resolve();
        },
        unlock() {},
      },
    });
    (doc.documentElement as Record<string, unknown>).requestFullscreen = () => {
      order.push("full screen");
      return Promise.resolve();
    };
    const menu = open("Graphics");
    btn(menu.el, "Full screen").click();
    expect(order).toEqual(["lock", "full screen"]);
  });

  it("Play in full screen: entering play or Resume asks, with the key lock first; off, or already full screen, nothing", () => {
    for (const [on, full] of [
      [true, false],
      [false, false],
      [true, true],
    ] as const) {
      const { doc } = page(),
        order: string[] = [];
      vi.stubGlobal("navigator", {
        keyboard: {
          lock: () => {
            order.push("lock");
            return Promise.resolve();
          },
          unlock() {},
        },
        userActivation: { isActive: true },
      });
      (doc.documentElement as Record<string, unknown>).requestFullscreen = () => {
        order.push("full screen");
        return Promise.resolve();
      };
      doc.fullscreenElement = full ? {} : null;
      const store = new SettingsStore(null);
      store.update({ video: { fullScreen: on } });
      const canvas = {
        requestPointerLock: () => {
          order.push("mouse");
        },
      } as unknown as HTMLCanvasElement;
      const menu = settingsMenu(store, { canvas, fullPush: true });
      menu.pushFull();
      menu.show("pause");
      btn(menu.el, "Resume").click();
      // The menu keeps the mouse as it opens (a drawn cursor); only Resume asks for full screen again, never a page of the menu.
      expect(order, `on ${on}, full ${full}`).toEqual(
        on && !full ? ["lock", "full screen", "mouse", "mouse", "lock", "full screen"] : ["mouse", "mouse"],
      );
      vi.unstubAllGlobals();
    }
    // A browser a script drives (fullPush off): its clicks on the menu ask nothing.
    const { doc } = page(),
      asked: string[] = [];
    vi.stubGlobal("navigator", { keyboard: { lock: () => Promise.resolve(), unlock() {} } });
    (doc.documentElement as Record<string, unknown>).requestFullscreen = () => {
      asked.push("full screen");
      return Promise.resolve();
    };
    const menu = settingsMenu(new SettingsStore(null), { canvas: {} as HTMLCanvasElement });
    expect(menu.pushFull()).toBeNull();
    menu.show("pause");
    btn(menu.el, "Resume").click();
    expect(asked).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("Leave full screen holds: Done does not ask again, and the menu asks once full screen is back", () => {
    const { doc } = page(),
      asked: string[] = [],
      heard: (() => void)[] = [];
    vi.stubGlobal("navigator", {
      keyboard: { lock: () => Promise.resolve(), unlock() {} },
      userActivation: { isActive: true },
    });
    doc.addEventListener = (t: string, f: () => void) => {
      if (t === "fullscreenchange") heard.push(f);
    };
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    (doc.documentElement as Record<string, unknown>).requestFullscreen = () => {
      asked.push("full screen");
      doc.fullscreenElement = {};
      heard.forEach((f) => f());
      return Promise.resolve();
    };
    doc.exitFullscreen = () => {
      doc.fullscreenElement = null;
      heard.forEach((f) => f());
      return Promise.resolve();
    };
    doc.fullscreenElement = {};
    const store = new SettingsStore(null);
    store.update({ video: { fullScreen: true } });
    const menu = settingsMenu(store, { canvas: {} as HTMLCanvasElement, fullPush: true });
    menu.show("settings");
    btn(menu.el, "Leave full screen").click();
    btn(menu.el, "Done").click();
    expect(
      [menu.open, asked, doc.fullscreenElement],
      "left on purpose: the prompt in play asks, not the close",
    ).toEqual([false, [], null]);
    menu.show("pause");
    btn(menu.el, "Resume").click();
    expect(asked).toEqual([]);
    // The prompt's click in play returns; then out again by Esc held, Resume asks as before.
    void menu.pushFull();
    expect([asked, doc.fullscreenElement]).toEqual([["full screen"], {}]);
    doc.fullscreenElement = null;
    menu.show("pause");
    btn(menu.el, "Resume").click();
    expect(asked).toEqual(["full screen", "full screen"]);
    vi.unstubAllGlobals();
  });

  it.each([
    ["a click in the last seconds", { userActivation: { isActive: true } }],
    ["no userActivation", {}],
  ])(
    "a tap of Esc opens and closes the menu and keeps full screen; out of it, Esc never asks, a click on Resume does (%s)",
    (_, nav) => {
      const { doc } = page(),
        asked: string[] = [];
      vi.stubGlobal("navigator", { keyboard: { lock: () => Promise.resolve(), unlock() {} }, ...nav });
      (doc.documentElement as Record<string, unknown>).requestFullscreen = () => {
        asked.push("full screen");
        return Promise.resolve();
      };
      let exits = 0;
      doc.exitFullscreen = () => {
        exits++;
        return Promise.resolve();
      };
      doc.fullscreenElement = {};
      const store = new SettingsStore(null);
      store.update({ video: { fullScreen: true } });
      const menu = settingsMenu(store, { canvas: {} as HTMLCanvasElement, fullPush: true });
      // Keys held in full screen: the tap reaches the game, and full screen stays.
      menu.escape(true);
      expect(menu.page).toBe("pause");
      menu.escape(true);
      expect([menu.open, asked, exits]).toEqual([false, [], 0]);
      // Esc held (or a browser with no key lock): the browser leaves full screen and lets go of the mouse; the menu opens.
      doc.fullscreenElement = null;
      menu.escape(false);
      expect([menu.page, asked]).toEqual(["pause", []]);
      // Esc again resumes, but a key press of Esc is no gesture a browser lets ask; a click on Resume is.
      vi.spyOn(performance, "now").mockReturnValue(1e6);
      menu.escape(true);
      expect([menu.open, asked]).toEqual([false, []]);
      menu.show("pause");
      btn(menu.el, "Resume").click();
      expect([menu.open, asked, exits]).toEqual([false, ["full screen"], 0]);
      vi.restoreAllMocks();
    },
  );

  it("binding Ctrl is taken, with a warning to change browser where it has no key lock and to play in full screen where it has", () => {
    for (const [nav, warned] of [
      [{}, true],
      [{ keyboard: { lock: () => Promise.resolve(), unlock() {} } }, false],
    ] as const) {
      page();
      const downs: ((e: unknown) => void)[] = [];
      vi.stubGlobal("addEventListener", (t: string, f: (e: unknown) => void) => {
        if (t === "keydown") downs.push(f);
      });
      vi.stubGlobal("navigator", nav);
      const menu = open("Keys");
      const crouch = [...menu.el.querySelectorAll<HTMLElement>("button.key")].find((b) => b.textContent === "C")!;
      crouch.onmousedown!({ button: 0 } as MouseEvent);
      for (const f of downs)
        f({ code: "ControlLeft", key: "Control", repeat: false, preventDefault() {}, stopImmediatePropagation() {} });
      const help = menu.el.querySelector(".help")!.textContent!;
      expect(help, JSON.stringify(nav)).toContain("now on Left Ctrl");
      expect(help).toContain(warned ? "can't stop Ctrl+W closing the tab" : "play in full screen");
      vi.unstubAllGlobals();
    }
  });

  it("warns when a rebind puts another action on Ctrl beside one already there, as for binding Ctrl itself", () => {
    page();
    const downs: ((e: unknown) => void)[] = [];
    vi.stubGlobal("addEventListener", (t: string, f: (e: unknown) => void) => {
      if (t === "keydown") downs.push(f);
    });
    vi.stubGlobal("navigator", {});
    const store = new SettingsStore(null),
      d = defaults().controls.binds;
    store.update({ controls: { binds: { ...d, crouch: "ControlLeft" } } });
    const menu = open("Keys", store);
    const reload = [...menu.el.querySelectorAll<HTMLElement>("button.key")].find((b) => b.textContent === "R")!;
    reload.onmousedown!({ button: 0 } as MouseEvent);
    for (const f of downs)
      f({ code: "ControlLeft", key: "Control", repeat: false, preventDefault() {}, stopImmediatePropagation() {} });
    expect([store.value.controls.binds.crouch, store.value.controls.binds.reload]).toEqual([
      "ControlLeft",
      "ControlLeft",
    ]);
    expect(menu.el.querySelector(".help")!.textContent).toContain("can't stop Ctrl+W closing the tab");
  });

  it("promises the Esc behaviour of full screen only once a key lock has held there", async () => {
    for (const [lock, promised] of [
      [() => Promise.resolve(), true],
      [() => Promise.reject(new Error("refused")), false],
    ] as const) {
      const { doc } = page();
      vi.stubGlobal("navigator", { keyboard: { lock, unlock() {} } });
      (doc.documentElement as Record<string, unknown>).requestFullscreen = () => {
        doc.fullscreenElement = {};
        return Promise.resolve();
      };
      const menu = open("Graphics");
      const help = () => {
        const r = [...menu.el.querySelectorAll<HTMLElement>(".row")].find(
          (x) => x.querySelector("label")?.textContent === "Full screen",
        )!;
        r.onmouseenter!({} as MouseEvent);
        return menu.el.querySelector(".help")!.textContent!;
      };
      expect(help()).not.toContain("hold Esc");
      btn(menu.el, "Full screen").click();
      await new Promise((r) => setTimeout(r));
      expect(help().includes("hold Esc to leave full screen"), String(promised)).toBe(promised);
      vi.unstubAllGlobals();
    }
  });

  it("says that a player on the way out has to stay a little longer, and no key takes that away", () => {
    page();
    const downs: ((e: unknown) => void)[] = [];
    vi.stubGlobal("addEventListener", (t: string, f: (e: unknown) => void) => {
      if (t === "keydown") downs.push(f);
    });
    const arrow = () => downs.forEach((f) => f({ key: "ArrowDown", preventDefault() {} }));
    const menu = settingsMenu(new SettingsStore(null), { canvas: {} as HTMLCanvasElement, leave: () => {} });
    menu.show("pause");
    btn(menu.el, "Leave match").click();
    btn(menu.el, "Leave match").click();
    menu.leaving(false);
    expect(menu.el.textContent).toContain("The session hasn't answered yet");
    menu.leaving(true);
    // An answer that is late meanwhile changes nothing for them.
    menu.leaving(false);
    for (const press of [() => {}, () => menu.escape(true), arrow]) {
      press();
      expect(menu.page).toBe("pause");
      expect(menu.el.textContent).toContain("You were hit just now");
      expect(menu.el.querySelector("button")).toBe(null);
    }
  });

  it("resetting the keys in full screen locks again without the keys only a Ctrl bind needs", () => {
    const { doc } = page(),
      locks: string[][] = [];
    vi.stubGlobal("navigator", {
      keyboard: {
        lock: (k: string[]) => {
          locks.push(k);
          return Promise.resolve();
        },
        unlock() {},
      },
    });
    (doc.documentElement as Record<string, unknown>).requestFullscreen = () => {
      doc.fullscreenElement = {};
      return Promise.resolve();
    };
    const store = new SettingsStore(null);
    store.update({ controls: { binds: { ...defaults().controls.binds, crouch: "ControlLeft" } } });
    const menu = open("Graphics", store);
    btn(menu.el, "Full screen").click();
    expect(locks.at(-1)).toContain("Tab");
    selectTab(menu, "Keys");
    btn(menu.el, "Reset keys").click();
    expect(locks.length).toBe(2);
    expect(locks.at(-1)).not.toContain("Tab");
  });
});

describe("the red dot rows", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("set the shape and colour on the Interface tab, and Default puts the default back", () => {
    page();
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    const store = new SettingsStore(null),
      menu = settingsMenu(store, { canvas: {} as HTMLCanvasElement });
    menu.show("settings");
    selectTab(menu, "Interface");
    const reset = btn(menu.el, "Default") as HTMLButtonElement;
    expect(reset.disabled).toBe(true);
    btn(menu.el, "Ring").click();
    btn(menu.el, "Cyan").click();
    expect(store.value.hud.reticle).toEqual({ reticle: "ring", colour: "cyan", brightness: 6 });
    expect(reset.disabled).toBe(false);
    for (const name of ["Dot", "Cross", "Diamond", "Red", "Green", "Cyan"])
      expect(btn(menu.el, name), name).toBeTruthy();
    expect(btn(menu.el, "Amber")).toBeFalsy();
    reset.click();
    expect(store.value.hud.reticle).toEqual(defaults().hud.reticle);
    expect(reset.disabled).toBe(true);
  });
});

describe("the sensitivity rows", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("show a whole figure from 1 to 100 on a straight track, 50 by default, held to the ends when typed, and a way back to 50", () => {
    page();
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    const store = new SettingsStore(null),
      menu = settingsMenu(store, { canvas: {} as HTMLCanvasElement });
    menu.show("settings");
    selectTab(menu, "Controls");
    const rowOf = (label: string) =>
      [...menu.el.querySelectorAll(".row")].find((r) => r.querySelector("label")?.textContent === label)!;
    for (const [label, key] of [
      ["General sensitivity", "hipLook"],
      ["Aimed sensitivity", "aimLook"],
    ] as const) {
      const r = rowOf(label),
        track = r?.querySelector("input") as unknown as HTMLInputElement,
        num = r?.querySelector("input.num") as unknown as HTMLInputElement;
      expect(r, label).toBeTruthy();
      expect([track.min, track.max, track.step, track.value, num.value], label).toEqual(["1", "100", "1", "50", "50"]);
      const type = (text: string) => {
        num.value = text;
        num.onchange!({} as Event);
        return [store.value.controls[key], num.value];
      };
      expect(type("0"), label).toEqual([1, "1"]);
      expect(type("250"), label).toEqual([100, "100"]);
      expect(type("-7"), label).toEqual([1, "1"]);
      expect(type("37.6"), label).toEqual([38, "38"]);
      (r.querySelector("button.back") as unknown as HTMLButtonElement).click();
      expect(store.value.controls[key], label).toBe(50);
    }
  });
});

describe("the crosshair rows", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("paint the game's crosshair and the preview from the settings, and list every option on the Interface tab", () => {
    const { doc } = page();
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    const store = new SettingsStore(null),
      menu = settingsMenu(store, { canvas: {} as HTMLCanvasElement });
    const painted = () =>
      (doc.head as unknown as El).children.map((e) => e.textContent).find((t) => t.includes("#hf-lines"))!;
    expect(painted()).toContain(
      "#hf-lines i:nth-child(1){position:absolute;display:block;left:-11px;top:-1px;width:7px;height:2px;box-shadow:0 0 0 1px rgba(0,0,0,.55)}",
    );
    expect(painted()).toContain("#hf-lines i{background:rgb(61,255,122)}");
    store.update({ hud: { crosshairLength: 9, crosshairGap: 1, crosshair: [255, 255, 255], crosshairDot: true } });
    expect(painted()).toContain(
      "#hf-lines i:nth-child(2){position:absolute;display:block;left:2px;top:-1px;width:9px;height:2px}",
    );
    expect(painted()).toContain("background:rgb(255,255,255)");
    expect(painted()).toContain(".hf-set .preview .xh i:nth-child(5){position:absolute;display:block;");
    menu.show("settings");
    selectTab(menu, "Interface");
    const labels = [...menu.el.querySelectorAll("label")].map((l) => l.textContent);
    for (const l of [
      "Preview",
      "Crosshair colour",
      "Crosshair opacity",
      "Crosshair length",
      "Crosshair gap",
      "Crosshair thickness",
      "Centre dot",
      "Crosshair outline",
      "Outline thickness",
    ])
      expect(labels).toContain(l);
    expect(menu.el.querySelector(".preview .xh")!.children).toHaveLength(5);
  });
});

describe("binding a key, a mouse button or the wheel on the Keys tab", () => {
  afterEach(() => vi.unstubAllGlobals());
  const turn = (deltaY: number, timeStamp: number, o: object = {}) => ({
    deltaY,
    deltaX: 0,
    deltaMode: 0,
    timeStamp,
    ctrlKey: false,
    metaKey: false,
    ...o,
  });
  const capture = (label: string) => {
    page();
    const on: Record<string, ((e: unknown) => void)[]> = {};
    vi.stubGlobal("addEventListener", (t: string, f: (e: unknown) => void) => {
      (on[t] ??= []).push(f);
    });
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    const store = new SettingsStore(null),
      menu = settingsMenu(store, { canvas: {} as HTMLCanvasElement });
    menu.show("settings");
    selectTab(menu, "Keys");
    const box = [...menu.el.querySelectorAll<HTMLElement>("button.key")].find((b) => b.textContent === label)!;
    box.onmousedown!({ button: 0 } as MouseEvent);
    const fire = (t: string, e: object) => {
      let stopped = false;
      for (const f of on[t] ?? [])
        f({
          preventDefault() {
            stopped = true;
          },
          stopImmediatePropagation() {},
          ...e,
        });
      return stopped;
    };
    return { store, menu, fire, shown: () => menu.el.querySelectorAll<HTMLElement>("button.key") };
  };
  it("a side button pressed anywhere binds as Mouse 4, and the browser does not go back as it is let go", () => {
    const { store, menu, fire } = capture("R");
    expect(fire("mousedown", { button: 3, target: {} })).toBe(true);
    expect(fire("mouseup", { button: 3 })).toBe(true);
    expect(store.value.controls.binds.reload).toBe("Mouse3");
    expect(menu.el.querySelector(".help")!.textContent).toContain("now on Mouse 4");
    expect([...menu.el.querySelectorAll<HTMLElement>("button.key")].some((b) => b.textContent === "Mouse 4")).toBe(
      true,
    );
  });
  it("a wheel turn binds as Wheel up or Wheel down", () => {
    const { store, fire } = capture("R");
    expect(fire("wheel", turn(-100, 100))).toBe(true);
    expect(store.value.controls.binds.reload).toBe("WheelUp");
    expect([keyName("WheelUp"), keyName("WheelDown"), keyName("Mouse3"), keyName("Mouse4"), keyName("Mouse1")]).toEqual(
      ["Wheel up", "Wheel down", "Mouse 4", "Mouse 5", "Middle mouse"],
    );
  });
  it("binds one way of the wheel a swipe: a sideways swipe, a pinch and a swipe's tail bind nothing", () => {
    const { store, fire, shown } = capture("R"),
      bound = () => store.value.controls.binds.reload;
    fire("wheel", turn(-6, 0, { deltaX: -40 }));
    fire("wheel", turn(-6, 200, { ctrlKey: true }));
    expect(bound()).toBe("KeyR");
    fire("wheel", turn(-30, 400));
    expect(bound()).toBe("WheelUp");
    [...shown()].find((b) => b.textContent === "Wheel up")!.onmousedown!({ button: 0 } as MouseEvent);
    fire("wheel", turn(-20, 410));
    fire("wheel", turn(-8, 470));
    expect(bound()).toBe("WheelUp");
    fire("wheel", turn(30, 800));
    expect(bound()).toBe("WheelDown");
  });
  it("says once that saved settings could not be read, all of them or the parts lost", () => {
    page();
    vi.stubGlobal("addEventListener", () => {});
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    for (const [raw, words] of [
      ['{"video":{"fov":9', "Your saved settings could not be read, so every setting is back to its default."],
      [
        '{"audio":5,"controls":[]}',
        "Your saved settings could not be read in part. Back to their defaults: Sound, Controls and Keys.",
      ],
    ]) {
      const store = new SettingsStore({ getItem: () => raw, setItem: () => {} }),
        menu = settingsMenu(store, { canvas: {} as HTMLCanvasElement });
      menu.show("settings");
      expect(menu.el.querySelector(".help")!.textContent).toBe(words);
      menu.show(null);
      menu.show("settings");
      expect(menu.el.querySelector(".help")!.textContent).not.toContain("could not be read");
    }
  });
});
