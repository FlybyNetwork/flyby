/** What people read as the cell game's name. Its folder, its contracts and what a browser keeps for it have its first one, `engulf`. */
export const CELL = "Outgrow";

/** Pages have it as %CELL%. */
export const named = (html: string) => html.replaceAll("%CELL%", CELL);
