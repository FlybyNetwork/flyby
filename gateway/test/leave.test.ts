import assert from "node:assert/strict";
import { test } from "node:test";
import { contract, hash, Keypair, rpc, StrKey } from "@stellar/stellar-sdk";
import { dueTo, leave, leaveMessage, NETWORKS, NotOnePasskeys, standIn } from "@flyby/sdk";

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

test("what a key may send anywhere goes to no account that can't send it on, and what the hub holds for that address alone still does", async (t) => {
  const [hub, token, wallet] = [1, 2, 3].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n))) as [string, string, string], locked = Keypair.random().publicKey();
  const session = { network: NETWORKS.testnet, hub, operator: 1, tokens: [token] }, seed = new Uint8Array(32).fill(7), payer = Keypair.random();
  let [own, held, later, isThere, memo] = [0n, 0n, 0n, true, false];
  const sent: string[] = [];
  t.mock.method(contract.AssembledTransaction, "build", async ({ method, args }: { method: string; args: { toXdr(): Uint8Array }[] }) => {
    const isHeld = [wallet, locked].some((to) => Buffer.from(args[2]?.toXdr() ?? []).includes(Buffer.from(standIn(to))));
    if (method === "standing") {
      own += later;
      return { result: { closed: true } };
    }
    if (method === "account") return { result: { deposited: isHeld ? held : own, result: 0n, paid: 0n } };
    const amount = method === "leave" ? own : held;
    return { result: { unwrap: () => amount }, signAndSend: async () => (sent.push(method), method === "leave" ? own = 0n : held = 0n, { result: { unwrap: () => amount } }) };
  });
  // A contract with other code than a passkey's account, or none at all.
  t.mock.method(rpc.Server.prototype, "getContractData", async () => {
    if (!isThere) throw Object.assign(new Error("not found"), { code: 404 });
    return { lastModifiedLedgerSeq: 5, val: { type: "contractData", contractData: { val: { type: "scvContractInstance", instance: { executable: { type: "contractExecutableStellarAsset" }, storage: [] } } } } };
  });
  t.mock.method(rpc.Server.prototype, "getLedgerEntries", async (key: { type: string }) => (
    { entries: key.type === "account" ? [{ val: { type: "account", account: { thresholds: { toBytes: () => [0, 0, 0, 0] }, signers: [] } } }] : memo ? [{}] : [] }));
  for (const [to, why, isMade] of [[wallet, /one passkey alone/, true], [wallet, /no account at this address/, false], [locked, /account is locked/, true]] as const) {
    [own, isThere] = [50n, isMade];
    await assert.rejects(leave(session, { seed, to, payer }), why);
    assert.deepEqual(sent.splice(0), []);
    held = 30n;
    const { paid, failed } = await leave(session, { seed, to, payer });
    assert.deepEqual([paid, failed.length, sent.splice(0), own], [[{ token, amount: 30n }], 1, ["leave_to"], 50n]);
    assert.match(failed[0]!.why, why);
    // Also what is counted for the player only once the operator is closed.
    [own, held, later] = [0n, 30n, 20n];
    assert.deepEqual([(await leave(session, { seed, to, payer })).failed.length, sent.splice(0)], [1, ["leave_to"]]);
    later = 0n;
  }
  await assert.rejects(leave(session, { seed, to: wallet, payer }), NotOnePasskeys);
  // At an exchange nobody could tell whose it is, so it stays in the hub, and the error says until when.
  memo = true;
  await assert.rejects(leave(session, { seed, to: locked, payer }), /needs a memo.* Use an account of your own/);
  held = 30n;
  await assert.rejects(leave(session, { seed, to: locked, payer }), /needs a memo.* waits there until its entry config\.memo_required is taken away/);
  assert.deepEqual(sent, []);
});
