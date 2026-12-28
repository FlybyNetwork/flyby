export const WAITING = "Waiting for the session";
const SLOW_MS = 2000;

/** The only one to write on this line. It keeps what the page is at, which tap failed and which ones wait too long, and works out from
 * them what to say, so none of them wipes out another. */
export function noticeOn(line: { textContent: string | null }) {
  let doing = "";
  let failed: { after: number; why: string } | undefined;
  let taps = 0;
  /** The taps up to this one are no longer spoken of. */
  let past = 0;
  const slow = new Set<number>();
  function draw() {
    // One that waits since before the failure is no news.
    const isNews = failed && [...slow].every((tap) => tap <= failed!.after);
    const text = isNews ? failed!.why : slow.size ? WAITING : doing;
    // Said again, a screen reader would read it out again.
    if (line.textContent !== text) line.textContent = text;
  }
  return {
    /** What the page is at from here on, or how that ended. */
    say(text: string) {
      doing = text;
      draw();
    },
    /** The same for something new that the visitor began, who has read what stood there. */
    begin(text: string) {
      [doing, failed] = [text, undefined];
      draw();
    },
    /** What the taps were for is over, so whatever becomes of them is no news any more. */
    forget() {
      [failed, past] = [undefined, taps];
      slow.clear();
      draw();
    },
    /** Makes a call, and says if it takes long or fails. Several may be out at once. */
    async tap(work: () => Promise<unknown>, why: (e: unknown) => string) {
      const tap = ++taps;
      const timer = setTimeout(() => {
        if (tap <= past) return;
        slow.add(tap);
        draw();
      }, SLOW_MS);
      const wrong = await work().then(() => undefined, why);
      clearTimeout(timer);
      slow.delete(tap);
      if (tap <= past) return;
      if (wrong !== undefined) failed = { after: taps, why: wrong };
      // An answer to a call from before a failure doesn't make that good.
      else if (failed && tap > failed.after) failed = undefined;
      draw();
    },
  };
}
