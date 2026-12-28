// Which interface cue a moment asks for: a hit or kill confirmed, the menus, a match's
// start and end. Sfx.cue and Sfx.confirmed play them; nothing here makes a sound.

/** What a confirmed hit adds over the hit sound: a head, a kill, or both. */
export type Confirm = "head" | "kill" | "headKill";
export type UiCue = "open" | "close" | "hover" | "click" | "tab" | "step" | "start" | "end";
export type Cue = UiCue;

/** The confirmation a hit asks for over its hit sound; null for a plain hit. */
export const confirmOf = (killed: boolean, head: boolean): Confirm | null =>
  killed ? (head ? "headKill" : "kill") : head ? "head" : null;

/** A match's start and end as the link sees them: start when play follows the break, end when the break follows play.
 *  A match under way at joining, or on coming back to a lost link, is neither. `sawStart`: the match in play, or the
 *  one just ended, was seen starting (not joined part-way). */
export class MatchCues {
  private was: "gone" | "play" | "break" = "gone";
  sawStart = false;
  step(playing: boolean, over: boolean): "start" | "end" | null {
    const was = this.was;
    this.was = !playing ? "gone" : over ? "break" : "play";
    if (this.was === "play" && was !== "play") this.sawStart = was === "break";
    return was === "break" && this.was === "play" ? "start" : was === "play" && this.was === "break" ? "end" : null;
  }
}

/** One frame's cues: a match's start and end. A new session (another `f`) sounds nothing on its first frame. */
export class OnlineCues {
  private match = new MatchCues();
  private seen: object | null = null;
  /** MatchCues.sawStart for this session. */
  get sawStart(): boolean {
    return this.match.sawStart;
  }

  /** `state`: the link's; `f`: the session's fight. */
  step(state: string, f: { readonly nextMatch: number | null }): Cue[] {
    const swapped = f !== this.seen;
    if (swapped) {
      this.seen = f;
      this.match = new MatchCues();
    }
    const cue = this.match.step(state === "playing", f.nextMatch !== null);
    return swapped || !cue ? [] : [cue];
  }
}

/** The cue a pointer or input event on a page element asks for: a hover over a button, a click (a tab's own), a slider's step. */
export function cueOf(type: string, el: Pick<Element, "closest"> | null): UiCue | null {
  if (type === "input") return el?.closest("input[type=range]") ? "step" : null;
  const b = el?.closest("button");
  if (!b || (b as HTMLButtonElement).disabled) return null;
  if (type === "pointerover") return "hover";
  if (type !== "click") return null;
  return b.getAttribute("role") === "tab" ? "tab" : "click";
}

/** Plays the cue each pointer and input event under `root` asks for (cueOf). A hover sounds once per button entered. */
export function uiSounds(root: Pick<EventTarget, "addEventListener">, play: (c: UiCue) => void): void {
  let over: Element | null = null;
  for (const type of ["pointerover", "click", "input"])
    root.addEventListener(type, (e) => {
      const el = e.target as Element | null,
        c = cueOf(type, el);
      if (type === "pointerover") {
        const b = el?.closest?.("button") ?? null;
        if (b === over) return;
        over = b;
      }
      if (c) play(c);
    });
}
