import assert from "node:assert/strict";
import { test } from "node:test";
import { allowance, OWN, shelf } from "../src/allowance.ts";

test("one that has used nothing yet may use its whole share at once, whatever the numbers round to", () => {
  for (let most = 1; most <= 120; most++) for (let tokens = 6; tokens <= 20; tokens++) {
    const size = tokens / 20, may = allowance(most / 86_400, most);
    assert(may("1.1.1.1", size, false, size / most), `${tokens} tokens of ${most}`);
    assert(!may("1.1.1.1", size, false, size / most));
  }
});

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

test("nobody loses anything for one who gets no room all the same", () => {
  const dropped: string[] = [];
  const put = shelf(100, 100);
  const add = (who: string, size: number) => put(who, () => dropped.push(who)).add(size);
  for (const who of ["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4"]) for (let i = 0; i < 5; i++) assert(add(who, 5));
  // Once each has lost one of theirs, they hold less than this one asks for, and there still isn't room.
  assert(!add("5.5.5.5", 22));
  assert.deepEqual(dropped, []);
  assert(add("5.5.5.5", 18));
  assert.equal(dropped.length, 4);
});

test("a clock that is set changes nothing, and what is done already leaves nobody more than the most behind", (t) => {
  const [now, real] = [performance.now.bind(performance), Date.now.bind(Date)];
  let passed = 0, ahead = 3_600_000;
  t.mock.method(performance, "now", () => now() + passed);
  t.mock.method(Date, "now", () => real() + ahead);
  const may = allowance(1, 10, 1, 5);
  assert(may("1.1.1.1", 4));
  ahead = 0;
  assert(may("1.1.1.1", 4));
  may("1.1.1.1", 1000, true);
  assert(!may("1.1.1.1", 0));
  passed = 5500;
  assert(may("1.1.1.1", 0));
});

test("a rented range gets four places' worth, however many of its addresses log more than they said", (t) => {
  const now = performance.now.bind(performance);
  let passed = 0;
  t.mock.method(performance, "now", () => now() + passed);
  // In megabytes, as the gateway has it: 10 at once and 0.3 a second for each, a tenth held for each call, and one logged.
  for (const [atOnce, most] of [[1, 40 + 72 + 15], [100, 400]] as const) {
    const bytes = allowance(0.3, 10, 1, Infinity, 12);
    let logged = 0;
    for (let i = 0; i < 240; i++, passed += 250) {
      const held = Array.from({ length: atOnce }, () => bytes.hold(`2001:db8:${atOnce}:${i}`, 0.1));
      for (const settle of held) if (settle) settle(1), logged++;
    }
    assert(logged >= 40 && logged <= most, `${logged} MB in a minute, ${atOnce} at once`);
  }
});

test("what is given back is never more than was taken", () => {
  const bytes = allowance(0.001, 10);
  // Uses up the range.
  for (let i = 0; i < 4; i++) assert(bytes(`2001:db8:1:${i}`, 10));
  for (let i = 10; i < 60; i++) bytes.hold(`2001:db8:1:${i}`, 1, true)!(0);
  assert(!bytes("2001:db8:1:99", 1));
  const settle = bytes.hold("1.1.1.1", 4)!;
  assert(!bytes("1.1.1.1", 7));
  settle(1);
  assert(bytes("1.1.1.1", 9) && !bytes("1.1.1.1", 1));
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
