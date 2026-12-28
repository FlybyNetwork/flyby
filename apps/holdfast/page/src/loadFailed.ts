import { Lost, mayPass } from "./core/download.ts";
import type { Door } from "./play/frontDoor.ts";
import { RELOAD, tidy } from "./errors.ts";

const FAILED = "The game could not load. Check your internet connection, then try again.";
const serverSays = (status: number) =>
  `The game could not load: its server has a problem (error ${status}). Wait a moment, then try again.`;
const REASON = 120;

const messageOf = (err: unknown) => (err instanceof Error ? err.message || err.name : String(err));
const reasonOf = (err: unknown) => tidy(messageOf(err).split("\n")[0]).slice(0, REASON);

/** What stopped a load, in words for the player: the connection is named only where a download was lost. */
export function failedSaid(err: unknown): string {
  let status = (err as { status?: number } | null)?.status;
  // How Chrome, Firefox and Safari say an import() did not arrive; the status, where one came, is on the page's timings only.
  const code = /dynamically imported module|importing a module script failed/i.test(messageOf(err));
  if (code)
    status = (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
      .filter((e) => e.responseStatus >= 400 && /\.[jt]s$/.test(e.name.replace(/\?.*/, "")))
      .pop()?.responseStatus;
  if (status !== undefined && mayPass(status)) return serverSays(status);
  if (err instanceof Lost || (code && !status)) return FAILED;
  const reason = status ? `a file could not be fetched (error ${status})` : reasonOf(err);
  return `Something in the game went wrong as it started. Try again, and if it happens again, send us this: ${reason}`;
}

/** A button that loads the page again once the site answers; `say` takes why it cannot yet. */
export function reloadButton(label: string, say: (words: string) => void): HTMLButtonElement {
  const again = document.createElement("button"),
    then = `Wait a moment, then press ${label}.`;
  again.className = "hf-btn";
  again.setAttribute("type", "button");
  again.textContent = label;
  again.addEventListener("click", async () => {
    again.disabled = true;
    // Asked first: a reload with no connection leaves the browser's own error page, with no way back.
    const answer = await fetch(location.href, {
      method: "HEAD",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    if (answer?.ok) return location.reload();
    say(
      answer
        ? `The page could not load: its server has a problem (error ${answer.status}). ${then}`
        : `Still no connection. ${then}`,
    );
    again.disabled = false;
  });
  return again;
}

function screen(said: string, label: string): HTMLElement {
  const box = document.createElement("div"),
    words = document.createElement("p");
  box.className = "hf-failed";
  words.setAttribute("role", "alert");
  words.textContent = said;
  box.append(
    words,
    reloadButton(label, (why) => {
      words.textContent = why;
    }),
  );
  return box;
}

/** Says the game did not load, with a button to try again: at the door, and on the loading screen where that shows. */
export function showLoadFailed(door: Door | null, err: unknown): void {
  const drawn = () => screen(failedSaid(err), "Try again");
  door?.fail(drawn());
  const boot = document.getElementById("boot");
  // With no door the loading screen is the only place to say it, so it comes back if it had gone.
  if (!door) boot?.classList.remove("done");
  if (boot && !boot.classList.contains("done")) boot.replaceChildren(drawn());
}

/** Says the page is out of date where the load shows, over play once it has begun, and at the door. */
export function sayReload(door: Door | null): void {
  const boot = document.getElementById("boot");
  if (boot) {
    boot.replaceChildren(screen(RELOAD, "Reload"));
    boot.classList.remove("done");
  }
  door?.fail(screen(RELOAD, "Reload"));
}

/** Says play has stopped on a fault, over the frozen picture. */
export function showStopped(err: unknown): void {
  const boot = document.getElementById("boot");
  boot?.replaceChildren(
    screen(
      `The game ran into a problem and stopped. Reload to play again, and if it happens again, send us this: ${reasonOf(err)}`,
      "Reload",
    ),
  );
  boot?.classList.remove("done");
}

/** How long, and how many, frames drawn must do nothing but fail before play is given up: a few bad ones pass unseen. */
export const STUCK_MS = 1000;
const STUCK_FRAMES = 10;
/** The page's screen frames as play draws them: one inside the frame cap's interval (`cap` frames a second, 0 for none)
 *  is skipped, its time carried into the next. Each fault is thrown on as a page error; `stuck` is told once play is given up. */
export function guarded(
  frame: () => void,
  stuck: (err: unknown) => void,
  cap: () => number,
  now = () => performance.now(),
): () => void {
  let due = 0,
    since: number | null = null,
    failed = 0;
  return () => {
    const at = now(),
      c = cap(),
      gap = c > 0 ? 1000 / c : 0;
    if (gap && at < due - 1) return;
    due = Math.max(due + gap, at);
    try {
      frame();
      since = null;
      failed = 0;
    } catch (err) {
      since ??= at;
      if (++failed >= STUCK_FRAMES && at - since >= STUCK_MS) stuck(err);
      throw err;
    }
  };
}
