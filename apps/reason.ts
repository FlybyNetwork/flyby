import { stripVTControlCharacters } from "node:util";

const inOneLine = (text: string) => text.split("\n").map((line) => line.trim().replace(/[.:]$/, "")).find(Boolean);

/** What went wrong, for a terminal, in one line that has no full stop. Stellar's client also throws plain objects. */
export function reasonOf(e: unknown): string {
  if (typeof e !== "object" || !e) return inOneLine(String(e)) ?? "no reason given";
  const { name, message, code, cause } = e as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown };
  const said = name === "TimeoutError" ? "no answer in time" : inOneLine(String(message || code || (e instanceof Error ? name : JSON.stringify(e))))!;
  const why = cause ? reasonOf(cause) : said;
  return said.includes(why) ? said : `${said} (${why})`;
}

/** The last thing that a program said before it ended, without where in the code that was. */
export function lastOf(text: string) {
  const lines = stripVTControlCharacters(text).split("\n");
  // Traces are indented, and what Node adds of its own is no reason.
  const line = lines.findLast((line) => /^[^\s]/.test(line) && /\w/.test(line) && !/^(\(|at |Node\.js v|(file|node):\S+$|\/\S+:\d+$)/.test(line));
  return line && inOneLine(line.replace(/ \{$/, "").replace(/^(Uncaught )?\w*((Error|Exception)\b( \[\w+\])?| \[\w+\]): /, ""));
}
