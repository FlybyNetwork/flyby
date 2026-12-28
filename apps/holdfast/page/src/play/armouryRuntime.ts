import { artworkLibrary } from "./armouryArtwork.ts";
import type { DisplaySource, PreparedFit } from "./armourySelection.ts";
import { readSupport } from "./armourySupport.ts";

export const DOT_FILES = ["attachments/cts1550", "attachments/SM_Rail_Riser_Cantilever"];
const GRIP = {
  model: "warden",
  frame: "infima_rifle",
  take: "vertical",
  scene: "/models/attachments/SM_Grip_Vertical.glb",
  poses: "/anim/fab-warden-vertical.hfa",
  release: "/anim/warden-support-exit.hfa",
  foreground: [-0.009367, 0.080412, -0.003577],
  contact: "/anim/warden-contact.hfa",
};

/** The parts a gun can carry, each loaded once and kept unless its load fails. */
export function playLibrary(source: DisplaySource) {
  const artwork = artworkLibrary((file) => source.scene("/models/" + file + ".glb"));
  const make: Record<string, () => Promise<Partial<PreparedFit>>> = {
    dot: async () => ({ dot: true, dotModel: await artwork.prepare(DOT_FILES) }),
    "grip-vertical": async () => ({ layers: { support: await readSupport(GRIP, source) } }),
  };
  const parts = new Map<string, Promise<Partial<PreparedFit>>>();
  return {
    async prepare(_id: string, keys: readonly string[]) {
      const items = await Promise.all(
        keys.map((key) => {
          if (!parts.has(key))
            parts.set(
              key,
              make[key]().catch((error) => {
                parts.delete(key);
                throw error;
              }),
            );
          return parts.get(key)!;
        }),
      );
      const fit: PreparedFit = { dot: false };
      for (const item of items) Object.assign(fit, item);
      return { fit };
    },
  };
}
