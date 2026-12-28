// The tips the loading screen turns through while play loads, naming the keys as they are bound now.
import { keysOf, type ControlSettings } from "../core/settings.ts";
import { keyName } from "./settingsMenu.ts";

export const TIP_MS = 6000;

// `keys` are binds; a tip whose key is unbound is left out.
const TIPS: { keys: string[]; say: (...k: string[]) => string }[] = [
  { keys: ["mantle"], say: (m) => `${m} at a low wall climbs over it.` },
  { keys: ["scoreboard"], say: (t) => `Hold ${t} for the scoreboard.` },
  { keys: [], say: () => "After you come back you are safe for three seconds, or until you shoot." },
  { keys: [], say: () => "Esc opens the menu, with the settings and the keys." },
];

/** The tips for this load. */
export function loadingTips(c: ControlSettings): string[] {
  return TIPS.filter((t) => t.keys.every((k) => keysOf(c.binds, k).length)).map((t) =>
    t.say(...t.keys.map((k) => keyName(keysOf(c.binds, k)[0]))),
  );
}

/** The tip shown `ms` into the load, turning every TIP_MS from the `start`th, so each visit starts on its own. */
export const tipAt = (tips: readonly string[], start: number, ms: number) =>
  tips[(start + Math.floor(ms / TIP_MS)) % tips.length];
