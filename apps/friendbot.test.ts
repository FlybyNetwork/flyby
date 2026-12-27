import assert from "node:assert/strict";
import { test } from "node:test";
import { rpc } from "@stellar/stellar-sdk";
import { friendbot, NETWORKS } from "@flyby/sdk";

const account = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

test("an account made from a passkey counts as there when Friendbot refuses", async ({ mock }) => {
  mock.method(globalThis, "fetch", async () => new Response("", { status: 429 }));
  const found = mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: [{}] }));
  await friendbot(NETWORKS.testnet, account);
  found.mock.mockImplementation(async () => ({ entries: [] }));
  await assert.rejects(friendbot(NETWORKS.testnet, account), /refused: 429/);
});
