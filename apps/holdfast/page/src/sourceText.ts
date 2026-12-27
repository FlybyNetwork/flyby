import { readFileSync } from "node:fs";

/** A source file as one line, its line breaks, indents and last commas taken out: what a test reads in it holds however the
 *  file is laid out. */
export const sourceText = (url: URL): string =>
  readFileSync(url, "utf8")
    .replace(/\s+/g, " ")
    .replace(/([([]) /g, "$1")
    .replace(/,? ([)\]])/g, "$1")
    .replace(/, }/g, " }");
