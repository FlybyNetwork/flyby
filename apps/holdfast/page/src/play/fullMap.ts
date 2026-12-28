/** Cancels the browser's own middle press (autoscroll on Windows, paste on Linux) while `inPlay`. */
export function keepMiddle(t: EventTarget, inPlay: () => boolean) {
  for (const type of ["mousedown", "mouseup", "auxclick"])
    t.addEventListener(type, (e) => {
      if ((e as MouseEvent).button === 1 && inPlay()) e.preventDefault();
    });
}
