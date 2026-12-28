// A player's red dot and crosshair, for drawing the killer's view in the replay.
import { type CrosshairShape, type HudSettings } from "../core/settings.ts";

/** The settings that draw a sight: the red dot's mark and the crosshair. */
export type SightLook = Pick<HudSettings, "reticle" | "crosshair" | "crosshairAlpha" | keyof CrosshairShape>;
