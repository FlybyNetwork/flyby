import assert from "node:assert/strict";
import { test } from "node:test";
import { NETWORKS } from "@flyby/sdk";
import { serverOf } from "./hub.ts";

test("the hub's books are read from Stellar's own server on the test network, whatever server the session names", () => {
  assert.deepEqual(serverOf({ ...NETWORKS.testnet, rpcUrl: "https://operator.example" }), NETWORKS.testnet);
  assert.deepEqual(serverOf(NETWORKS.local), NETWORKS.local);
});
