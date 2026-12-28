let isOn = false;

/** A press beside an open popover closes it, and does nothing else: the browser hands it on to what lies there, which may be a bet. */
export function pressBeside() {
  if (isOn) return;
  isOn = true;
  let isBeside = false;
  const take = (e: Event) => {
    const target = e.target as Element;
    if (e.type === "pointerdown") {
      // A button for one of them opens or closes it by itself.
      isBeside = !!document.querySelector(":popover-open") && !target.closest(":popover-open") && !target.closest("button")?.popoverTargetElement;
    }
    if (!isBeside) return;
    e.stopImmediatePropagation();
    if (e.type !== "click") return;
    e.preventDefault();
    isBeside = false;
  };
  for (const part of ["pointerdown", "mousedown", "click"]) addEventListener(part, take, true);
  // It became a swipe, or nothing.
  for (const end of ["pointercancel", "keydown"]) addEventListener(end, () => void (isBeside = false), true);
}
