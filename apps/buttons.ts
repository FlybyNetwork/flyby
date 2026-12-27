import { NoAnswer } from "@flyby/sdk";

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Disabling the button in focus would lose the keyboard its place, so that one only says that it is off. */
export function able(button: HTMLButtonElement, can: boolean) {
  button.disabled = !can && button !== document.activeElement;
  button.ariaDisabled = String(!can);
}

/** A row of choices, one of them on. As between any radio buttons, Tab goes to that one and the arrow keys to the others.
 * Returns what puts another one on. */
export function choices<T>(group: HTMLElement, all: readonly T[], first: T, name: (one: T) => string, take: (one: T) => void) {
  const row = all.map((one) => {
    const button = document.createElement("button");
    Object.assign(button, { type: "button", role: "radio", textContent: name(one) });
    button.onclick = () => {
      mark(one);
      take(one);
    };
    return button;
  });
  const mark = (on: T) => row.forEach((button, i) => {
    button.ariaChecked = String(all[i] === on);
    button.tabIndex = all[i] === on ? 0 : -1;
  });
  mark(first);
  group.append(...row);
  group.addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    // With a key held it is the browser's: Alt and an arrow go back a page.
    if (!step || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const next = row[(row.indexOf(e.target as HTMLButtonElement) + step + row.length) % row.length]!;
    next.focus();
    next.click();
  });
  return mark;
}

/** What to say of a call that failed. Whoever presses again after one that did land pays twice. */
export const whyNot = (e: unknown) =>
  e instanceof NoAnswer && /session tokens/.test(e.message)
    ? `${e.message}. Look before you try again.`
    : e instanceof NoAnswer
    ? "No answer to that. It may still have gone through, so wait a few seconds and look before you try again."
    : `That did not work: ${(e as Error).message}`;

/** What a template's page does with its buttons: one at a time, and each only while
 * `works` says it makes sense. `drawn` is called after each change of that. */
export function buttons(works: () => string[], drawn: () => void) {
  let busy = false;
  const say = (text: string) => { $("notice").textContent = text; };

  function draw() {
    const now = busy ? [] : works();
    for (const b of document.querySelectorAll<HTMLButtonElement>("button[id]:not(#mute, #account)")) able(b, now.includes(b.id));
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
        say(whyNot(e));
      } finally {
        busy = false;
        draw();
        // The page may have put the button away, and the keyboard's place with it.
        if (held && !button.checkVisibility({ visibilityProperty: true })) {
          $("notice").tabIndex = -1;
          // Or a phone scrolls to it, away from what the button started.
          $("notice").focus({ preventScroll: true });
        } else if (held && document.activeElement === document.body) button.focus({ preventScroll: true });
      }
    });
  }
  return { on, say, draw };
}

/** For what a page shows before the session has answered. A read that began before the answer is older than the guess,
 * and is not to be shown. */
export function guesses() {
  let [open, changes] = [0, 0];
  const guess = {
    begin() {
      open++;
      changes++;
    },
    end() {
      open--;
      changes++;
    },
    /** To take before a read, and to ask `isOld` about after it. */
    get mark() {
      return changes;
    },
    isOld: (mark: number) => open > 0 || mark !== changes,
    /** `undo` takes back what the page shows already. It may have happened without an answer, so the truth is read by `again` in any case. */
    async until(call: () => Promise<unknown>, undo: () => void, again: () => Promise<unknown>) {
      guess.begin();
      try {
        await call();
      } catch (e) {
        guess.end();
        undo();
        again().catch(console.warn);
        throw e;
      }
      guess.end();
      await again();
    },
  };
  return guess;
}
export type Guesses = ReturnType<typeof guesses>;
