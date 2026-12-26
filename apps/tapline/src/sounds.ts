import { type Note, note, startSounds as start } from "../../sounds.ts";

export type Sound = "tap" | "refused" | "won" | "lost" | "back" | "cashed";

/** What an event sounds like. `times` is what a win paid for each unit staked. */
export function notes(sound: Sound, { row = 0, times = 1 } = {}): Note[] {
  switch (sound) {
    case "tap":
      return [note(5 + (row % 5), 0, 0.12, 0.06)];
    case "refused":
      return [note(2, 0, 0.09, 0.05), note(0, 0.08, 0.12, 0.05)];
    case "won": {
      // One more note each time the multiple doubles, from two to six.
      const count = Math.min(6, 2 + Math.floor(Math.log2(Math.max(1, times))));
      return Array.from({ length: count }, (_, i) => note(5 + 2 * i, i * 0.07, i === count - 1 ? 0.45 : 0.2, 0.07));
    }
    case "lost":
      return [note(row % 3, 0, 0.2, 0.03)];
    case "back":
      return [note(5, 0, 0.12, 0.05), note(5, 0.12, 0.18, 0.05)];
    case "cashed":
      return [5, 8, 10].map((step, i) => note(step, i * 0.04, 0.5, 0.06));
  }
}

/** Makes `button` the mute button and returns what plays a sound. */
export const startSounds = (button: HTMLButtonElement) =>
  start(button, { kept: "tapline-sound", asked: ["tap", "refused"], press: "tap", notes });
