import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, hash, nativeToScVal, rpc, SorobanDataBuilder, StrKey, type Transaction, xdr } from "@stellar/stellar-sdk";
import { dueTo, leaveMessage, NETWORKS, putSecret, standIn } from "@flyby/sdk";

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

test("a browser puts a secret on Stellar as it is, in the memo of a payment to the operator", async (t) => {
  const owner = StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(7)), hub = StrKey.encodeContract(new Uint8Array(32).fill(1));
  const server = rpc.Server.prototype, sent: Transaction[] = [], kept = globalThis.Buffer;
  const retval = nativeToScVal({ arrivals: 0n, owner, signers: [], threshold: 1 }, { type: { arrivals: ["symbol", "u64"], owner: ["symbol", "address"], signers: ["symbol"], threshold: ["symbol", "u32"] } });
  t.mock.method(server, "simulateTransaction", async () => ({ _parsed: true, id: "1", latestLedger: 1, events: [], minResourceFee: "1", transactionData: new SorobanDataBuilder(), result: { auth: [], retval } }));
  t.mock.method(server, "getAccount", async (id: string) => new Account(id, "7"));
  t.mock.method(server, "getLatestLedger", async () => ({ closeTime: "0" }));
  t.mock.method(server, "sendTransaction", async (tx: Transaction) => (sent.push(tx), { status: "PENDING" }));
  t.mock.method(server, "getTransaction", async () => ({ status: sent.length ? "SUCCESS" : "NOT_FOUND", latestLedgerCloseTime: 0 }));
  // Made while there is a Buffer, as Node's own fetch needs it.
  const answer = new Response("{}");
  t.mock.method(globalThis, "fetch", async () => answer);
  try {
    globalThis.Buffer = undefined as never;
    await putSecret({ network: NETWORKS.testnet, hub, operator: 1 }, Uint8Array.from({ length: 32 }, (_, i) => i));
  } finally {
    globalThis.Buffer = kept;
  }
  const { memo, operations } = xdr.TransactionEnvelope.fromXdr(sent[0]!.toXdr(), "base64").value.tx as xdr.Transaction;
  assert.equal(Buffer.from(memo.toXdr()).toString("hex"), "00000003000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
  assert.equal(operations.length, 1);
  assert.equal((sent[0]!.operations[0] as { destination: string }).destination, owner);
});
