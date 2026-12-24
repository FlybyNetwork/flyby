// Two copies of one session must not both pay. Needs nothing running.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Transaction } from "@stellar/stellar-sdk";
import { Numbers } from "../src/numbers.ts";

test("a session whose accounts another copy uses sends nothing more", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const sent = (source: string, sequence: number) => ({ source, sequence: String(sequence) }) as Transaction;
  const file = join(dir, "numbers.json");
  const numbers = Numbers.open(file, new Map([["G1", 10n], ["G2", 5n]]));
  numbers.sending(sent("G1", 11));
  // The same number again, after a try that was lost.
  numbers.sending(sent("G1", 11));
  numbers.sending(sent("G1", 12));
  assert.throws(() => numbers.sending(sent("G1", 14)), /another copy/);
  assert.throws(() => numbers.sending(sent("G1", 14)), /another copy/);
  numbers.sending(sent("G2", 6));
  assert.throws(() => Numbers.open(file, new Map([["G1", 14n]])), /older copy/);
});

test("a number that could not be written down is written by the next try", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "numbers.json");
  const numbers = Numbers.open(file, new Map([["G1", 10n]]));
  const tx = { source: "G1", sequence: "11" } as Transaction;
  // In the way of the write.
  mkdirSync(`${file}.new`);
  assert.throws(() => numbers.sending(tx));
  rmdirSync(`${file}.new`);
  numbers.sending(tx);
  Numbers.open(file, new Map([["G1", 11n]]));
});
