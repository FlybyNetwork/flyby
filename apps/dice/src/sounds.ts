import { type Note, note, startSounds as start } from "../../sounds.ts";

export type Sound = "roll" | "landed" | "gone" | "banked";

/** What an event sounds like. `face` is the side that is on top. */
export function notes(sound: Sound, { face = 2 } = {}): Note[] {
  switch (sound) {
    case "roll":
      return [0, 2, 1, 3].map((step, i) => note(step, i * 0.05, 0.06, 0.05));
    case "landed":
      return [note(1, 0, 0.08, 0.06), note(4 + face, 0.03, 0.3, 0.06)];
    case "gone":
      return [note(5, 0, 0.18, 0.06), note(3, 0.13, 0.18, 0.06), note(0, 0.26, 0.5, 0.06)];
    case "banked":
      return [5, 7, 9, 10].map((step, i) => note(step, i * 0.06, i === 3 ? 0.5 : 0.2, 0.06));
  }
}

export const startSounds = (button: HTMLButtonElement) =>
  start(button, { kept: "dice-sound", asked: ["roll", "banked"], press: "roll", notes });
