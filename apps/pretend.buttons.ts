import { readFileSync } from "node:fs";

/** The buttons that an app's page has from the start, for its tests: a list of their own would not show one that the page forgot. Without the two that aren't its own. */
export const buttonsOf = (app: string) => [...readFileSync(new URL(`./${app}/index.html`, import.meta.url), "utf8").matchAll(/<button\b[^>]*\bid="(\w+)"/g)]
  .map(([, id]) => id!).filter((id) => id !== "account" && id !== "mute");
