// The Keyboard Lock API (navigator.keyboard.lock, Chromium only) holds keys from the browser in full screen the page
// asked for: a tap of Esc reaches the game and keeps full screen and the mouse (a held Esc leaves), and Ctrl+W, Ctrl+T
// and Ctrl+N reach the game (controls.ts keptFromBrowser) in place of closing or opening a tab. Other browsers: nothing.
// https://wicg.github.io/keyboard-lock/ · https://developer.mozilla.org/en-US/docs/Web/API/Keyboard/lock
import { ctrlBound } from "./controls.ts";

/** Escape and the keys Ctrl chords with into the browser's tab keys: W, T and N, and with a Ctrl key bound Tab and F4
 *  (Ctrl+Tab switches tabs, Ctrl+F4 closes one on Windows and Linux). Tab only then: locked, it takes Alt+Tab from Windows. */
export const lockedKeys = (binds: Record<string, string>): string[] => [
  "Escape",
  "KeyW",
  "KeyT",
  "KeyN",
  ...(ctrlBound(binds) ? ["Tab", "F4"] : []),
];

type Keyboard = { lock(codes: string[]): Promise<void>; unlock(): void };
const keyboardOf = (nav: Navigator): Keyboard | null => {
  const k = (nav as { keyboard?: Partial<Keyboard> }).keyboard;
  return typeof k?.lock === "function" && typeof k.unlock === "function" ? (k as Keyboard) : null;
};

/** Whether this browser can hold its own keys from the game in full screen. */
export const canLockKeys = (nav: Navigator = navigator): boolean => keyboardOf(nav) !== null;

// On a Mac, Cmd and not Ctrl closes and opens tabs; Ctrl+Tab still switches them (Chrome's accelerators_cocoa.mm).
export const onMac = (nav: Navigator = navigator): boolean =>
  /mac/i.test((nav as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? nav.platform ?? "");

/** What a rebind from `before` to `after` warns of: a Ctrl key newly on an action, as the browser takes its tab keys
 *  wherever the keys are not locked. */
export function ctrlBindWarning(
  before: Record<string, string>,
  after: Record<string, string>,
  nav: Navigator = navigator,
): string | null {
  if (!Object.entries(after).some(([a, k]) => /^Control(Left|Right)$/.test(k) && before[a] !== k)) return null;
  if (onMac(nav))
    return canLockKeys(nav)
      ? "Ctrl+Tab still switches browser tabs in a window: play in full screen (Graphics)."
      : "While it is held, Tab switches browser tabs in place of showing the scores.";
  return canLockKeys(nav)
    ? "Ctrl+W still closes the tab in a window: play in full screen (Graphics)."
    : "Your browser can't stop Ctrl+W closing the tab while you play; use Chrome or Edge, or pick another key.";
}

/** `ask` locks the keys as full screen is asked for, in the click (the spec's order, and the lock needs the click's user
 *  activation; the browser holds them in full screen only); leaving full screen lets them go. `binds` locks again for new
 *  binds in full screen (call it in the key press that rebinds). `held`: locked now; `worked`: a lock has held on this
 *  page. A refused lock leaves the game as it is without one. `changed` is told when either may have changed. */
export function fullScreenKeys(doc: Document, nav: Navigator = navigator, changed: () => void = () => {}) {
  const k = keyboardOf(nav);
  let asked: string | null = null,
    locked = false,
    worked = false;
  const lock = (keys: string[]) => {
    asked = keys.join();
    k!.lock(keys).then(
      () => {
        if (asked === keys.join()) {
          locked = true;
          worked ||= !!doc.fullscreenElement;
          changed();
        }
      },
      () => {},
    );
  };
  if (k)
    doc.addEventListener("fullscreenchange", () => {
      if (!doc.fullscreenElement) {
        k.unlock();
        asked = null;
        locked = false;
      } else worked ||= locked;
    });
  return {
    ask(binds: Record<string, string>) {
      if (k) lock(lockedKeys(binds));
    },
    binds(binds: Record<string, string>) {
      if (k && asked !== null && doc.fullscreenElement && asked !== lockedKeys(binds).join()) lock(lockedKeys(binds));
    },
    held: () => locked && !!doc.fullscreenElement,
    worked: () => worked,
  };
}
