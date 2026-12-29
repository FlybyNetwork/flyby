import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const text = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const dollars = (n: string) => `$${Number(n) >= 10 ? Math.round(Number(n)).toLocaleString("en-US") : Number(n) ? n : "0"}`;

/** Of each kind of taker, for each distance: what the maker loses with takers first in half of the ledgers, in all, every 250 ms, and with quicker takers. */
const blocks = text("evidence/quote-case.txt").split("\nTakers with ").slice(1).map((block) =>
  new Map([...block.matchAll(/^ +([\d.]+)%\|(.*)$/gm)].map(([, edge, row]) => [Number(edge), [...row!.matchAll(/([\d.]+) ±/g)].map(([, n]) => dollars(n!))])),
);
const known = new Set(["$1,000", dollars(/or \$([\d.]+) a day/.exec(text("evidence/quote-case.txt"))![1]!), ...blocks.flatMap((block) => [...block.values()].flat())]);
const section = text("site/use/index.html").split('id="how-often"')[1]!.split("</section>")[0]!;

test("the table about moving offers has the figures of its evidence, for takers without costs", () => {
  assert.deepEqual(blocks.map((block) => block.size), [7, 7, 7]);
  const rows = [...section.matchAll(/<tr><td>([\d.]+)%<\/td><td[^>]*>([^<]+)<\/td><td[^>]*>([^<]+)<\/td><\/tr>/g)];
  assert.equal(rows.length, 6);
  for (const [, edge, ledger, session] of rows) {
    const [half, all, quick] = blocks[0]!.get(Number(edge))!;
    assert.deepEqual([ledger, session], [`${half} to ${all}`, quick], `${edge}%`);
  }
});

test("every amount in the text about it is one of its evidence", () => {
  const row = text("evidence/README.md").split("\n").find((line) => line.includes("(quote-case.txt)"))!;
  for (const [where, words] of [["the page", section], ["evidence/README.md", row]] as const) {
    const amounts = words.match(/\$[\d,]+(?:\.\d+)?/g)!.map((one) => one.replace(/,$/, ""));
    assert.ok(amounts.length > 5, where);
    assert.deepEqual(amounts.filter((one) => !known.has(one)), [], where);
  }
});
