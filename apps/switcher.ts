// The list of all apps behind an app's name. preview.ts writes it into the pages.

import { pressBeside } from "./beside.ts";
import "./switcher.css";

const list = document.getElementById("apps-list")!;

list.onkeydown = (e) => {
  // Not for the app's own keys.
  e.stopPropagation();
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const rows = [...list.querySelectorAll("a")], from = rows.indexOf(document.activeElement as HTMLAnchorElement);
  rows.at(from < 0 ? Math.min(step, 0) : (from + step) % rows.length)!.focus();
};
document.addEventListener("focusin", ({ target }) => {
  if (!(target as Element).closest("#apps-list, [data-apps]")) list.hidePopover();
});
pressBeside();
// Safari gives a pressed button no focus, and it is where Escape goes back to.
document.addEventListener("click", ({ target }) => (target as Element).closest<HTMLElement>("[data-apps]")?.focus(), true);
// The browser may keep the page as it is, for whoever comes back to it.
addEventListener("pagehide", () => list.hidePopover());
