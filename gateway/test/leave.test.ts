import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, contract, hash, Keypair, nativeToScVal, rpc, scValToNative, SorobanDataBuilder, StrKey, type Transaction, xdr } from "@stellar/stellar-sdk";
import { checkTransfer, dueTo, leave, leaveMessage, NETWORKS, NotOnePasskeys, passkeyOf, putSecret, standIn } from "@flyby/sdk";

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
  let [own, held, later, isThere, opens, closes] = [0n, 0n, 0n, true, 0n, 0];
  let isNew = "";
  let [looks, storage, isDown]: [number, { key: xdr.ScVal; val: xdr.ScVal }[], boolean] = [0, [], false];
  const sent: string[] = [];
  t.mock.method(rpc.Server.prototype, "getLatestLedger", async () => ({ sequence: 10 }));
  t.mock.method(contract.AssembledTransaction, "build", async ({ method, args }: { method: string; args: { toXdr(): Uint8Array }[] }) => {
    const isHeld = [wallet, locked, ...(isNew ? [isNew] : [])].some((to) => Buffer.from(args[2]?.toXdr() ?? []).includes(Buffer.from(standIn(to))));
    if (method === "standing") {
      own += later;
      return { simulation: {}, result: closes ? { closed: false, close_from: closes } : { closed: true } };
    }
    if (method === "account") return { result: { deposited: isHeld ? held : own, result: 0n, paid: 0n } };
    const amount = method === "leave" ? own : held;
    // As Stellar's token says it of an account that isn't open.
    if (amount < opens) {
      const event = { contractId: Buffer.from(StrKey.decodeContract(token)).toString("hex"), body: { v0: { topics: [xdr.ScVal.scvSymbol("error")] } } };
      return { options: { contractId: hub }, simulation: { error: "HostError: Error(Contract, #14)", events: [{ event }] } };
    }
    opens = 0n;
    return { result: { unwrap: () => amount }, signAndSend: async () => (sent.push(method), method === "leave" ? own = 0n : held = 0n, { result: { unwrap: () => amount } }) };
  });
  // A contract with other code than a passkey's account, or none at all.
  t.mock.method(rpc.Server.prototype, "getContractData", async () => {
    looks++;
    if (isDown) throw new Error("503");
    if (!isThere) throw Object.assign(new Error("not found"), { code: 404 });
    return { lastModifiedLedgerSeq: 5, val: { type: "contractData", contractData: { val: { type: "scvContractInstance", instance: { executable: { type: "contractExecutableStellarAsset" }, storage } } } } };
  });
  t.mock.method(rpc.Server.prototype, "getLedgerEntries", async (key: { type: string }) => (
    { entries: key.type === "account" ? [{ val: { type: "account", account: { thresholds: { toBytes: () => [0, 0, 0, 0] }, signers: [] } } }] : [] }));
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
    // They hear it with the first answer, not only once the operator's time is over.
    [own, held, closes] = [50n, 30n, 20];
    const first = await leave(session, { seed, to, payer });
    assert.deepEqual([first.waitFor, first.paid, first.failed.map(({ token }) => token), sent.splice(0)], [{ ledger: 20, seconds: 50 }, [], [token], []]);
    assert.match(first.failed[0]!.why, why);
    assert.deepEqual((await leave(session, { to, payer })).failed, []);
    [own, held, closes] = [0n, 0n, 0];
  }
  await assert.rejects(leave(session, { seed, to: wallet, payer }), NotOnePasskeys);
  // While Stellar can't say whose it is, the player's own stays, and what is held for the address goes there all the same.
  isDown = true;
  await assert.rejects(leave(session, { seed, to: wallet, payer }), /did not say who can spend/);
  [own, held] = [50n, 30n];
  const { paid, failed } = await leave(session, { seed, to: wallet, payer });
  assert.deepEqual([paid, own, sent.splice(0)], [[{ token, amount: 30n }], 50n, ["leave_to"]]);
  assert.match(failed[0]!.why, /did not say who can spend/);
  // Without a key nobody is asked, as nothing depends on it.
  const twice = ["1", 1].map((one) => ({ key: typeof one === "string" ? xdr.ScVal.scvMap([]) : xdr.ScVal.scvU32(one), val: xdr.ScVal.scvMap(
    [xdr.ScVal.scvU32(1), xdr.ScVal.scvString("1")].map((key) => new xdr.ScMapEntry({ key, val: xdr.ScVal.scvVoid() }))) }));
  for (const [down, has] of [[true, []], [false, twice], [false, []]] as const) {
    [isDown, storage, held, looks] = [down, [...has], 30n, 0];
    assert.deepEqual(await leave(session, { to: wallet, payer }), { paid: [{ token, amount: 30n }], failed: [] });
    assert.deepEqual([looks, sent.splice(0)], [0, ["leave_to"]]);
  }
  storage = twice;
  await assert.rejects(passkeyOf(session.network, wallet), NotOnePasskeys);

  // Too little to open an account waits, and the larger part goes first, as it may open it for the other.
  const fresh = Keypair.random().publicKey();
  t.mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: [] }));
  isNew = fresh;
  [own, held, opens] = [3n, 0n, 10n];
  assert.deepEqual((await leave(session, { seed, to: fresh, payer })).failed.map(({ why }) => why), ["The token refused: there is no account yet, and it takes 1 XLM or more to open it"]);
  [own, held] = [0n, 3n];
  assert.match((await leave(session, { seed, to: fresh, payer })).failed[0]!.why, /1 XLM or more to open it\. What the hub holds for it waits there until then$/);
  [own, held] = [3n, 20n];
  assert.deepEqual((await leave(session, { seed, to: fresh, payer })).failed, []);
  assert.deepEqual(sent.splice(0), ["leave_to", "leave"]);
  [own, held] = [0n, 0n];
  t.mock.method(rpc.Server.prototype, "getLedgerEntries", async (key: { type: string }) => (
    { entries: key.type === "account" ? [] : [{}] }));

  // At an exchange nobody could tell whose it is, so it stays in the hub, and the error says until when.
  await assert.rejects(leave(session, { seed, to: locked, payer }), /needs a memo.* Use an account of your own/);
  held = 30n;
  await assert.rejects(leave(session, { seed, to: locked, payer }), /needs a memo.* waits there until its entry config\.memo_required is taken away/);
  assert.deepEqual(sent, []);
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
    await putSecret({ network: NETWORKS.testnet, hub, operator: 1 }, Uint8Array.from({ length: 32 }, (_, i) => i), { get: () => null, set: () => {} });
  } finally {
    globalThis.Buffer = kept;
  }
  const { memo, operations } = xdr.TransactionEnvelope.fromXdr(sent[0]!.toXdr(), "base64").value.tx as xdr.Transaction;
  assert.equal(Buffer.from(memo.toXdr()).toString("hex"), "00000003000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
  assert.equal(operations.length, 1);
  assert.equal((sent[0]!.operations[0] as { destination: string }).destination, owner);
});

test("a missing trustline, or too little to open the account, is told with the first answer and keeps nobody from the wait or the rest", async (t) => {
  const [hub, dollars] = [1, 2].map((n) => StrKey.encodeContract(new Uint8Array(32).fill(n))) as [string, string], network = NETWORKS.testnet;
  const xlm = Asset.native().contractId(network.passphrase), to = Keypair.random().publicKey(), payer = Keypair.random(), seed = new Uint8Array(32).fill(7);
  const session = { network, hub, operator: 1, tokens: [dollars, xlm] }, sent: string[] = [];
  let [due, isOpen, isTrusted, isFrozen, isDown, closed] = [50n, true, false, false, false, false];
  /** What the token refuses to be paid out with, and what it says of the hub. */
  let refusal = 0, ofHub: { isFree: boolean; has: bigint } | "silent" | undefined = { isFree: true, has: 10n ** 9n };
  /** What becomes of a press to close it: `lost` if somebody else was first. */
  let close = "";
  const refuses = (code: number) => ({ options: { contractId: hub }, simulation: { error: `HostError: Error(Contract, #${code})`, events: [{ event: {
    contractId: Buffer.from(StrKey.decodeContract(dollars)).toString("hex"), body: { v0: { topics: [xdr.ScVal.scvSymbol("error")] } } } }] } });
  let ledger = 10;
  t.mock.method(rpc.Server.prototype, "getLatestLedger", async () => ({ sequence: ledger }));
  t.mock.method(rpc.Server.prototype, "getLedgerEntries", async (key: { type: string }) => ({ entries: isOpen && key.type === "account"
    ? [{ val: { type: "account", account: { thresholds: { toBytes: () => [1, 0, 0, 0] }, signers: [] } } }] : [] }));
  t.mock.method(contract.AssembledTransaction, "build", async ({ method, contractId, args }: { method: string; contractId: string; args?: xdr.ScVal[] }) => {
    if (["authorized", "balance"].includes(method) && scValToNative(args![0]!) === hub) {
      if (!ofHub) throw new Error("503");
      if (ofHub === "silent") return new Promise(() => {});
      return { result: method === "balance" ? ofHub.has : ofHub.isFree };
    }
    if (method === "authorized") {
      if (isDown) throw new Error("503");
      return isTrusted ? { simulation: {}, result: !isFrozen } : refuses(13);
    }
    if (method === "standing") return { simulation: {}, result: { closed, close_from: closed ? null : sent.length ? 20 : null } };
    if (method === "account") return { result: { deposited: due, result: 0n, paid: 0n } };
    if (method === "close" && close) {
      closed = close === "lost";
      return { options: { contractId }, result: { unwrap: () => { throw new Error("TooEarly"); } } };
    }
    if (/^leave/.test(method) && refusal) return refuses(refusal);
    return { result: { unwrap: () => due }, signAndSend: async () => (sent.push(method), { result: { unwrap: () => (method === "request_closing" ? 20 : due) } }) };
  });
  // The second look at a trustline comes after five seconds.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const go = async (own: Uint8Array | null = seed) => {
    let isDone = false;
    const left = leave(session, { seed: own ?? undefined, to, payer }).finally(() => (isDone = true));
    left.catch(() => {});
    while (!isDone) {
      await new Promise((done) => setImmediate(done));
      t.mock.timers.tick(1000);
    }
    return left;
  };
  const none = { token: dollars, kind: "missing", why: "The account has no trustline for it yet, and can't be paid without one" };
  // The player's own, and then what the hub holds for the account itself.
  const both = (one: typeof none) => [one, { ...one, why: `${one.why}. What the hub holds for it waits there until then` }];
  assert.deepEqual(await go(), { waitFor: { ledger: 20, seconds: 50 }, paid: [], failed: both(none) });
  assert.deepEqual(sent, ["request_closing"]);
  isOpen = false;
  assert.deepEqual((await go()).failed, [none, { token: xlm, kind: "reserve", why: "There is no account yet, and it takes 1 XLM or more to open it" }].flatMap(both));
  due = 10_000_000n;
  assert.deepEqual((await go()).failed, both(none), "that opens it");
  isDown = true;
  assert.deepEqual((await go()).failed, [], "Stellar doesn't say");
  [isDown, isOpen, isTrusted, isFrozen] = [false, true, true, true];
  const frozen = both({ token: dollars, kind: "frozen", why: "The issuer has frozen it in that account or hasn't allowed the account yet, and it can't be paid until the issuer changes that" });
  assert.deepEqual((await go()).failed, frozen);
  // What only this account can have waits for it.
  assert.deepEqual((await go(null)).failed, [frozen[1]]);
  isFrozen = false;
  assert.deepEqual((await go()).failed, []);

  // Closed by somebody else at the same moment, it pays all the same. One that isn't closed doesn't.
  [ledger, close] = [20, "early"];
  await assert.rejects(go(), /TooEarly/);
  close = "lost";
  assert.deepEqual((await go()).failed, []);
  // Stellar's token has one error for a trustline that is full and a hub that is short, and one for either being frozen.
  const whole = { isFree: true, has: due }, asked = async (code: number, of: typeof ofHub) => {
    [refusal, ofHub] = [code, of];
    return (await go()).failed.filter(({ token }) => token === dollars);
  };
  // What the hub holds for the account itself, and then the player's own.
  const says = (why: string, kind?: string) => [kind ? `${why}. What the hub holds for it waits there until then` : why, why].map((why) => ({ token: dollars, why, ...(kind && { kind }) }));
  assert.deepEqual(await asked(10, whole), says("The token refused: the account's trustline has no room for it", "full"));
  assert.deepEqual(await asked(11, whole), says("The issuer has frozen it in that account or hasn't allowed the account yet, and it can't be paid until the issuer changes that", "frozen"));
  assert.deepEqual(await asked(13, whole), says("The token refused: the account has no trustline for it", "missing"));
  assert.deepEqual(await asked(10, { ...whole, has: due - 1n }), says("The token refused: the hub has too little of it"));
  assert.deepEqual(await asked(11, { ...whole, isFree: false }), says("The token refused: the hub may not use it"));
  for (const [code, of] of [[10, undefined], [11, undefined], [11, "silent"]] as const) assert.deepEqual(await asked(code, of), says("The token refused: Stellar doesn't say whether that is the account's fault or the hub's"));

  // A deposit takes from the account, so the hub can only be frozen.
  const deposit = async (code: number, of: typeof ofHub) => {
    ofHub = of;
    return checkTransfer(network, refuses(code) as never, dollars).then(() => "", (e: Error & { kind?: string }) => [e.message, e.kind]);
  };
  assert.deepEqual(await deposit(10, { isFree: true, has: 0n }), ["The token refused: the balance is too low", undefined]);
  assert.deepEqual(await deposit(11, { isFree: true, has: 0n }), ["The token refused: the account may not use it", "frozen"]);
  assert.deepEqual(await deposit(11, { isFree: false, has: 0n }), ["The token refused: the hub may not use it", undefined]);
});
