import { whyNot } from "./why.ts";

export { whyNot };

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Disabling the button in focus would lose the keyboard its place, so that one only says that it is off. */
export function able(button: HTMLButtonElement, can: boolean) {
  button.disabled = !can && button !== document.activeElement;
  button.ariaDisabled = String(!can);
}

/** Where the keyboard goes when what it was on has gone. */
export function toNotice() {
  $("notice").tabIndex = -1;
  // Or a phone scrolls to it, away from what the button started.
  $("notice").focus({ preventScroll: true });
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

/** What there is to say about a budget or the like: `here` while the page shows that one, and `there` while it shows another. */
export interface Said { here: string; there: string }
type Say = (what: string | Said) => void;
/** For a page that may show another one by itself, as when another tab opened that. `now` is the one on show, and `back` says how
 * they get to see the other again, for a press that has to be made there. A contract refuses what is for one that is over as "NotHere". */
export interface Shows { now(): { id: bigint; name: string; over: boolean } | undefined; back: string }

/** What a template's page does with its buttons: one at a time, and each only while
 * `works` says it makes sense. `drawn` is called after each change of that, and told whether one is at work. For `refused` see `whyNot`. */
export function buttons(works: () => string[], drawn: (busy: boolean) => void, refused?: Record<string, string>, shows?: Shows) {
  /** Those at work. */
  const busy = new Set<string>();
  /** What may be pressed while another one is at work. */
  const beside = new Map<string, string[]>();
  const isFree = (id: string) => !busy.size || (busy.size === 1 && !!beside.get(id)?.some((other) => busy.has(other)));
  /** What the notice says, if that is about one of them. */
  let told: { of: { id: bigint; name: string }; what: Said; text: string } | undefined;
  const say = (text: string) => {
    told = undefined;
    $("notice").textContent = text;
  };
  const isTold = () => !!told && $("notice").textContent === told.text;
  const textOf = (of: { id: bigint; name: string }, { here, there }: Said) =>
    (shows!.now()?.id === of.id ? here : there && `About ${of.name}, which isn't the one on this page now: ${there}`);
  const both = (what: string | Said) => (typeof what === "string" ? { here: what, there: what } : what);
  /** The only way that anything is said about one of them, so that nobody takes it for another. */
  const sayOf = (of: { id: bigint; name: string }): Say => (what) => {
    const text = textOf(of, both(what));
    say(text);
    told = { of, what: both(what), text };
  };

  /** The one on show, for as long as it runs. */
  let runs: bigint | undefined;
  function draw() {
    const shown = shows?.now();
    // What was said of it while it ran is no longer so.
    if (shown?.over && shown.id === runs && told?.of.id === runs) {
      if (isTold()) say("");
      told = undefined;
    }
    runs = shown?.over ? undefined : shown?.id;
    // The page may show another one since.
    if (told && isTold() && textOf(told.of, told.what) !== told.text) sayOf(told.of)(told.what);
    const now = works().filter(isFree);
    for (const b of document.querySelectorAll<HTMLButtonElement>("button[id]:not(#mute, #account)")) able(b, now.includes(b.id));
    // A page that fails to draw itself does not take its buttons along.
    try {
      drawn(busy.size > 0);
    } catch (e) {
      console.error(e);
    }
  }

  /** `work` returns what to say once it is done, or nothing if its events say it. `during` has the other buttons that it need not wait for. */
  const on = (id: string, doing: string, work: () => Promise<string>, during?: string[]) => wire(id, doing, () => ({ say: say as Say, work }), during);
  /** The same for what is done to the one on show. `work` is given how to say something about that one. */
  const onShown = (id: string, doing: string, work: (say: Say) => Promise<string | Said>, during?: string[]) => wire(id, doing, () => {
    const of = shows!.now()!, say = sayOf(of);
    return { of, say, work: () => work(say) };
  }, during);
  function wire(id: string, doing: string, begin: () => { of?: { id: bigint; name: string }; say: Say; work: () => Promise<string | Said> }, during: string[] = []) {
    beside.set(id, during);
    const button = $<HTMLButtonElement>(id);
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      if (!isFree(id) || button.ariaDisabled === "true") return;
      const held = button === document.activeElement;
      const { of, say, work } = begin();
      if (!busy.size) say(doing);
      busy.add(id);
      draw();
      try {
        const done = await work();
        // Something else may have been said meanwhile, and stays if there is nothing to add.
        const isFree = ["", doing].includes($("notice").textContent) || (of && told?.of === of && isTold());
        if (isFree || (of ? textOf(of, both(done)) : done)) say(done);
      } catch (e) {
        const why = whyNot(e, refused);
        say(of ? { here: why, there: why === refused?.NotHere ? why : `${why} ${shows!.back}` } : why);
      } finally {
        busy.delete(id);
        draw();
        // The page may have put the button away, and the keyboard's place with it.
        if (held && !button.checkVisibility({ visibilityProperty: true })) {
          toNotice();
        } else if (held && document.activeElement === document.body) button.focus({ preventScroll: true });
      }
    });
  }
  return {
    on, onShown, say, draw,
    /** Which one the notice is about, if it is about one. */
    about: () => (isTold() ? told!.of.id : undefined),
  };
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
