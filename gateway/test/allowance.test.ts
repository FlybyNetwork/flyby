import assert from "node:assert/strict";
import { test } from "node:test";
import { OWN, shelf } from "../src/allowance.ts";

test("when a shelf is full, whoever holds the most makes room for one who holds less", () => {
  const dropped: string[] = [];
  const put = shelf(10, 30);
  const add = (who: string, size: number) => put(who, () => dropped.push(who)).add(size);
  for (const who of ["1.1.1.1", "1.1.1.1", "2.2.2.2", "2.2.2.2", "3.3.3.3"]) assert(add(who, who === "2.2.2.2" ? 4 : 5));
  assert(!add("1.1.1.1", 1), "more than one place may have");
  assert(add("4.4.4.4", 7));
  assert.equal(dropped.length, 0);
  assert(add("4.4.4.4", 1));
  assert.equal(dropped.join(), "1.1.1.1");
  // One who would hold as much as the largest does not push it out.
  assert(add("5.5.5.5", 4));
  assert(!add("5.5.5.5", 4));
  // The operator's own programs have their share however full it is, and nobody takes it from them.
  assert(add(OWN, 10));
  assert(add("6.6.6.6", 1));
  assert.deepEqual(dropped.filter((who) => who === OWN), []);
});

test("a range of addresses that holds more than its four places together makes room first, and what is over is counted out", () => {
  const dropped: string[] = [];
  const put = shelf(10, 60);
  const add = (who: string) => {
    const it = put(who, () => dropped.push(who));
    return it.add(8) && it;
  };
  const phones = [1, 2, 3, 4, 5].map((n) => add(`2001:db8:1:${n}`));
  assert.deepEqual(phones.map(Boolean), [true, true, true, true, true]);
  assert(add("1.1.1.1") && add("2.2.2.2"));
  assert(add("3.3.3.3"));
  assert(dropped.length === 1 && dropped[0]!.startsWith("2001:db8:1:"), String(dropped));
  for (const phone of phones) if (phone) phone.end();
  for (let i = 0; i < 4; i++) assert(add(`4.4.4.${i}`));
  assert.equal(dropped.length, 1);
});
