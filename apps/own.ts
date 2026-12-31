import { existsSync, readdirSync, readFileSync } from "node:fs";

/** The apps of this repository, for whatever goes through all of them. The image copies each one's package.json, so the Dockerfile lists them. */
export const OWN = [...readFileSync(new URL("../Dockerfile", import.meta.url), "utf8").matchAll(/^COPY .*\bapps\/(\w+)\/package\.json /gm)].map(([, name]) => name!).sort();
/** Those that somebody made here with `npm run new`. */
export const MADE = readdirSync(import.meta.dirname).filter((name) => !OWN.includes(name) && existsSync(new URL(`${name}/package.json`, import.meta.url)));
