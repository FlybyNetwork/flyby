// While the mouse is locked and a screen covers play (the menu), the game draws its own
// pointer, moved by the locked mouse, and hands each move, press, release and wheel turn to what lies under it as the
// browser would. Kept locked, closing the screen is straight back to play with no click the browser can refuse (Chrome
// turns a lock down for about a second after Escape). A lock lost anyway leaves the browser's own pointer.
import { rawInput } from "./mouseLook.ts";

interface At {
  x: number;
  y: number;
}
/** The pointer moved by a locked mouse's move, kept inside a w by h window. */
export const cursorStep = (at: At, dx: number, dy: number, w: number, h: number): At => ({
  x: Math.max(0, Math.min(w - 1, at.x + dx)),
  y: Math.max(0, Math.min(h - 1, at.y + dy)),
});
/** CSS pixels per locked move unit: raw counts land a count a screen pixel, as the desktop pointer does with no
 *  acceleration; a lock the OS adjusts already moves in the desktop pointer's own pixels. */
export const cursorScale = (raw: boolean | null, dpr: number) => (raw ? 1 / Math.max(1, dpr) : 1);

/** The class an element under the game's pointer and each of its ancestors carry, where the stylesheet's :hover would. */
export const HOVER = "hf-hover";
const BIT = [1, 4, 2, 8, 16];
// A press this soon and this near the last one counts on from it, as the desktop's double-click does (Windows' defaults).
export const CLICK_MS = 500,
  CLICK_PX = 4;

/** How long without a press before a question that comes up in play has the pointer. */
export const CALM_MS = 1000;
/** Whether a question asked in play, not opened by the player, may have the pointer: the shots under way as it came
 *  would press its buttons, so it waits for CALM_MS without one. `pressed` hears every press of the mouse. */
export function onceCalm(now = () => performance.now()) {
  let quiet = -1,
    up = false;
  return {
    pressed(): void {
      quiet = now();
    },
    asks(asked: boolean): boolean {
      if (!asked) {
        quiet = -1;
        return (up = false);
      }
      if (quiet < 0) quiet = now();
      return (up ||= now() - quiet >= CALM_MS);
    },
  };
}
const FOCUSABLE = "button, input, select, textarea, a[href], [tabindex]";
const DISABLED = "button:disabled, input:disabled, select:disabled, textarea:disabled";
// A control whose picker the browser opens only for its own pointer.
const PICKER = "input[type=color]";
const standIns = new WeakSet<Event>();

type Init = {
  bubbles?: boolean;
  cancelable?: boolean;
  composed?: boolean;
  clientX?: number;
  clientY?: number;
  button?: number;
  buttons?: number;
  detail?: number;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  relatedTarget?: EventTarget | null;
  pointerId?: number;
  pointerType?: string;
  isPrimary?: boolean;
  deltaX?: number;
  deltaY?: number;
  deltaZ?: number;
  deltaMode?: number;
};
export type MakeEvent = (type: string, init: Init) => Event;
const makeEvent: MakeEvent = (type, init) =>
  new (type === "wheel" ? WheelEvent : type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, init);
type Mods = { ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean };
const modsOf = (e: Mods): Mods => ({ ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey });
const NO_MODS: Mods = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };

/** What the pointer reads of the page. */
interface CursorPage {
  at(x: number, y: number): Element | null;
  focused(): Element | null;
  size(): [number, number];
  overflowY(e: Element): string;
  /** Let go of the lock, so the browser's own pointer takes over. */
  letGo(): void;
}

const chain = (e: Element | null) => {
  const out: Element[] = [];
  for (let n = e; n; n = n.parentElement) out.push(n);
  return out;
};
const isRange = (e: Element): e is HTMLInputElement =>
  e.tagName === "INPUT" && (e as HTMLInputElement).type === "range" && !(e as HTMLInputElement).disabled;

/** The game's pointer over the page: each call dispatches the events a real mouse would at its place. */
export class GamePointer {
  at: At = { x: 0, y: 0 };
  private over: Element | null = null;
  private down: Element | null = null;
  private range: HTMLInputElement | null = null;
  private bar: Element | null = null;
  private buttons = 0;
  private quiet = false;
  private mods: Mods = NO_MODS;
  private last = { t: -Infinity, x: 0, y: 0 };
  /** The left button's click count, sent as each event's detail as the browser does: screens drop a double-click's second. */
  private clicks = 1;
  constructor(
    private readonly page: CursorPage,
    private readonly make: MakeEvent = makeEvent,
    private readonly now: () => number = () => performance.now(),
  ) {}

  private fire(on: EventTarget, type: string, mods: Mods, more: Init = {}): boolean {
    const pointer = type.startsWith("pointer") ? { pointerId: 1, pointerType: "mouse", isPrimary: true } : {};
    const ev = this.make(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: this.at.x,
      clientY: this.at.y,
      buttons: this.buttons,
      ...mods,
      ...pointer,
      ...more,
    });
    standIns.add(ev);
    return on.dispatchEvent(ev);
  }
  private scrolls(n: Element) {
    return /auto|scroll/.test(this.page.overflowY(n)) && n.scrollHeight > n.clientHeight;
  }
  private plain(on: EventTarget, type: string) {
    on.dispatchEvent(new Event(type, { bubbles: true }));
  }

  /** At the middle of the window, where the crosshair was, with nothing under it yet. */
  centre(): void {
    const [w, h] = this.page.size();
    this.at = { x: Math.floor(w / 2), y: Math.floor(h / 2) };
    this.over = this.down = this.range = this.bar = null;
    this.buttons = 0;
    this.quiet = false;
    this.last.t = -Infinity;
  }

  /** Over and out, enter and leave (innermost out, outermost in), when what lies under the pointer has changed. */
  private hover(mods: Mods): Element | null {
    this.mods = mods;
    const t = this.page.at(this.at.x, this.at.y),
      old = this.over;
    if (t === old) return t;
    this.over = t;
    const was = chain(old),
      now = chain(t);
    if (old) {
      this.fire(old, "pointerout", mods, { relatedTarget: t });
      this.fire(old, "mouseout", mods, { relatedTarget: t });
    }
    for (const e of was)
      if (!now.includes(e)) {
        e.classList.remove(HOVER);
        this.fire(e, "pointerleave", mods, { bubbles: false, relatedTarget: t });
        this.fire(e, "mouseleave", mods, { bubbles: false, relatedTarget: t });
      }
    if (t) {
      this.fire(t, "pointerover", mods, { relatedTarget: old });
      this.fire(t, "mouseover", mods, { relatedTarget: old });
    }
    for (const e of now.reverse())
      if (!was.includes(e)) {
        e.classList.add(HOVER);
        this.fire(e, "pointerenter", mods, { bubbles: false, relatedTarget: old });
        this.fire(e, "mouseenter", mods, { bubbles: false, relatedTarget: old });
      }
    return t;
  }

  /** A range's thumb put under the pointer, as a press or a drag on the track does. */
  private slide(r: HTMLInputElement) {
    const b = r.getBoundingClientRect(),
      f = b.width > 0 ? Math.max(0, Math.min(1, (this.at.x - b.left) / b.width)) : 0;
    const min = Number(r.min || 0),
      max = Number(r.max || 100),
      before = r.value;
    r.value = String(min + f * (max - min));
    if (r.value !== before) this.plain(r, "input");
  }

  move(dx: number, dy: number, e: Mods = NO_MODS): void {
    const [w, h] = this.page.size(),
      y0 = this.at.y;
    this.at = cursorStep(this.at, dx, dy, w, h);
    const t = this.hover(modsOf(e));
    if (this.range) this.slide(this.range);
    // A dragged scroll thumb moves the box by the drag, a track's length per thumb's length.
    if (this.bar) this.bar.scrollTop += ((this.at.y - y0) * this.bar.scrollHeight) / this.bar.clientHeight;
    if (t) {
      this.fire(t, "pointermove", modsOf(e));
      if (!this.quiet) this.fire(t, "mousemove", modsOf(e));
    }
  }

  press(button: number, e: Mods = NO_MODS): void {
    const t = this.hover(modsOf(e));
    if (!t) return;
    if (button === 0) {
      const l = this.last,
        now = this.now(),
        near = Math.abs(this.at.x - l.x) <= CLICK_PX && Math.abs(this.at.y - l.y) <= CLICK_PX;
      this.clicks = now - l.t <= CLICK_MS && near ? this.clicks + 1 : 1;
      this.last = { t: now, x: this.at.x, y: this.at.y };
    }
    if (t.closest(DISABLED)) return;
    if (t.closest(PICKER)) {
      this.page.letGo();
      return;
    }
    this.buttons |= BIT[button] ?? 0;
    if (button === 0) this.down = t;
    // As in the browser: a cancelled pointerdown holds back the mouse events until the release, and a cancelled
    // mousedown the focus and the drags; the click still follows.
    this.quiet = !this.fire(t, "pointerdown", modsOf(e), { button });
    if (this.quiet || !this.fire(t, "mousedown", modsOf(e), { button, detail: button === 0 ? this.clicks : 1 })) return;
    // Focus is the press's default: on the control under it, else off whatever had it.
    const f = t.closest<HTMLElement>(FOCUSABLE);
    if (f) f.focus({ preventScroll: true });
    else (this.page.focused() as HTMLElement | null)?.blur?.();
    if (button !== 0) return;
    if (isRange(t)) {
      this.range = t;
      this.slide(t);
      return;
    }
    this.bar =
      chain(t).find((n) => {
        if (!this.scrolls(n)) return false;
        const b = n.getBoundingClientRect();
        return this.at.x >= b.left + n.clientLeft + n.clientWidth && this.at.x < b.right;
      }) ?? null;
  }

  release(button: number, e: Mods = NO_MODS): void {
    const bit = BIT[button] ?? 0,
      seen = (this.buttons & bit) !== 0,
      quiet = this.quiet;
    this.buttons &= ~bit;
    if (!this.buttons) this.quiet = false;
    const t = this.hover(modsOf(e));
    if (t) {
      this.fire(t, "pointerup", modsOf(e), { button });
      if (!quiet) this.fire(t, "mouseup", modsOf(e), { button, detail: button === 0 ? this.clicks : 1 });
    }
    // Only for a press it saw: one held from play (aim) let go over a screen opens no menu.
    if (button === 2 && t && seen) this.fire(t, "contextmenu", modsOf(e), { button });
    if (button !== 0) return;
    const r = this.range,
      d = this.down;
    this.range = this.down = this.bar = null;
    if (r) this.plain(r, "change");
    // A click lands on the nearest element both the press and the release were over.
    const both = d && t ? chain(t).find((n) => chain(d).includes(n)) : undefined;
    if (both && !both.closest(DISABLED)) this.fire(both, "click", modsOf(e), { button, detail: this.clicks });
  }

  /** The wheel under the pointer; one nobody took scrolls the nearest list that can scroll that way. */
  wheel(e: Mods & { deltaX: number; deltaY: number; deltaZ: number; deltaMode: number }): void {
    const t = this.hover(modsOf(e));
    if (
      !t ||
      !this.fire(t, "wheel", modsOf(e), {
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaZ: e.deltaZ,
        deltaMode: e.deltaMode,
      }) ||
      e.ctrlKey
    )
      return;
    for (const n of chain(t)) {
      if (!this.scrolls(n)) continue;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? n.clientHeight : 1;
      n.scrollBy({ top: e.deltaY * unit, left: e.deltaX * unit });
      this.hover(modsOf(e));
      return;
    }
  }

  /** What lies under the still pointer found again: the page scrolled or redrew beneath it. */
  refresh(): void {
    this.hover(this.mods);
  }

  /** The pointer taken away: hover cleared and a drag on a track ended. */
  leave(): void {
    for (const e of chain(this.over)) e.classList.remove(HOVER);
    const r = this.range;
    this.over = this.down = this.range = this.bar = null;
    this.buttons = 0;
    this.quiet = false;
    if (r) this.plain(r, "change");
  }
}

const ARROW =
  '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M2 2 L2 18 L6.5 13.8 L9.6 20.6 L12.6 19.2 L9.6 12.6 L15.6 12.6 Z" fill="#f4f6f8" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const MOUSE = [
  "mousemove",
  "mousedown",
  "mouseup",
  "click",
  "auxclick",
  "dblclick",
  "contextmenu",
  "wheel",
  "pointermove",
  "pointerdown",
  "pointerup",
  "pointerrawupdate",
];

/** The game's pointer for play: on while `canvas` holds the lock and `covering()` says a screen is up. It catches the
 *  locked mouse's events before any other listener (make it before them) and passes what they mean to the page. `on`
 *  is read by play to keep the view still; `sync` is called each frame and wherever a screen opens or closes. `trusted`
 *  tells the mouse's own events from those the page and this pointer dispatch. */
export function gameCursor(
  canvas: Element,
  covering: () => boolean,
  o: { win?: Window; doc?: Document; make?: MakeEvent; trusted?: (e: Event) => boolean } = {},
) {
  const { win = window, doc = document, make, trusted = (e: Event) => e.isTrusted } = o;
  const el = doc.createElement("div");
  el.className = "hf-cursor";
  el.style.cssText =
    "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;display:none;will-change:transform";
  el.innerHTML = ARROW;
  doc.body.append(el);
  const pointer = new GamePointer(
    {
      at: (x, y) => doc.elementFromPoint(x, y),
      focused: () => doc.activeElement,
      size: () => [win.innerWidth, win.innerHeight],
      overflowY: (e) => win.getComputedStyle(e).overflowY,
      letGo: () => doc.exitPointerLock(),
    },
    make,
  );
  let on = false;
  const draw = () => {
    el.style.transform = `translate(${pointer.at.x}px,${pointer.at.y}px)`;
  };
  const sync = () => {
    const now = doc.pointerLockElement === canvas && covering();
    if (now !== on) {
      on = now;
      if (on) pointer.centre();
      else pointer.leave();
      el.style.display = on ? "block" : "none";
      draw();
    } else if (on) pointer.refresh();
    return on;
  };
  // The mouse's own events are stopped here and given to the page at the pointer; dispatched ones pass. A cancelled
  // pointerdown would hold back the mousedown and mouseup this pointer is moved by (Firefox, Safari), so it is only stopped.
  const take = (e: Event) => {
    if (!trusted(e) || !sync()) return false;
    e.stopImmediatePropagation();
    if (e.type !== "pointerdown") e.preventDefault();
    return true;
  };
  // A key held since play must not press the button that has come up under it, as Space would when let go.
  const pressed = new Set<string>();
  win.addEventListener(
    "keydown",
    (e) => {
      if (!on || !/^(Space|(Numpad)?Enter)$/.test(e.code)) return;
      if (!e.repeat) pressed.add(e.code);
      else if (!pressed.has(e.code)) e.preventDefault();
    },
    true,
  );
  win.addEventListener("keyup", (e) => pressed.delete(e.code), true);
  for (const type of MOUSE)
    win.addEventListener(
      type,
      (e) => {
        // One with no count is a key's press of a button.
        if (type === "click" && !(e as MouseEvent).detail) return;
        if (!take(e)) return;
        const m = e as WheelEvent;
        if (type === "mousemove") {
          const k = cursorScale(rawInput(), win.devicePixelRatio || 1);
          pointer.move(m.movementX * k, m.movementY * k, m);
          draw();
        } else if (type === "mousedown") pointer.press(m.button, m);
        else if (type === "mouseup") pointer.release(m.button, m);
        else if (type === "wheel") pointer.wheel(m);
      },
      { capture: true, passive: false },
    );
  doc.addEventListener("pointerlockchange", sync);
  return {
    el,
    pointer,
    sync,
    get on() {
      return on;
    },
  };
}
