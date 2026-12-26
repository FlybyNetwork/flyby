import { type Note, note, startSounds as start } from "../../sounds.ts";

export type Sound = "up" | "down" | "won" | "back" | "lost" | "collected";

export function notes(sound: Sound): Note[] {
  switch (sound) {
    case "up":
      return [note(5, 0, 0.1, 0.06), note(8, 0.06, 0.18, 0.06)];
    case "down":
      return [note(8, 0, 0.1, 0.06), note(5, 0.06, 0.18, 0.06)];
    case "won":
      return [5, 7, 9, 10, 12].map((step, i) => note(step, i * 0.08, i === 4 ? 0.5 : 0.2, 0.07));
    case "back":
      return [note(5, 0, 0.12, 0.05), note(5, 0.12, 0.18, 0.05)];
    case "lost":
      return [note(3, 0, 0.18, 0.04), note(0, 0.14, 0.35, 0.04)];
    case "collected":
      return [5, 8, 10].map((step, i) => note(step, i * 0.04, 0.5, 0.06));
  }
}

export const startSounds = (button: HTMLButtonElement) =>
  start(button, { kept: "predict-sound", asked: ["up", "down", "collected"], press: "up", notes });
