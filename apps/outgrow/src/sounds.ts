import { type Note, note, startSounds as start } from "../../sounds.ts";

export type Sound = "dot" | "split" | "shoot" | "ate" | "eaten" | "in" | "out" | "over";

/** What an event sounds like. `size` is a stake's part that it is worth, `row` how many dots went right before this one. */
export function notes(sound: Sound, { size = 0, row = 0 } = {}): Note[] {
  const up = Math.min(8, Math.round(4 * size));
  switch (sound) {
    case "dot":
      return [note(7 + Math.min(row, 8), 0, 0.05, 0.022)];
    case "split":
      return [note(3, 0, 0.09, 0.06), note(8, 0.03, 0.12, 0.05)];
    case "shoot":
      return [note(6, 0, 0.06, 0.045)];
    case "ate":
      // Low and short, and a note above it for how much it was.
      return [note(0, 0, 0.16, 0.07), note(5 + up, 0.05, 0.22, 0.06)];
    case "eaten":
      return [note(5, 0, 0.14, 0.06), note(2, 0.09, 0.18, 0.06), note(0, 0.2, 0.4, 0.07)];
    case "in":
      return [note(5, 0, 0.1, 0.05), note(8, 0.08, 0.2, 0.05)];
    case "out":
      return [5, 7, 10, 12].map((step, i) => note(step, i * 0.08, i === 3 ? 0.5 : 0.18, 0.06));
    case "over":
      return [note(5, 0, 0.2, 0.05), note(3, 0.15, 0.35, 0.05)];
  }
}

export const startSounds = (button: HTMLButtonElement) =>
  start(button, { kept: "outgrow-sound", asked: ["split", "shoot"], press: "split", notes });
