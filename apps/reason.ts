import { inspect, stripVTControlCharacters } from "node:util";

const inOneLine = (text: string) => text.split("\n").map((line) => line.trim().replace(/[.:]$/, "")).find(Boolean);

/** What went wrong, for a terminal, in one line that has no full stop. Stellar's client also throws plain objects. It never throws itself. */
export function reasonOf(e: unknown, depth = 0): string {
  if (typeof e !== "object" || !e) return inOneLine(String(e)) ?? "no reason given";
  const { name, message, code, cause } = e as Record<string, unknown>;
  const text = (what: unknown) => (typeof what === "string" || typeof what === "number" ? inOneLine(String(what)) : undefined);
  const said = name === "TimeoutError" ? "no answer in time" : text(message) ?? text(code) ?? (e instanceof Error ? text(name) : undefined)
    ?? inOneLine(inspect(e, { breakLength: Infinity, depth: 1 })) ?? "no reason given";
  // A cause can be the error itself.
  const why = cause && depth < 3 ? reasonOf(cause, depth + 1) : said;
  return said.includes(why) ? said : `${said} (${why})`;
}

/** The last thing that a program said before it ended, without where in the code that was. */
export function lastOf(text: string) {
  const lines = stripVTControlCharacters(text).split("\n");
  // Traces are indented, and what Node adds of its own is no reason.
  const line = lines.findLast((line) => /^[^\s]/.test(line) && /\w/.test(line) && !/^(\(|at |Node\.js v|(file|node):\S+$|\/\S+:\d+$)/.test(line));
  // An error without a trace is printed in brackets. Which ones have none depends on Node's version.
  return line && inOneLine(line.replace(/ \{$/, "").replace(/^\[(\w*(Error|Exception)\b.*)\]$/, "$1").replace(/^(Uncaught )?\w*((Error|Exception)\b( \[\w+\])?| \[\w+\]): /, ""));
}
