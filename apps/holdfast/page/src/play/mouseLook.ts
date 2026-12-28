/** How long play goes on without the mouse before the player is told that a click takes it: a lock asked for comes sooner. */
export const REFUSED_MS = 300;
/** Asks for the mouse as play first shows, while the press on Play still counts as the click a browser wants for it, and
 *  tells whether to say that a click takes it. `wanted`: play is on the screen, and nothing on it has the pointer. */
export class MouseAsk {
  private asked = false;
  private lastAt = 0;
  constructor(private readonly ask: () => void) {}
  refused(wanted: boolean, held: boolean, t: number): boolean {
    if (wanted && !held && !this.asked) {
      this.asked = true;
      this.lastAt = t;
      this.ask();
    }
    if (!wanted || held) this.lastAt = t;
    return t - this.lastAt > REFUSED_MS;
  }
}

let raw = true,
  granted: boolean | null = null;
/** Whether the lock last taken moves in raw counts (true) or the OS's adjusted pixels (false); null before any. */
export const rawInput = (): boolean | null => granted;
/** Takes the mouse with the OS's pointer speed and acceleration left out where the browser allows, else plainly; a
 *  lock already held is left alone, as Chrome reports a re-request as a new lock. */
export function lockPointer(el: Element): Promise<void> {
  if (!el.requestPointerLock || el.ownerDocument?.pointerLockElement === el) return Promise.resolve();
  const plain = () =>
    Promise.resolve(el.requestPointerLock()).then(
      () => {
        granted = false;
      },
      () => {},
    );
  if (!raw) return plain();
  const lock = el.requestPointerLock({ unadjustedMovement: true });
  // A browser that returns no promise predates the option and ignores it.
  if (!(lock instanceof Promise)) {
    raw = false;
    granted = false;
    return Promise.resolve();
  }
  return lock.then(
    () => {
      granted = true;
    },
    (e: unknown) => {
      if (e instanceof DOMException && e.name === "NotSupportedError") raw = false;
      return plain();
    },
  );
}
