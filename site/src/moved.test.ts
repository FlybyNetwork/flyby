import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MOVED } from "./moved.ts";

const page = (path: string) => readFileSync(new URL(`..${path}index.html`, import.meta.url), "utf8");

test("a section that moved is on its new page, and a line in its place on the old one leads there", () => {
  for (const [from, sections] of Object.entries(MOVED)) for (const [id, to] of Object.entries(sections)) {
    assert(page(to).includes(`id="${id}"`), `${to}#${id}`);
    const [line] = page(from).match(new RegExp(`<(\\w+)[^>]*\\bid="${id}"[^]*?</\\1>`)) ?? [""];
    assert(line.includes(`href="${to}`), `${from}#${id}`);
  }
});
