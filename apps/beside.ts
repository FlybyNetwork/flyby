let isOn = false;

/** What lies over a whole board, so that a press beside it is a bet easily. */
const OVER = "#apps-list, #sign-menu, #fine", OPEN = `:is(${OVER}):popover-open`;

/** A press beside the open list of apps, the account's menu or Tapline's small print closes it, and does nothing else: the browser hands it on to what lies there, which may be a bet. */
export function pressBeside() {
  if (isOn) return;
  isOn = true;
  let isBeside = false;
  const take = (e: Event) => {
    const target = e.target as Element;
    if (e.type === "pointerdown") {
      // A button for one of them opens or closes it by itself.
      isBeside = !!document.querySelector(OPEN) && !target.closest(":popover-open") && !target.closest("button")?.popoverTargetElement;
    }
    // A keyboard's click has no `detail`, and it is no part of a press.
    if (!isBeside || (e.type === "click" && !(e as MouseEvent).detail)) return;
    e.stopImmediatePropagation();
    // Or a slider goes there, and a number counts on.
    e.preventDefault();
    if (e.type === "click") isBeside = false;
    // Chrome closes nothing at a touch that is held back, nor at the middle button.
    else if (e.type === "touchstart" || e.type === "auxclick") for (const open of document.querySelectorAll<HTMLElement>(OPEN)) open.hidePopover();
  };
  for (const part of ["pointerdown", "mousedown", "click", "auxclick"]) addEventListener(part, take, true);
  // A finger moves a slider by its touch alone. Only while something is open, as every scroll waits for such a listener.
  addEventListener("toggle", ({ target, newState }: Event & { newState?: string }) => {
    if (!(target as Element).matches(OVER)) return;
    if (newState === "open") addEventListener("touchstart", take, { capture: true, passive: false });
    else if (!document.querySelector(OPEN)) removeEventListener("touchstart", take, true);
  }, true);
  // It became a swipe, or nothing.
  addEventListener("pointercancel", () => void (isBeside = false), true);
}
