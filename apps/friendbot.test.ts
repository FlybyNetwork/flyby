import assert from "node:assert/strict";
import { test } from "node:test";
import { rpc } from "@stellar/stellar-sdk";
import { FaucetEmpty, friendbot, NETWORKS } from "@flyby/sdk";

const account = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

test("an account made from a passkey counts as there when Friendbot refuses", async ({ mock }) => {
  mock.method(globalThis, "fetch", async () => new Response("", { status: 429 }));
  const found = mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: [{}] }));
  await friendbot(NETWORKS.testnet, account);
  found.mock.mockImplementation(async () => ({ entries: [] }));
  await assert.rejects(friendbot(NETWORKS.testnet, account), FaucetEmpty);
  // Another refusal does not say that it is empty.
  mock.method(globalThis, "fetch", async () => new Response("", { status: 400 }));
  await assert.rejects(friendbot(NETWORKS.testnet, account), (e: Error) => !(e instanceof FaucetEmpty) && /refused: 400/.test(e.message));
});

test("one that hangs is given up on and asked again, unless it made the account all the same", async ({ mock }) => {
  const hangs = async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); };
  const answers = [hangs, hangs, async () => new Response("")];
  const asked = mock.method(globalThis, "fetch", () => answers.shift()!());
  const found = mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: [] as object[] }));
  await friendbot(NETWORKS.testnet, account);
  assert.equal(asked.mock.callCount(), 3);
  found.mock.mockImplementation(async () => ({ entries: [{}] }));
  answers.push(hangs);
  await friendbot(NETWORKS.testnet, account);
  assert.equal(asked.mock.callCount(), 4);
  found.mock.mockImplementation(async () => ({ entries: [] }));
  answers.push(hangs, hangs, hangs, hangs);
  await assert.rejects(friendbot(NETWORKS.testnet, account), /did not answer/);
  assert.equal(asked.mock.callCount(), 8);
});

test("a Friendbot that fails for a moment is asked again", async ({ mock }) => {
  mock.method(globalThis, "setTimeout", (done: () => void) => void queueMicrotask(done));
  const answers = [500, 503, 200];
  const asked = mock.method(globalThis, "fetch", async () => new Response("", { status: answers.shift() }));
  await friendbot(NETWORKS.testnet, account);
  assert.equal(asked.mock.callCount(), 3);
});
