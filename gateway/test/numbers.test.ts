// Two copies of one session must not both pay. Needs nothing running.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { rpc, Transaction } from "@stellar/stellar-sdk";
import { Numbers } from "../src/numbers.ts";

test("a session whose accounts another copy uses sends nothing more", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "flyby-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const used = { G1: 10n, G2: 5n } as Record<string, bigint>;
  const stellar = { getAccount: async (a: string) => ({ sequenceNumber: () => String(used[a]) }) } as unknown as rpc.Server;
  const sent = (source: string, sequence: number) => ({ source, sequence: String(sequence) }) as Transaction;
  const file = join(dir, "numbers.json");
  const numbers = await Numbers.open(file, stellar, ["G1", "G2"]);
  numbers.sending(sent("G1", 11));
  // The same number again, after a try that was lost.
  numbers.sending(sent("G1", 11));
  numbers.sending(sent("G1", 12));
  assert.throws(() => numbers.sending(sent("G1", 14)), /another copy/);
  assert.throws(() => numbers.sending(sent("G1", 14)), /another copy/);
  numbers.sending(sent("G2", 6));
  used.G1 = 14n;
  await assert.rejects(Numbers.open(file, stellar, ["G1"]), /older copy/);
});
