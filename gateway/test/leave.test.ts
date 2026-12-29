import assert from "node:assert/strict";
import { test } from "node:test";
import { hash, StrKey } from "@stellar/stellar-sdk";
import { leaveMessage, NETWORKS } from "@flyby/sdk";

test("a player signs what the hub checks", () => {
  // The hub's own test has the same value.
  const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
  const to = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7));
  const message = leaveMessage({ network: NETWORKS.testnet, hub: contract(1), operator: 5 }, contract(2), Buffer.alloc(32, 3), to);
  assert.equal(Buffer.from(hash(message)).toString("hex"), "869050e72a54f2c6ad077fbe64160c7a99b456a9292250e30421c1b0c00fc1a7");
});
