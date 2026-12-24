import { NoAnswer } from "@flyby/sdk";

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** What a template's page does with its buttons: one at a time, and each only while
 * `works` says it makes sense. `drawn` is called after each change of that. */
export function buttons(works: () => string[], drawn: () => void) {
  let busy = false;
  const say = (text: string) => { $("notice").textContent = text; };

  function draw() {
    const now = busy ? [] : works();
    for (const b of document.querySelectorAll<HTMLButtonElement>("button[id]")) b.disabled = !now.includes(b.id);
    drawn();
  }

  /** `work` may return what to say once it is done. */
  function on(id: string, doing: string, work: () => Promise<string | void>) {
    $(id).addEventListener("click", async (event) => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      say(doing);
      draw();
      try {
        say((await work()) ?? "");
      } catch (e) {
        // Whoever presses again after a call that did land pays twice.
        say(e instanceof NoAnswer
          ? "No answer to that. If it went through, it will show here in a few seconds, so look before you try again."
          : `That did not work: ${(e as Error).message}`);
      } finally {
        busy = false;
        draw();
      }
    });
  }
  return { on, say, draw };
}
