import { actionsOn } from "../core/settings.ts";

// "Play in full screen": a browser goes full screen only in a click or a key press, so the gestures that
// enter or return to play ask, and a prompt stays over play, not blocking it, while play is out of full screen.

/** The prompt before this page has been full screen, and after it left. No key is named: every key has a use in play. */
export const TO_FULL = "Click to play in full screen",
  BACK_TO_FULL = "Click to return to full screen";

/** Whether a gesture now should ask for full screen: the setting on, the page able to, not full screen already. */
export const fullWanted = (doc: Document, on: boolean): boolean =>
  on &&
  typeof doc.documentElement?.requestFullscreen === "function" &&
  doc.fullscreenEnabled !== false &&
  !doc.fullscreenElement;

/** Whether a key of play may carry the prompt: one a bind uses, but not rejoin's nor Enter: they must reconnect. */
export const asksFull = (binds: Record<string, string>, code: string): boolean =>
  !/Enter$/.test(code) && actionsOn(binds, code).some((a) => a !== "rejoin");

const MODIFIERS = new Set([
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
  "CapsLock",
  "Fn",
]);
const typedInto = (t: EventTarget | null) => {
  const el = t as { tagName?: string; isContentEditable?: boolean } | null;
  return (
    !!el &&
    (el.isContentEditable === true || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")
  );
};

/** The prompt over play while `wanted` and `inPlay`. While it is up, a mouse press on `canvas` (or with the mouse
 *  captured) and a key `playKey` names, never a modifier alone, Esc or a chord with Alt or Cmd, call `ask` and go no
 *  further: the gesture that returns does nothing in play. `ask` refused once ends the prompt for the visit, so a
 *  browser that will not go full screen never eats play's input. `sync` each frame. */
export function fullScreenPush(
  doc: Document,
  win: EventTarget,
  canvas: EventTarget,
  o: { wanted(): boolean; inPlay(): boolean; playKey(code: string): boolean; ask(): Promise<unknown> | null },
) {
  const el = doc.createElement("div");
  el.id = "hf-full";
  el.style.cssText =
    'position:fixed;left:50%;top:14%;transform:translateX(-50%);z-index:5;pointer-events:none;font:600 15px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:.04em;text-transform:uppercase;color:#e9edf2;background:rgba(16,19,24,.78);border:1px solid rgba(233,237,242,.25);padding:10px 18px;border-radius:4px;display:none';
  el.textContent = TO_FULL;
  let up = false,
    refused = false,
    pending: Promise<unknown> | null = null;
  const live = () => !refused && o.wanted() && o.inPlay();
  const take = (e: Event, asks: boolean) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!asks || pending) return;
    const r = o.ask();
    if (!r) return;
    const done = () => {
      pending = null;
    };
    pending = r.then(done, () => {
      done();
      if (!doc.fullscreenElement) refused = true;
    });
  };
  doc.addEventListener("fullscreenchange", () => {
    if (doc.fullscreenElement) el.textContent = BACK_TO_FULL;
  });
  // Capture on the window: before play's own handlers see the press.
  win.addEventListener(
    "keydown",
    (ev) => {
      const e = ev as KeyboardEvent;
      if (
        e.code === "Escape" ||
        MODIFIERS.has(e.code) ||
        e.altKey ||
        e.metaKey ||
        typedInto(e.target) ||
        !o.playKey(e.code) ||
        !live()
      )
        return;
      take(e, !e.repeat);
    },
    { capture: true },
  );
  win.addEventListener(
    "mousedown",
    (e) => {
      if ((e.target === canvas || doc.pointerLockElement === canvas) && live()) take(e, true);
    },
    { capture: true },
  );
  return {
    el,
    get up() {
      return up;
    },
    sync() {
      const now = live();
      if (now !== up) {
        up = now;
        el.style.display = up ? "block" : "none";
      }
    },
  };
}
