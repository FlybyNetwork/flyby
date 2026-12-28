import assert from "node:assert/strict";
import { test } from "node:test";
import type { Round } from "@flyby/sdk/bindings/stellar/outgrow/index.js";
import { readRounds, rowOf, sumOf } from "./rounds.ts";

const round: Round = {
  number: 41, ended: 1_798_441_200n, entries: 9, staked: 450_000_000n, given: 123_456_789n, paid: 500_000_000n, left: 73_456_789n, best: 181_999_999n,
  totals: { staked: 21_000_000_000n, given: 6_000_000_000n, paid: 26_926_543_211n },
};
const utc = new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });

test("a round's row has its numbers in XLM, and shows nobody more than there was", () => {
  assert.deepEqual(rowOf(round, utc), ["41", "07:00", "9", "45", "12.34", "50", "7.34", "18.19"]);
});

test("the line below says what the newest round adds up to", () => {
  assert.equal(sumOf([round, { ...round, number: 40, totals: { staked: 0n, given: 0n, paid: 0n } }]), "In all rounds so far, 2,100 XLM came in as stakes, and 600 was put in besides. 2,692.65 went out, and 7.34 was left over after the last round.");
  assert.equal(sumOf([]), "No round has ended yet.");
});

test("the rounds come as the contract has them", async () => {
  const home = { rounds: async () => ({ result: [round] }) } as unknown as Parameters<typeof readRounds>[2];
  assert.deepEqual(await readRounds({} as Parameters<typeof readRounds>[0], "C1", home), [round]);
});
