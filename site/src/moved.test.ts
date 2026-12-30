import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MOVED } from "./moved.ts";

const ids = (path: string) => [...readFileSync(new URL(`..${path}index.html`, import.meta.url), "utf8").matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id!);

test("a section that moved is on its new page, and not on the old one any more", () => {
  for (const [from, sections] of Object.entries(MOVED)) for (const [id, to] of Object.entries(sections)) {
    assert(ids(to).includes(id), `${to}#${id}`);
    assert(!ids(from).includes(id), `${from}#${id}`);
  }
});
