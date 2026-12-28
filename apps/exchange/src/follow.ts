/** Keeps the text that answers a press in view: on a phone it can be below the book, behind the buttons, or far above the one that
 * was pressed. Whoever scrolls or goes on elsewhere is left alone, and a dialog that opens is no elsewhere. */
export function follower(text: HTMLElement, buttons: string, page: EventTarget = window) {
  let isFollowed = false;
  for (const kind of ["click", "wheel", "touchmove"]) page.addEventListener(kind, ({ target }) => {
    const at = target as Element;
    if (at.closest("body > header, main")) isFollowed = kind === "click" && !!at.closest(buttons);
  }, { capture: true, passive: true });
  return {
    /** What they pressed before the sign-in took them away is still to be answered. */
    begin: () => void (isFollowed = true),
    /** For each time that the text changes. */
    show: () => { if (isFollowed) text.scrollIntoView({ block: "nearest" }); },
  };
}
