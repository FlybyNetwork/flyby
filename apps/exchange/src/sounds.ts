import { type Note, note, startSounds as start } from "../../sounds.ts";

export type Sound = "placed" | "refused" | "bought" | "sold" | "taken" | "cancelled";

export function notes(sound: Sound): Note[] {
  switch (sound) {
    case "placed":
      return [note(5, 0, 0.07, 0.05)];
    case "refused":
      return [note(2, 0, 0.09, 0.05), note(0, 0.08, 0.12, 0.05)];
    case "bought":
      return [note(7, 0, 0.12, 0.06), note(10, 0.07, 0.35, 0.06)];
    case "sold":
      return [note(10, 0, 0.12, 0.06), note(7, 0.07, 0.35, 0.06)];
    case "taken":
      // Someone came to the player's own offer.
      return [5, 8, 10, 12].map((step, i) => note(step, i * 0.06, i === 3 ? 0.4 : 0.15, 0.06));
    case "cancelled":
      return [note(3, 0, 0.1, 0.04)];
  }
}

export const startSounds = (button: HTMLButtonElement) =>
  start(button, { kept: "exchange-sound", asked: ["placed", "refused", "cancelled"], press: "placed", notes });
