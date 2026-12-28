import { type Note, note, startSounds as start } from "../../sounds.ts";

export type Sound = "toss" | "won" | "lost" | "back";

/** What an event sounds like. `row` is how many flips were won in a row. */
export function notes(sound: Sound, { row = 1 } = {}): Note[] {
  switch (sound) {
    case "toss":
      return [note(9, 0, 0.12, 0.05), note(12, 0.03, 0.4, 0.04)];
    // It hits the table, and rings.
    case "won":
      return [note(1, 0, 0.08, 0.06), note(3, 0.09, 0.06, 0.04), ...[4, 6, 8].map((step, i) => note(step + Math.min(row, 6), 0.05 + i * 0.07, i === 2 ? 0.5 : 0.2, 0.05))];
    case "lost":
      return [note(1, 0, 0.08, 0.06), note(3, 0.09, 0.06, 0.04), note(2, 0.12, 0.2, 0.05), note(0, 0.24, 0.45, 0.05)];
    case "back":
      return [note(5, 0, 0.2, 0.05), note(5, 0.15, 0.3, 0.05)];
  }
}

export const startSounds = (button: HTMLButtonElement) =>
  start(button, { kept: "coinflip-sound", asked: ["toss"], press: "toss", notes });
