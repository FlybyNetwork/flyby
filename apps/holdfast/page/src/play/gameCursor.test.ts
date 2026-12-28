import { describe, expect, it, vi } from "vitest";
import {
  CLICK_MS,
  CLICK_PX,
  cursorScale,
  cursorStep,
  CALM_MS,
  GamePointer,
  gameCursor,
  HOVER,
  onceCalm,
  type MakeEvent,
} from "./gameCursor.ts";

// Just enough of a page for the pointer: elements that take events, know their parent and match the few selectors used.
class El extends EventTarget {
  classList = new Set<string>();
  style: Record<string, string> = {};
  innerHTML = "";
  className = "";
  disabled = false;
  value = "";
  min = "0";
  max = "100";
  type = "";
  overflow = "visible";
  scrollHeight = 0;
  clientHeight = 0;
  clientLeft = 0;
  clientWidth = 0;
  scrollTop = 0;
  seen: Event[] = [];
  log: string[] = [];
  constructor(
    readonly tagName = "DIV",
    readonly parentElement: El | null = null,
    readonly box = { left: 0, width: 0, right: 0 },
  ) {
    super();
    (this.classList as unknown as { remove: (c: string) => void }).remove = (c) => this.classList.delete(c);
    for (const t of [
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
      "mousemove",
      "mouseenter",
      "mouseleave",
      "wheel",
      "input",
      "change",
      "contextmenu",
    ])
      this.addEventListener(
        t,
        (e) =>
          this.seen.push(e) &&
          this.log.push(`${t}${"clientX" in e ? `@${(e as MouseEvent).clientX},${(e as MouseEvent).clientY}` : ""}`),
      );
  }
  focus = vi.fn();
  blur = vi.fn();
  scrollBy = vi.fn();
  getBoundingClientRect() {
    return this.box;
  }
  closest(sel: string): El | null {
    for (let n: El | null = this; n; n = n.parentElement) {
      const control = n.tagName === "BUTTON" || n.tagName === "INPUT";
      if (sel.includes("color") ? n.type === "color" : sel.includes(":disabled") ? control && n.disabled : control)
        return n;
    }
    return null;
  }
}

const make: MakeEvent = (type, init) => {
  const { bubbles, cancelable, composed: _c, ...rest } = init;
  return Object.assign(new Event(type, { bubbles, cancelable }), rest);
};
const real = (type: string, more: object = {}) =>
  Object.assign(new Event(type, { cancelable: true }), {
    real: true,
    movementX: 0,
    movementY: 0,
    button: 0,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ...more,
  });

function page(under: (x: number, y: number) => El | null) {
  const win = Object.assign(new EventTarget(), {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    getComputedStyle: (e: El) => ({ overflowY: e.overflow }),
  });
  const canvas = Object.assign(new El("CANVAS"), { requestPointerLock: vi.fn() });
  const doc = Object.assign(new EventTarget(), {
    pointerLockElement: canvas as El | null,
    activeElement: null as El | null,
    body: { append: () => {} },
    exitPointerLock: vi.fn(),
    createElement: () => new El(),
    elementFromPoint: under,
  });
  let covering = true;
  const cursor = gameCursor(canvas as unknown as Element, () => covering, {
    win: win as unknown as Window,
    doc: doc as unknown as Document,
    make,
    trusted: (e) => "real" in e,
  });
  // Play's own look, listening after the pointer as it does in play.
  const turned: number[] = [];
  win.addEventListener("mousemove", (e) => turned.push((e as MouseEvent).movementX));
  return {
    win,
    doc,
    canvas,
    cursor,
    turned,
    cover: (on: boolean) => {
      covering = on;
    },
  };
}

describe("the game's pointer", () => {
  it("moves by the mouse and stays inside the window", () => {
    expect(cursorStep({ x: 10, y: 10 }, -50, 5, 100, 80)).toEqual({ x: 0, y: 15 });
    expect(cursorStep({ x: 10, y: 10 }, 500, 500, 100, 80)).toEqual({ x: 99, y: 79 });
    expect(cursorScale(true, 2)).toBe(0.5);
    expect(cursorScale(false, 2)).toBe(1);
  });

  it("starts at the crosshair, moves without turning the view, and moves and hovers what is under it", () => {
    const body = new El("BODY"),
      button = new El("BUTTON", body);
    const p = page((x) => (x > 420 ? button : body));
    expect(p.cursor.sync()).toBe(true);
    expect(p.cursor.pointer.at).toEqual({ x: 400, y: 300 });
    p.win.dispatchEvent(real("mousemove", { movementX: 30, movementY: -10 }));
    expect(p.cursor.pointer.at).toEqual({ x: 430, y: 290 });
    expect(p.turned).toEqual([]);
    expect(button.log).toEqual(["mouseenter@430,290", "mousemove@430,290"]);
    expect(button.classList.has(HOVER) && body.classList.has(HOVER)).toBe(true);
    p.win.dispatchEvent(real("mousemove", { movementX: -900, movementY: 900 }));
    expect(p.cursor.pointer.at).toEqual({ x: 0, y: 599 });
    expect(button.log.at(-1)).toBe("mouseleave@0,599");
    expect(button.classList.has(HOVER)).toBe(false);
  });

  it("turns a press and a release into the clicks the element under it takes, and focuses it", () => {
    const button = new El("BUTTON");
    const p = page(() => button);
    p.cursor.sync();
    p.win.dispatchEvent(real("mousedown"));
    p.win.dispatchEvent(real("mouseup"));
    p.win.dispatchEvent(real("click"));
    expect(button.log.filter((l) => !l.startsWith("mouseenter"))).toEqual([
      "pointerdown@400,300",
      "mousedown@400,300",
      "pointerup@400,300",
      "mouseup@400,300",
      "click@400,300",
    ]);
    expect(button.focus).toHaveBeenCalledOnce();
    button.log = [];
    button.disabled = true;
    p.win.dispatchEvent(real("mousedown"));
    p.win.dispatchEvent(real("mouseup"));
    expect(button.log.filter((l) => /down|click/.test(l))).toEqual([]);
    button.disabled = false;
    p.win.dispatchEvent(real("mousedown", { button: 2 }));
    p.win.dispatchEvent(real("mouseup", { button: 2 }));
    expect(button.log).toContain("contextmenu@400,300");
    // The middle button (the ping's default) reaches the element as itself, with its own held bit, for a key capture to take.
    button.seen = [];
    p.win.dispatchEvent(real("mousedown", { button: 1 }));
    const down = button.seen.find((e) => e.type === "mousedown") as MouseEvent;
    expect([down.button, down.buttons]).toEqual([1, 4]);
    p.win.dispatchEvent(real("mouseup", { button: 1 }));
  });

  it("counts clicks as the browser does, so a double-click guard (detail above 1) works under it, on whatever lies under the second", () => {
    const one = new El("BUTTON"),
      two = new El("BUTTON");
    let t = 0,
      under = one;
    const p = new GamePointer(
      {
        at: () => under as unknown as Element,
        focused: () => null,
        size: () => [800, 600],
        overflowY: () => "visible",
        letGo: () => {},
      },
      make,
      () => t,
    );
    p.centre();
    const click = (el: El) => {
      el.seen = [];
      p.press(0);
      p.release(0);
      return el.seen.filter((e) => /^(mousedown|mouseup|click)$/.test(e.type)).map((e) => (e as MouseEvent).detail);
    };
    expect(click(one)).toEqual([1, 1, 1]);
    t += CLICK_MS - 1;
    under = two;
    expect(click(two), "a redraw put another button under the second click").toEqual([2, 2, 2]);
    t += CLICK_MS + 1;
    expect(click(two), "too slow: a new first click").toEqual([1, 1, 1]);
    t += 10;
    p.move(CLICK_PX + 1, 0);
    expect(click(two), "moved away: a new first click").toEqual([1, 1, 1]);
    t += 10;
    expect(click(two)).toEqual([2, 2, 2]);
  });

  it("gives no menu for a right button let go that it never saw pressed (aim held as a screen opened)", () => {
    const button = new El("BUTTON");
    const p = page(() => button);
    p.cursor.sync();
    p.win.dispatchEvent(real("mouseup", { button: 2 }));
    expect(button.log.filter((l) => l.startsWith("contextmenu"))).toEqual([]);
  });

  it("still clicks after a cancelled press, as the browser does, with no focus; a cancelled pointerdown holds the mouse events back", () => {
    const button = new El("BUTTON");
    const p = page(() => button);
    p.cursor.sync();
    button.addEventListener("mousedown", (e) => e.preventDefault(), { once: true });
    p.win.dispatchEvent(real("mousedown"));
    p.win.dispatchEvent(real("mouseup"));
    expect(button.log.filter((l) => /down|up|click/.test(l))).toEqual([
      "pointerdown@400,300",
      "mousedown@400,300",
      "pointerup@400,300",
      "mouseup@400,300",
      "click@400,300",
    ]);
    expect(button.focus).not.toHaveBeenCalled();
    button.log = [];
    button.addEventListener("pointerdown", (e) => e.preventDefault(), { once: true });
    p.win.dispatchEvent(real("mousedown"));
    p.win.dispatchEvent(real("mousemove", { movementX: 1 }));
    p.win.dispatchEvent(real("mouseup"));
    expect(button.log.filter((l) => !l.startsWith("mouseenter"))).toEqual([
      "pointerdown@400,300",
      "pointerup@401,300",
      "click@401,300",
    ]);
    expect(button.focus).not.toHaveBeenCalled();
  });

  it("drags a scroll thumb: the box scrolls by the drag, its length per the view", () => {
    const list = Object.assign(new El("DIV", null, { left: 0, width: 300, right: 300 }), {
      overflow: "auto",
      scrollHeight: 900,
      clientHeight: 300,
      clientWidth: 290,
    });
    const p = page(() => list);
    p.cursor.sync();
    p.win.dispatchEvent(real("mousemove", { movementX: -105 }));
    p.win.dispatchEvent(real("mousedown"));
    p.win.dispatchEvent(real("mousemove", { movementY: 10 }));
    expect(list.scrollTop).toBe(30);
    p.win.dispatchEvent(real("mouseup"));
    p.win.dispatchEvent(real("mousemove", { movementY: 10 }));
    expect(list.scrollTop).toBe(30);
    p.win.dispatchEvent(real("mousemove", { movementX: -50 }));
    p.win.dispatchEvent(real("mousedown"));
    p.win.dispatchEvent(real("mousemove", { movementY: 10 }));
    expect(list.scrollTop).toBe(30);
  });

  it("lets go of the lock for a colour box, whose picker opens only for the browser pointer", () => {
    const pick = Object.assign(new El("INPUT"), { type: "color" });
    const p = page(() => pick);
    p.cursor.sync();
    p.win.dispatchEvent(real("mousedown"));
    expect(p.doc.exitPointerLock).toHaveBeenCalledOnce();
    expect(pick.log.filter((l) => /down/.test(l))).toEqual([]);
  });

  it("drags a track under it", () => {
    const track = Object.assign(new El("INPUT", null, { left: 300, width: 200, right: 500 }), {
      type: "range",
      min: "0",
      max: "1000",
      value: "500",
    });
    const p = page(() => track);
    p.cursor.sync();
    p.win.dispatchEvent(real("mousemove", { movementX: -50 }));
    p.win.dispatchEvent(real("mousedown"));
    expect(track.value).toBe("250");
    p.win.dispatchEvent(real("mousemove", { movementX: 100 }));
    expect(track.value).toBe("750");
    p.win.dispatchEvent(real("mouseup"));
    expect(track.log.filter((l) => l === "input" || l === "change")).toEqual(["input", "input", "change"]);
  });

  it("scrolls the list under it when nothing took the wheel", () => {
    const list = Object.assign(new El(), { overflow: "auto", scrollHeight: 900, clientHeight: 300 }),
      row = new El("DIV", list);
    const p = page(() => row);
    p.cursor.sync();
    p.win.dispatchEvent(real("wheel", { deltaX: 0, deltaY: 3, deltaZ: 0, deltaMode: 1 }));
    expect(list.scrollBy).toHaveBeenCalledWith({ top: 48, left: 0 });
    row.addEventListener("wheel", (e) => e.preventDefault());
    p.win.dispatchEvent(real("wheel", { deltaX: 0, deltaY: 3, deltaZ: 0, deltaMode: 1 }));
    expect(list.scrollBy).toHaveBeenCalledOnce();
  });

  it("hovers what a wheel scroll brings under it, and what a redraw puts there by the next frame", () => {
    const list = Object.assign(new El(), { overflow: "auto", scrollHeight: 900, clientHeight: 300 }),
      a = new El("DIV", list),
      b = new El("DIV", list);
    let under = a;
    const p = page(() => under);
    p.cursor.sync();
    p.win.dispatchEvent(real("mousemove", { movementX: 1 }));
    list.scrollBy.mockImplementation(() => {
      under = b;
    });
    p.win.dispatchEvent(real("wheel", { deltaX: 0, deltaY: 3, deltaZ: 0, deltaMode: 1 }));
    expect(a.classList.has(HOVER) || !b.classList.has(HOVER)).toBe(false);
    expect(b.log.at(-1)).toBe("mouseenter@401,300");
    const c = new El("DIV", list);
    under = c;
    p.cursor.sync();
    expect(b.classList.has(HOVER) || !c.classList.has(HOVER)).toBe(false);
    expect(list.classList.has(HOVER)).toBe(true);
  });

  it("stops the mouse's pointerdown without cancelling it, so the browser still sends the mousedown and mouseup", () => {
    const button = new El("BUTTON");
    const p = page(() => button);
    p.cursor.sync();
    const seen: string[] = [];
    p.win.addEventListener("pointerdown", () => seen.push("pointerdown"));
    for (const type of ["pointerdown", "mousedown"]) {
      const e = real(type);
      p.win.dispatchEvent(e);
      expect([type, e.defaultPrevented]).toEqual([type, type === "mousedown"]);
    }
    expect(seen).toEqual([]);
  });

  it("lets a key press the button that has the focus, and none that was held since play", () => {
    const p = page(() => new El());
    p.cursor.sync();
    const seen: string[] = [];
    p.win.addEventListener("click", () => seen.push("click"));
    const pressed = real("click", { detail: 0 });
    p.win.dispatchEvent(pressed);
    expect([seen, pressed.defaultPrevented]).toEqual([["click"], false]);
    p.win.dispatchEvent(real("click", { detail: 1 }));
    expect(seen).toEqual(["click"]);
    const key = (type: string, code: string, repeat = false) => {
      const e = real(type, { code, repeat });
      p.win.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect([key("keydown", "Space", true), key("keydown", "ArrowDown", true)]).toEqual([true, false]);
    key("keyup", "Space");
    expect([key("keydown", "Space"), key("keydown", "Space", true)]).toEqual([false, false]);
    key("keyup", "Space");
    expect(key("keydown", "Space", true)).toBe(true);
    p.cover(false);
    p.cursor.sync();
    expect(key("keydown", "Space", true)).toBe(false);
  });

  it("goes as the screen closes, and play turns again on the same lock with no new one asked", () => {
    const p = page(() => new El());
    p.cursor.sync();
    p.cover(false);
    p.win.dispatchEvent(real("mousemove", { movementX: 12 }));
    expect(p.cursor.on).toBe(false);
    expect(p.turned).toEqual([12]);
    expect(p.canvas.requestPointerLock).not.toHaveBeenCalled();
  });

  it("comes up for a lost link only after the shots under way: none of them presses its buttons", () => {
    let now = 0,
      down = false;
    const button = new El("BUTTON"),
      { win, cursor, cover } = page(() => button),
      calm = onceCalm(() => now);
    win.addEventListener("mousedown", () => calm.pressed());
    const frame = () => {
        cover(calm.asks(down));
        return cursor.sync();
      },
      tap = () => {
        win.dispatchEvent(real("mousedown"));
        win.dispatchEvent(real("mouseup"));
      };
    expect(frame()).toBe(false);
    down = true;
    for (const end = 3000; now < end; now += 200) {
      expect(frame()).toBe(false);
      tap();
    }
    expect(button.log).toEqual([]);
    now += CALM_MS;
    expect(frame()).toBe(true);
    // Up, it stays up through the presses meant for it, and goes with the question.
    tap();
    expect(button.log.some((l) => l.startsWith("click"))).toBe(true);
    expect(frame()).toBe(true);
    down = false;
    expect(frame()).toBe(false);
    down = true;
    expect(frame()).toBe(false);
  });
  it("leaves the mouse to the browser when the lock is lost with a screen up", () => {
    const p = page(() => new El());
    p.cursor.sync();
    p.doc.pointerLockElement = null;
    p.doc.dispatchEvent(new Event("pointerlockchange"));
    expect(p.cursor.on).toBe(false);
    p.win.dispatchEvent(real("mousemove", { movementX: 5 }));
    expect(p.turned).toEqual([5]);
  });
});
