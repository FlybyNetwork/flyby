import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

/** Where the computer's time of day is right, and how often. It can be set, so a time that is kept in a file or compared with one there is
 * Stellar's (`clock.time()`), and a wait goes by `performance.now()`. */
const RIGHT: Record<string, [times: number, what: string]> = {
  "backup.ts": [1, "when a copy was made, only shown"],
  "callers.ts": [5, "when each was here, only in memory and told as it is"],
  "catch-up.ts": [4, "how far the blocks, which have this clock's time, are ahead of it"],
  "change-main.ts": [1, "shows about when new keys count"],
  "clock.ts": [4, "the clock of tests and scripts, as whatever keeps a time has to be given one"],
  "council.ts": [1, "how long ago a member refused, by its own computer's word"],
  "exchanges.ts": [7, "the age of prices in memory, and how old the usual distances in its file are: with a wrong one they are learned anew"],
  "gaps.ts": [4, "how far this clock is ahead of the one that nobody sets, and which prices landed at a time in blocks"],
  "index-price.ts": [1, "the age of a price, only in memory"],
  "line.ts": [2, "how long ago a member was heard, only shown"],
  "main.ts": [1, "its log"],
  "member-main.ts": [2, "its log"],
  "member.ts": [10, "the times in blocks, which the operator's computer wrote there, its lists of what it refused, and what it shows"],
  "names.ts": [2, "the time that a player signed with a name, which is the player's own"],
  "plainly.ts": [2, "says the same thing once an hour"],
  "prices.ts": [3, "the age of prices, their order in the feed, and the start of a second"],
  "server.ts": [2, "told with names and with the council, for a page to compare with its own"],
  "services.ts": [4, "timers, which the engine sets by the time in its blocks"],
  "session.ts": [5, "how far this clock is off Stellar's"],
  "stellar.ts": [1, "how long a transaction is good for"],
  "witness-main.ts": [1, "its log"],
};

const src = join(import.meta.dirname, "../src");

test("whatever ends at a time called `end` goes by performance.now(), also in another function", () => {
  const wrong = /\bend\s*(=|[<>]=?)\s*Date\.now|Date\.now\(\)\s*[<>]=?\s*end\b/;
  assert.match("if (Date.now() > end) throw", wrong);
  assert.deepEqual(readdirSync(src).filter((file) => wrong.test(readFileSync(join(src, file), "utf8"))), []);
});

test("the computer's time of day is read only where it does no harm if somebody sets it", () => {
  const found = readdirSync(src).flatMap((file) => {
    const times = readFileSync(join(src, file), "utf8").match(/Date\.now\(\)|Date\.now\b(?!\()|new Date\(\)|\brealClock\b/g)?.length;
    return times ? [[file, times]] : [];
  });
  assert.deepEqual(Object.fromEntries(found), Object.fromEntries(Object.entries(RIGHT).map(([file, [times]]) => [file, times])));
});

test("no wait ends by the time of day, as whoever made its end may have gone by the other clock", () => {
  const src = join(import.meta.dirname, "../src");
  const byDay = /\b(end|deadline) = Date\.now\(\)|Date\.now\(\)[^;\n]*[<>]=? (end|until|deadline)\b/;
  assert.deepEqual(readdirSync(src).filter((file) => byDay.test(readFileSync(join(src, file), "utf8"))), []);
});
