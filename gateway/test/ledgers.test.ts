// The first ledger after a time, against a pretended Stellar.
// Needs nothing running.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ledgerAfter } from "@flyby/sdk";
import { ledger, serverOf } from "./ledgers.ts";

const OURS = [new Uint8Array(32).fill(9)];

test("the first ledger after a time is found wherever it is, and with few reads", async () => {
  for (const gap of [1000, 5000, 5900]) {
    const all = Array.from({ length: 3000 }, (_, i) => ledger(i + 1, 1_000_000 + i * gap));
    for (const at of [0, 1, 2, 500, 2980, 2990, 2997, 2998]) {
      const asked = { times: 0 }, server = serverOf(all, asked);
      assert.equal((await ledgerAfter(server, all[at]!.closedMs, OURS)).sequence, at + 2, `gap ${gap}, after ${at + 1}`);
      assert.equal((await ledgerAfter(server, all[at + 1]!.closedMs - 1, OURS)).sequence, at + 2);
      assert(asked.times < 200, `gap ${gap}, after ${at + 1}: ${asked.times} reads`);
    }
    assert.equal((await ledgerAfter(serverOf(all), 0, OURS)).sequence, 1, "from before the first one");
  }
});

test("a ledger of a validator that isn't known is passed over", async () => {
  const all = Array.from({ length: 60 }, (_, i) => ledger(i + 1, i * 5000, i > 10 && i < 40 ? 7 : 9));
  assert.equal((await ledgerAfter(serverOf(all), 12 * 5000, OURS)).sequence, 41);
});

test("one that isn't there yet is waited for, and the wait can be called off", async () => {
  const all = [ledger(1, 0)];
  const found = ledgerAfter(serverOf(all), 100, OURS);
  setTimeout(() => all.push(ledger(2, 90), ledger(3, 200)), 20);
  assert.equal((await found).sequence, 3);
  await assert.rejects(ledgerAfter(serverOf(all), 900, OURS, AbortSignal.timeout(50)), /TimeoutError|aborted/);
});

test("a time from before all that the server still has is no guess at the oldest", async () => {
  const all = Array.from({ length: 100 }, (_, i) => ledger(i + 500, 9_000_000 + i * 5000));
  await assert.rejects(ledgerAfter(serverOf(all), 0, OURS), /startLedger/);
});
