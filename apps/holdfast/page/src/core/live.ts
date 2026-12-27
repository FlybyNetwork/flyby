import type { Engine } from "../render/engine.ts";

/** The running game's engine, for play: held in a module, not on the window. */
export const live: { engine?: Pick<Engine, "cut" | "render"> } = {};
