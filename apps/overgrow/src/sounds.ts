import { type Note, note, startSounds as start } from "../../sounds.ts";

export type Sound = "plant" | "refused" | "grow" | "won" | "over";

/** What an event sounds like. `gain` is how many cells a seed takes. */
export function notes(sound: Sound, { gain = 9 } = {}): Note[] {
  switch (sound) {
    case "plant":
      // A soft low thud, and a brighter note the more it takes.
      return [note(0, 0, 0.1, 0.07), note(5 + Math.ceil(gain / 2), 0.03, 0.18, 0.05)];
    case "refused":
      return [note(2, 0, 0.09, 0.05), note(0, 0.08, 0.12, 0.05)];
    case "grow":
      return [note(5, 0, 0.12, 0.05), note(7, 0.09, 0.12, 0.05), note(10, 0.18, 0.3, 0.05)];
    case "won":
      return [5, 7, 8, 10, 12, 15].map((step, i) => note(step, i * 0.09, i === 5 ? 0.7 : 0.25, 0.07));
    case "over":
      return [note(5, 0, 0.2, 0.05), note(3, 0.15, 0.35, 0.05)];
  }
}

export const startSounds = (button: HTMLButtonElement) =>
  start(button, { kept: "overgrow-sound", asked: ["plant", "refused"], press: "plant", notes });
