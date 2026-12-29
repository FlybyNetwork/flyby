/** Keeps the text that answers a press in view: on a phone it can be below the book, behind the buttons, or far above the one that
 * was pressed. Whoever scrolls it away or goes on elsewhere is left alone, and a dialog that opens is no elsewhere. */
export function follower(text: HTMLElement, buttons: string, page: EventTarget = window) {
  let isFollowed = false;
  let isShown = false;
  const begin = (is = true) => { [isFollowed, isShown] = [is, false]; };
  for (const kind of ["click", "wheel", "touchmove", "keydown", "focusin"]) page.addEventListener(kind, ({ target }) => {
    const at = target as Element;
    if (!at.closest("body > header, main")) return;
    const isButton = !!at.closest(buttons);
    if (kind === "click") begin(isButton);
    // The focus comes back to the button once a dialog closes.
    else if (kind !== "focusin" || !isButton) isFollowed = false;
  }, { capture: true, passive: true });
  // By the scrollbar, also that of the panel, or a key while nothing has the focus. What `show` scrolls ends with the text in view.
  page.addEventListener("scroll", () => {
    const { top, bottom } = text.getBoundingClientRect();
    if (isShown && (bottom <= 0 || top >= innerHeight)) isFollowed = false;
  }, { capture: true, passive: true });
  return {
    /** What was pressed before the sign-in took them away is still to be answered, and so is a cancel that failed. */
    begin: () => begin(),
    /** For each time that the text changes. */
    show: () => {
      if (!isFollowed) return;
      text.scrollIntoView({ block: "nearest" });
      isShown = true;
    },
  };
}
