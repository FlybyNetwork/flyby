import { NoAnswer } from "@flyby/sdk";

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Disabling the button in focus would lose the keyboard its place, so that one only says that it is off. */
export function able(button: HTMLButtonElement, can: boolean) {
  button.disabled = !can && button !== document.activeElement;
  button.ariaDisabled = String(!can);
}

/** What a template's page does with its buttons: one at a time, and each only while
 * `works` says it makes sense. `drawn` is called after each change of that. */
export function buttons(works: () => string[], drawn: () => void) {
  let busy = false;
  const say = (text: string) => { $("notice").textContent = text; };

  function draw() {
    const now = busy ? [] : works();
    for (const b of document.querySelectorAll<HTMLButtonElement>("button[id]")) able(b, now.includes(b.id));
    drawn();
  }

  /** `work` returns what to say once it is done, or nothing if its events say it. */
  function on(id: string, doing: string, work: () => Promise<string>) {
    const button = $<HTMLButtonElement>(id);
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      if (busy || button.ariaDisabled === "true") return;
      const held = button === document.activeElement;
      busy = true;
      say(doing);
      draw();
      try {
        const done = await work();
        if (done || $("notice").textContent === doing) say(done);
      } catch (e) {
        // Whoever presses again after a call that did land pays twice.
        say(e instanceof NoAnswer
          ? "No answer to that. It may still have gone through, so wait a few seconds and look before you try again."
          : `That did not work: ${(e as Error).message}`);
      } finally {
        busy = false;
        draw();
        // The page may have put the button away, and the keyboard's place with it.
        if (held && !button.checkVisibility()) {
          $("notice").tabIndex = -1;
          $("notice").focus();
        }
      }
    });
  }
  return { on, say, draw };
}
