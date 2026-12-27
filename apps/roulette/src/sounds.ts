import { type Note, note, startSounds as start } from "../../sounds.ts";

export type Sound = "chip" | "refused" | "spin" | "tick" | "won" | "back" | "lost" | "cashed";

/** What an event sounds like. `times` is what the bets paid for each dollar on them, `loud` how loud a tick is, up to 1. */
export function notes(sound: Sound, { times = 1, loud = 1 } = {}): Note[] {
  switch (sound) {
    case "chip":
      return [note(12, 0, 0.05, 0.06), note(8, 0.03, 0.09, 0.04)];
    case "refused":
      return [note(2, 0, 0.09, 0.05), note(0, 0.08, 0.12, 0.05)];
    case "spin":
      return [note(3, 0, 0.35, 0.04), note(5, 0.1, 0.35, 0.04), note(8, 0.2, 0.5, 0.03)];
    case "tick":
      return [note(17, 0, 0.03, 0.01 + 0.04 * loud)];
    case "won": {
      // One more note each time the multiple doubles, from three to seven.
      const count = Math.min(7, 3 + Math.floor(Math.log2(Math.max(1, times))));
      return Array.from({ length: count }, (_, i) => note(5 + 2 * i, i * 0.08, i === count - 1 ? 0.6 : 0.2, 0.07));
    }
    case "back":
      return [note(5, 0, 0.12, 0.05), note(5, 0.12, 0.18, 0.05)];
    case "lost":
      return [note(3, 0, 0.18, 0.03), note(0, 0.14, 0.3, 0.03)];
    case "cashed":
      return [5, 8, 10].map((step, i) => note(step, i * 0.04, 0.5, 0.06));
  }
}

/** Makes `button` the mute button and returns what plays a sound. */
export const startSounds = (button: HTMLButtonElement) =>
  start(button, { kept: "roulette-sound", asked: ["chip", "refused"], press: "chip", notes });
