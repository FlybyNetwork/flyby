import assert from "node:assert/strict";
import { test } from "node:test";
import { hash, StrKey } from "@stellar/stellar-sdk";
import { dueTo, leaveMessage, NETWORKS, standIn } from "@flyby/sdk";

test("a player signs what the hub checks", () => {
  // The hub's own test has the same value.
  const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
  const to = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7));
  const message = leaveMessage({ network: NETWORKS.testnet, hub: contract(1), operator: 5 }, contract(2), Buffer.alloc(32, 3), to);
  assert.equal(Buffer.from(hash(message)).toString("hex"), "869050e72a54f2c6ad077fbe64160c7a99b456a9292250e30421c1b0c00fc1a7");
});

test("a Stellar address has the same stand-in as on the hub and in a session", () => {
  // Their tests have the same two.
  const hex = (address: string) => Buffer.from(standIn(address)).toString("hex");
  assert.equal(hex(StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7))), "fc927bb4a3e5419fc49658671bc16aef7b3f777a081882cc88bf3e90fd253f8f");
  assert.equal(hex(StrKey.encodeContract(Buffer.alloc(32, 7))), "959ff8749a37737d967b850744346a5cedef2528e57ce91b1d50d5af7267fedf");
});

test("a browser, which has no Buffer, can look up what is due to an address", async () => {
  const hub = StrKey.encodeContract(new Uint8Array(32).fill(1)), to = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(7)), kept = globalThis.Buffer;
  try {
    globalThis.Buffer = undefined as never;
    assert.deepEqual(await dueTo({ network: NETWORKS.testnet, hub, operator: 1, tokens: [] }, { seed: new Uint8Array(32).fill(7), to }), []);
  } finally {
    globalThis.Buffer = kept;
  }
});
