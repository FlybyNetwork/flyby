import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { snippets } from "./snippets.ts";

const root = join(import.meta.dirname, "../..");
/** Without layout, attributes and the marks that make a comment. */
const squeeze = (text: string) =>
  text.replace(/^\s*#\[.*\]$/gm, "").replace(/^\s*(\/\/[/!]?|\/\*\*?|\*(?!\/))|\*\/$/gm, "").replace(/\s+/g, " ").trim();

test("what the docs quote is what the code says", () => {
  const quoted = snippets(readFileSync(join(root, "site/docs/index.html"), "utf8"))
    // The one file the reader writes.
    .filter((s) => s.src && s.src !== "examples/first.ts");
  assert(quoted.length > 15);
  const stale = quoted.flatMap(({ src, code }) => {
    const file = squeeze(readFileSync(join(root, src!.split(",")[0]!), "utf8"));
    return code.split(/\n\s*\n|…/).map(squeeze).filter((part) => !file.includes(part)).map((part) => `${src}: ${part}`);
  });
  assert.deepEqual(stale, []);
});
