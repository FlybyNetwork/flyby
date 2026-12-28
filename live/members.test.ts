import assert from "node:assert/strict";
import { test } from "node:test";
import { membersHere } from "./members.ts";

const here = (slot: number) => `http://127.0.0.1:${8790 + 2 * slot}/`;
const addressesOf = (slot: number) => [`https://session.example/council/${slot + 1}/`, here(slot)];
const saved = [0, 1, 2, 3].map((slot) => ({ url: here(slot) }));

test("a new session gets as many members as were asked for", () => {
  assert.deepEqual(membersHere([], 2, addressesOf), { elsewhere: [], members: [0, 1], moved: [], urls: [0, 1].map((slot) => addressesOf(slot)[0]) });
  assert.deepEqual(membersHere([], undefined, addressesOf).members, []);
});

test("the others run on where they were after one was dropped", () => {
  const left = saved.filter((_, i) => i !== 1);
  for (const asked of [undefined, 3]) {
    assert.deepEqual(membersHere(left, asked, addressesOf), { elsewhere: [], members: [0, 2, 3], moved: [], urls: [here(0), here(2), here(3)] });
  }
  // The gateway refuses a list that is not the session's.
  assert.equal(membersHere(left, 4, addressesOf).urls.length, 4);
});

test("a member is known without the last slash of its address too", () => {
  const { members, urls } = membersHere([{ url: here(2).slice(0, -1) }], undefined, addressesOf);
  assert.deepEqual([members, urls], [[2], [here(2)]]);
});

test("a member of someone else's is not started here", () => {
  const other = { url: "https://other.example/" };
  assert.deepEqual(membersHere([other, saved[2]!], undefined, addressesOf), { elsewhere: [other], members: [2], moved: [], urls: [here(2)] });
});

test("a member of ours moved if its slot is empty, not if another's address only looks like it", () => {
  const other = { url: "https://other.example/council/1/" };
  assert.deepEqual(membersHere([saved[0]!, other], undefined, addressesOf).moved, []);
  for (const asked of [undefined, 1]) assert.deepEqual(membersHere([other], asked, addressesOf).moved, [0]);
});
