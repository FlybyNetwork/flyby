import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, mock, test } from "node:test";
import type { StellarNetwork } from "@flyby/sdk";
import { Account, Address, Asset, contract, Keypair, nativeToScVal, Operation, rpc, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { localStorage } from "./pretend.ts";
import { isRefused, signedIn, whoIs } from "./who.ts";

const net: StellarNetwork = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test SDF Network ; September 2015", friendbot: "http://127.0.0.1:1/friendbot" };
const VERIFIER = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
const CODE = Uint8Array.from("c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1".match(/../g)!, (byte) => parseInt(byte, 16));
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const deployer = Keypair.random().publicKey();
Object.assign(globalThis, { location: { hostname: "localhost" } });

interface Saved { credentialId: string; publicKey: Uint8Array; contractId: string; createdAt: number; nickname?: string }
/** An account that this site made, as Stellar's test network had it on 28 December 2026: its state, its one rule, and the call that made it. */
const REAL = {
  state: "AAAAEwAAAADFFNNepn6uqb/B+zMnhUwMBhEbwd3r1P4hfFBMEAS54QAAAAEAAAADAAAAEAAAAAEAAAABAAAADwAAAAVDb3VudAAAAAAAAAMAAAABAAAAEAAAAAEAAAABAAAADwAAAAZOZXh0SWQAAAAAAAMAAAABAAAAEAAAAAEAAAABAAAADwAAAAxOZXh0U2lnbmVySWQAAAADAAAAAQ==",
  made: "AAAAAwAAAAAAAAAAAAAAAAB+Onv0YiEAygRM9ujrPPTXBqU7uGocHhF/RUOMZXXLNBBHnghw2EGZ4G6AZgp4Zr2mRKp/gDr0/IEhx0W2dWUAAAAAxRTTXqZ+rqm/wfszJ4VMDAYRG8Hd69T+IXxQTBAEueEAAAACAAAAEAAAAAEAAAABAAAAEAAAAAEAAAADAAAADwAAAAhFeHRlcm5hbAAAABIAAAABvkUg8H7m3ggRgNo/CI7GqXXawtX6Y8x9asE/hN0z8ocAAAANAAAAYQTnQEz/iqyUw3aAKgm2Mid60OKw+9IfzLNWwq/1iprXfXSCjeB5rfJeOksTmW+HQ6FpTkJW0WsR3bSbLlYzeGuTkeW9FF7vHRcwtu3MPb9y+D6uq4HolAU2+Z864rklTuUAAAAAAAARAAAAAQAAAAA=",
  address: "CBQ7K36D4NIFTSIYIPNK4HHX7N3ELJXQJNW2ZQRIK64RN6PIXEXREZ67",
  rule: "AAAAEQAAAAEAAAAIAAAADwAAAAxjb250ZXh0X3R5cGUAAAAQAAAAAQAAAAEAAAAPAAAAB0RlZmF1bHQAAAAADwAAAAJpZAAAAAAAAwAAAAAAAAAPAAAABG5hbWUAAAAOAAAACG11bHRpc2lnAAAADwAAAAhwb2xpY2llcwAAABAAAAABAAAAAAAAAA8AAAAKcG9saWN5X2lkcwAAAAAAEAAAAAEAAAAAAAAADwAAAApzaWduZXJfaWRzAAAAAAAQAAAAAQAAAAEAAAADAAAAAAAAAA8AAAAHc2lnbmVycwAAAAAQAAAAAQAAAAEAAAAQAAAAAQAAAAMAAAAPAAAACEV4dGVybmFsAAAAEgAAAAG+RSDwfubeCBGA2j8IjsapddrC1fpjzH1qwT+E3TPyhwAAAA0AAABhBOdATP+KrJTDdoAqCbYyJ3rQ4rD70h/Ms1bCr/WKmtd9dIKN4Hmt8l46SxOZb4dDoWlOQlbRaxHdtJsuVjN4a5OR5b0UXu8dFzC27cw9v3L4Pq6rgeiUBTb5nzriuSVO5QAAAAAAAA8AAAALdmFsaWRfdW50aWwAAAAAAQ==",
};
type Rule = Record<"context_type" | "policies" | "signer_ids" | "signers" | "valid_until", unknown>;

/** What this browser keeps of passkeys, and what the device answers. */
const saved = new Map<string, Saved>();
let next: { credential: Saved } | Error;
let answer: { credentialId: string; rawResponse: { response: object } };
let options: Record<string, unknown>;
/** How the last approval was asked for. */
let signed: object | undefined;
/** Once the person confirmed it on their device. */
let confirmed: Promise<void> | undefined;

const func = Operation.invokeContractFunction({ contract: Asset.native().contractId(net.passphrase), function: "make", args: [] })
  .body;
const relayerPayload = { func: (func as { invokeHostFunctionOp: { hostFunction: { toXdr(as: string): string } } }).invokeHostFunctionOp.hostFunction.toXdr("base64"), auth: [] };

/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
modules.module("smart-account-kit", {
  namedExports: {
    IndexedDBStorage: class {
      get = async (id: string) => saved.get(id) ?? null;
      getAll = async () => [...saved.values()];
      save = async (one: Saved) => void saved.set(one.credentialId, one);
      delete = async (id: string) => void saved.delete(id);
    },
    SmartAccountKit: class {
      deployerPublicKey = deployer;
      told = (_: { credential: Saved }) => {};
      constructor(given: Record<string, unknown>) { options = given; }
      events = { on: (_: string, told: typeof this.told) => { this.told = told; } };
      createWallet = async (_: string, _user: string, { nickname }: { nickname: string }) => {
        await confirmed;
        if (next instanceof Error) throw next;
        next.credential.nickname = nickname;
        saved.set(next.credential.credentialId, next.credential);
        this.told(next);
        throw new Error("Stellar is slow");
      };
      authenticatePasskey = async () => answer;
      setConnectedState() {}
      sign = async (_: unknown, how: object) => void (signed = how);
      credentials = { deploy: async (id: string) => {
        if (!saved.has(id)) throw new Error("not in storage");
        return { relayerPayload };
      } };
    },
  },
});
const { createPasskey, findPasskey, NoAccount, notRefused, NotTheirs, prove, ready, readyBehind, seenLately, takesPayment } = await import("./passkey.ts");
const { WalletError } = await import("./wallet.ts");

/** Stellar as far as a passkey's account needs it. */
function stellar() {
  const seen = {
    sent: 0, made: undefined as Uint8Array | undefined, isDown: false, code: CODE, fee: "100", gifts: [] as string[],
    counts: { Count: 1, NextId: 1, NextSignerId: 1 } as Record<string, number>, rule: {} as Partial<Rule>,
    /** What happened in the ledger that changed the account last, which Stellar may have forgotten. */
    last: { ledger: 5, events: [] as [ledger: number, tx: string][], envelope: "" }, real: undefined as typeof REAL | undefined,
  };
  const now = () => Math.floor(Date.now() / 1000);
  const { prototype } = rpc.Server;
  const reach = <T>(give: () => T) => async () => {
    if (seen.isDown) throw new Error("no connection");
    return give();
  };
  mock.method(globalThis, "fetch", async (url: string) => reach(() => (seen.gifts.push(new URL(url).searchParams.get("addr")!), { ok: true }))());
  mock.method(prototype, "getAccount", async (address: string) => reach(() => new Account(address, "1"))());
  mock.method(prototype, "getLatestLedger", reach(() => ({ closeTime: String(now()), sequence: 1000 })));
  mock.method(prototype, "getSACBalance", reach(() => ({})));
  mock.method(prototype, "prepareTransaction", async (tx: { fee: string }) => {
    Object.defineProperty(tx, "fee", { value: seen.fee });
    return tx;
  });
  mock.method(prototype, "getContractData", reach(() => {
    if (seen.real) return { lastModifiedLedgerSeq: seen.last.ledger, val: { type: "contractData", contractData: { val: xdr.ScVal.fromXdr(seen.real.state, "base64") } } };
    if (!seen.made) throw Object.assign(new Error("not found"), { code: 404 });
    const storage = Object.entries(seen.counts).map(([name, count]) => ({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]), val: nativeToScVal(count, { type: "u32" }) }));
    return { lastModifiedLedgerSeq: seen.last.ledger, val: { type: "contractData", contractData: { val: { type: "scvContractInstance", instance: { executable: { type: "contractExecutableWasm", wasmHash: { toBytes: () => seen.code } }, storage } } } } };
  }));
  mock.method(contract.AssembledTransaction, "build", async ({ method }: { method: string }) => {
    assert.equal(method, "get_context_rule");
    if (seen.real) return { result: scValToNative(xdr.ScVal.fromXdr(seen.real.rule, "base64")) };
    return { result: { context_type: ["Default"], policies: [], signer_ids: [0], signers: [["External", VERIFIER, seen.made]], valid_until: null, ...seen.rule } };
  });
  mock.method(prototype, "getHealth", reach(() => ({ oldestLedger: 100 })));
  mock.method(prototype, "getEvents", async ({ startLedger, endLedger, cursor, limit }: { startLedger?: number; endLedger?: number; cursor?: string; limit: number }) => {
    assert(!cursor || !endLedger, "Stellar takes one of the two");
    // It looks through a part of the ledgers at a time.
    const from = cursor ? Number(BigInt(cursor.split("-")[0]!) >> 32n) : startLedger!, to = endLedger ?? from + 150;
    const skip = Number(cursor?.split("-")[1] ?? 0);
    const found = seen.last.events.filter(([ledger]) => ledger >= from && ledger < to);
    const events = found.slice(skip, skip + limit).map(([ledger, txHash]) => ({ ledger, txHash }));
    const isMore = found.length > skip + limit;
    return { events, cursor: `${BigInt(isMore ? from : to) << 32n}-${isMore ? skip + limit : 0}` };
  });
  mock.method(prototype, "getTransaction", async (hash: string) => reach(() => (seen.last.events.some(([, tx]) => tx === hash)
    ? { status: seen.last.envelope ? "SUCCESS" : "NOT_FOUND", oldestLedger: 100, envelopeXdr: seen.last.envelope }
    : { status: seen.sent ? "SUCCESS" : "NOT_FOUND", latestLedgerCloseTime: now() }))());
  return seen;
}

/** A passkey as a device makes it. */
async function device(id = crypto.getRandomValues(new Uint8Array(16))) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const der = (number: Uint8Array) => {
    let digits = number.slice(number.findIndex(Boolean));
    if (digits[0]! & 0x80) digits = Uint8Array.from([0, ...digits]);
    return [2, digits.length, ...digits];
  };
  const answers = async () => {
    const data = crypto.getRandomValues(new Uint8Array(37));
    const about = new TextEncoder().encode('{"type":"webauthn.get"}');
    const signed = Uint8Array.from([...data, ...new Uint8Array(await crypto.subtle.digest("SHA-256", about))]);
    const plain = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, signed));
    const both = [...der(plain.slice(0, 32)), ...der(plain.slice(32))];
    return { credentialId: text(id), rawResponse: { response: { authenticatorData: text(data), clientDataJSON: text(about), signature: text(Uint8Array.from([48, both.length, ...both])) } } };
  };
  return { id, publicKey, signer: Uint8Array.from([...publicKey, ...id]), answers };
}
type Device = Awaited<ReturnType<typeof device>>;

/** Has the device's passkey made in this browser, with whatever address the kit gives it. */
async function made({ id, publicKey }: Device) {
  next = { credential: { credentialId: text(id), publicKey, contractId: Address.contract(crypto.getRandomValues(new Uint8Array(32))).toString(), createdAt: 1 } };
  return createPasskey(net, "App");
}

beforeEach(() => saved.clear());

test("the address is there as soon as the browser made the passkey, though Stellar does not answer", async () => {
  stellar().isDown = true;
  const who = await made(await device());
  assert.equal(who.how, "passkey");
  assert.equal(options.rpId, "localhost");
  assert.equal(options.indexerUrl, false, "no outside service");
  await assert.rejects(ready(net, "App", who), /no connection/);
});

test("an account whose making failed is made on the next need, and never twice", async () => {
  const seen = stellar();
  const one = await device();
  const who = await made(one);
  const send = mock.method(rpc.Server.prototype, "sendTransaction", async () => { throw new Error("no connection"); });
  await assert.rejects(ready(net, "App", who));
  send.mock.mockImplementation(async () => {
    seen.sent++;
    seen.made = one.signer;
    return { status: "PENDING" } as never;
  });
  const [first, second] = await Promise.all([ready(net, "App", who), ready(net, "App", who)]);
  assert.equal(first.address, who.address);
  assert.equal(second, first);
  assert.equal(seen.sent, 1);
  assert.deepEqual(Object.keys(localStorage).filter((key) => key.includes(who.address)), [`passkey-proven-${who.address}`, `passkey-checked-${who.address}`], "nothing is left to do");
  // A page opened later has none of this in its memory.
  const again = "./passkey.ts?later";
  const { ready: later } = (await import(again)) as typeof import("./passkey.ts");
  await later(net, "App", who);
  assert.equal(seen.sent, 1);
});

test("an account that somebody else made at the passkey's address is not taken for the player's", async () => {
  const seen = stellar();
  const [mine, theirs] = [await device(), await device()];
  const who = await made(mine);
  seen.made = Uint8Array.from([...theirs.publicKey, ...mine.id]);
  await assert.rejects(ready(net, "App", who), NotTheirs);
  saved.clear();
  answer = await mine.answers();
  localStorage.removeItem("flyby-refused");
  const { address, key } = await findPasskey(net, "App");
  assert(isRefused(address));
  assert.notEqual(key, Buffer.from(theirs.publicKey).toString("base64url"), "never with the other's key");
  seen.made = mine.signer;
  seen.code = new Uint8Array(32);
  localStorage.removeItem("flyby-refused");
  assert(isRefused((await findPasskey(net, "App")).address));
});

test("an account that somebody made with rules of their own is refused in plain words, and nothing is paid in", async () => {
  const other = Keypair.random().publicKey();
  const changes: [what: string, rule: Partial<Rule>, counts?: Record<string, number>][] = [
    ["a policy", { policies: [VERIFIER] }],
    ["a policy that was there once", {}, { Count: 1, NextId: 1, NextPolicyId: 1, NextSignerId: 1 }],
    ["a second rule", {}, { Count: 2, NextId: 2, NextSignerId: 1 }],
    ["a second rule that was there once", {}, { Count: 1, NextId: 2, NextSignerId: 1 }],
    ["another signer that was there once", { signer_ids: [1] }],
    ["an end", { valid_until: 9_000_000 }],
    ["a rule for one contract only", { context_type: ["CallContract", VERIFIER] }],
    ["no signer", { signers: [] }],
    ["a signer that is no passkey", { signers: [["Delegated", other]] }],
    ["another contract to check the passkey", { signers: [["External", Asset.native().contractId(net.passphrase), new Uint8Array(81)]] }],
  ];
  for (const [what, rule, counts] of changes) {
    const seen = stellar();
    const mine = await device();
    const who = await made(mine);
    Object.assign(seen, { made: mine.signer, rule, ...(counts && { counts }) });
    const refused = (e: Error) => e instanceof NotTheirs && e.message.startsWith("Somebody else may be able to spend");
    answer = await mine.answers();
    const found = await findPasskey(net, "App");
    assert(isRefused(found.address), what);
    notRefused(who.address);
    await assert.rejects(ready(net, "App", who), refused, what);
    assert.throws(() => notRefused(who.address), refused, what);
    assert.deepEqual([seen.sent, seen.gifts.includes(who.address)], [0, false], what);
    // Stellar has forgotten why, or somebody has put it back.
    Object.assign(seen, { rule: {}, counts: { Count: 1, NextId: 1, NextSignerId: 1 } });
    await assert.rejects(ready(net, "App", who), refused, what);
    assert.deepEqual([seen.sent, seen.gifts.includes(who.address)], [0, false], what);
    mock.restoreAll();
  }
});

test("an account that was changed after it was made, or not made as ours are, is refused as long as Stellar remembers", async () => {
  const one = await device();
  const sent = (wasmHash: Uint8Array, id = one.id) => new TransactionBuilder(new Account(deployer, "1"), { fee: "100", networkPassphrase: net.passphrase })
    .addOperation(Operation.createCustomContract({ address: Address.fromString(deployer), wasmHash, salt: createHash("sha256").update(id).digest(), constructorArgs: [] }))
    .setTimeout(60).build().toXdr();
  const other = new TransactionBuilder(new Account(deployer, "1"), { fee: "100", networkPassphrase: net.passphrase })
    .addOperation(Operation.invokeContractFunction({ contract: VERIFIER, function: "make", args: [] })).setTimeout(60).build().toXdr();
  type Last = { ledger: number; events: [number, string][]; envelope: string };
  const [ours, twice]: [Last, [number, string][]] = [{ ledger: 500, events: [[500, "a"], [500, "a"]], envelope: sent(CODE) }, [[500, "a"], [500, "a"]]];
  const tries: [what: string, last: Last, says?: RegExp | typeof NotTheirs][] = [
    ["ours", ours],
    ["ours, touched by others or brought back later", { ...ours, ledger: 900 }],
    ["ours, from before Stellar's memory", { ledger: 100, events: [], envelope: "" }],
    ["ours, from before that and brought back since", { ledger: 900, events: [], envelope: "" }],
    ["other code first", { ...ours, envelope: sent(new Uint8Array(32)) }, NotTheirs],
    ["changed by a call", { ...ours, envelope: other }, NotTheirs],
    ["changed once more in the same ledger", { ...ours, events: [...twice, [500, "b"]] }, NotTheirs],
    ["changed in the same ledger, behind many events", { ...ours, events: [...Array(40).fill([500, "a"]), [500, "b"]] }, NotTheirs],
    ["changed later, and touched after that", { ...ours, ledger: 900, events: [...twice, [700, "b"]] }, NotTheirs],
    ["changed later alone", { ...ours, ledger: 700, events: [...twice, [700, "b"]] }, NotTheirs],
    ["another account's making", { ...ours, envelope: sent(CODE, new Uint8Array(16)) }, NotTheirs],
    ["no transaction", { ...ours, envelope: "" }, /does not have the transaction/],
  ];
  for (const [what, last, says] of tries) {
    Object.assign(stellar(), { made: one.signer, last });
    answer = await one.answers();
    const found = findPasskey(net, "App");
    if (says instanceof RegExp) await assert.rejects(found, says, what);
    else assert.equal(isRefused((await found).address), !!says, what);
    localStorage.removeItem("flyby-refused");
    mock.restoreAll();
  }
});

test("an account that is changed while the page is open is refused at the next need, and signs nothing any more", async () => {
  const seen = stellar();
  const mine = await device();
  const who = await made(mine);
  seen.made = mine.signer;
  const signer = await ready(net, "App", who);
  seen.rule = { policies: [VERIFIER] };
  const now = Date.now();
  mock.method(Date, "now", () => now + 61_000);
  await assert.rejects(ready(net, "App", who), NotTheirs);
  signed = undefined;
  await assert.rejects(signer.approve({} as never), NotTheirs);
  assert.equal(signed, undefined);
});

test("a withdrawal to an account that was theirs before needs no answer from Stellar, and none needs Friendbot's", async () => {
  const seen = stellar();
  const mine = await device();
  const who = await made(mine);
  seen.made = mine.signer;
  seen.isDown = true;
  await assert.rejects(takesPayment(net, "App", who), /no connection/, "nobody knows whose it is");
  seen.isDown = false;
  await takesPayment(net, "App", who);
  assert.deepEqual(seen.gifts, []);
  seen.isDown = true;
  await takesPayment(net, "App", who);
  // Nor does it wait long for a server that says nothing at all.
  mock.method(rpc.Server.prototype, "getContractData", () => new Promise(() => {}));
  mock.timers.enable({ apis: ["setTimeout"] });
  const silent = takesPayment(net, "App", who);
  mock.timers.tick(5000);
  await silent;
  mock.timers.reset();
  mock.restoreAll();
  Object.assign(stellar(), { made: mine.signer, rule: { policies: [VERIFIER] } });
  await assert.rejects(takesPayment(net, "App", who), NotTheirs);
  await assert.rejects(takesPayment(net, "App", who), NotTheirs, "also from memory");
});

test("a log-in that finds the account theirs is enough for a withdrawal without Stellar", async () => {
  const seen = stellar();
  const mine = await device();
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App");
  seen.isDown = true;
  await takesPayment(net, "App", who);
});

test("what one app has found is enough for a withdrawal in another one while Stellar is down, until the account is refused", async () => {
  const seen = stellar();
  const mine = await device();
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App"), place = `passkey-checked-${who.address}`;
  signedIn({ address: who.address, how: "passkey", id: who.id, key: who.key! });
  // Another app has no note of its own, and gets nowhere before one has looked.
  localStorage.removeItem(place);
  seen.isDown = true;
  await assert.rejects(takesPayment(net, "App", who), /no connection/);
  seen.isDown = false;
  await takesPayment(net, "App", who);
  localStorage.removeItem(place);
  seen.isDown = true;
  await takesPayment(net, "App", who);
  assert.equal(localStorage.getItem(place), null, "it still looks for itself");
  Object.assign(seen, { isDown: false, rule: { policies: [VERIFIER] } });
  await assert.rejects(takesPayment(net, "App", who), NotTheirs);
  assert(!whoIs()!.isSeen);
  signedIn();
});

test("whoever was signed in before is looked at once in each app, and no money is waited for then", async () => {
  const seen = stellar();
  const mine = await device();
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App");
  localStorage.removeItem(`passkey-checked-${who.address}`);
  await readyBehind(net, "App", who);
  seen.isDown = true;
  await takesPayment(net, "App", who);
  await seenLately(net, "App", who);
  localStorage.removeItem(`passkey-checked-${who.address}`);
  await assert.rejects(seenLately(net, "App", who), /no connection/);
  Object.assign(seen, { isDown: false, rule: { policies: [VERIFIER] } });
  await assert.rejects(seenLately(net, "App", who), NotTheirs);
  assert.deepEqual([seen.sent, seen.gifts], [0, []]);
});

test("what goes to an account later on has Stellar asked again once an hour, and a refused one has no note of being theirs", async () => {
  const seen = stellar();
  const mine = await device();
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App");
  seen.rule = { policies: [VERIFIER] };
  await seenLately(net, "App", who);
  const now = Date.now();
  mock.method(Date, "now", () => now + 3_600_000);
  await assert.rejects(seenLately(net, "App", who), NotTheirs);
  assert.equal(localStorage.getItem(`passkey-checked-${who.address}`), null);
});

test("an account is made only for a key that its passkey has shown here, whatever the shared sign-in says", async () => {
  const seen = stellar();
  const [mine, theirs] = [await device(), await device()];
  answer = await mine.answers();
  seen.made = mine.signer;
  const who = await findPasskey(net, "App"), notes = () => Object.keys(localStorage).filter((key) => key.includes(who.address));
  // Another app of ours, which has only the sign-in.
  for (const key of notes()) localStorage.removeItem(key);
  seen.made = undefined;
  for (const one of [who, { ...who, key: text(theirs.publicKey) }]) {
    for (const asks of [takesPayment, ready]) await assert.rejects(asks(net, "App", one), /this app needs your passkey to make it\. Nothing was sent\./);
  }
  assert.deepEqual([seen.sent, saved.size], [0, 0]);
  answer = await mine.answers();
  await assert.rejects(prove(net, "App", { ...who, key: text(theirs.publicKey) }), /isn't the passkey of this account, so nothing was sent/);
  answer = await theirs.answers();
  await assert.rejects(prove(net, "App", who), /isn't the passkey of this account, so nothing was sent/);
  assert.deepEqual(notes(), []);
  answer = await mine.answers();
  await prove(net, "App", who);
  answer = undefined as never;
  await prove(net, "App", who);
  // Somebody else has made it, and the sign-in names their key.
  seen.made = Uint8Array.from([...theirs.publicKey, ...mine.id]);
  await assert.rejects(takesPayment(net, "App", { ...who, key: text(theirs.publicKey) }), NotTheirs);
  localStorage.removeItem("flyby-refused");
  seen.made = undefined;
  mock.method(rpc.Server.prototype, "sendTransaction", async () => {
    seen.sent++;
    seen.made = mine.signer;
    return { status: "PENDING" };
  });
  await takesPayment(net, "App", who);
  assert.deepEqual([seen.sent, [...saved.values()].map(({ publicKey }) => text(publicKey))], [1, [who.key]]);
});

test("one who has just made a passkey hears at once that somebody else made its account", async () => {
  const seen = stellar();
  const mine = await device();
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App");
  localStorage.removeItem(`passkey-checked-${who.address}`);
  localStorage.setItem(`passkey-unmade-${who.address}`, "yes");
  seen.rule = { policies: [VERIFIER] };
  mock.timers.enable({ apis: ["setTimeout"] });
  let isOver = false;
  void readyBehind(net, "App", who).then(() => { isOver = true; });
  mock.timers.tick(0);
  for (let i = 0; i < 10; i++) await new Promise((done) => setImmediate(done));
  mock.timers.reset();
  assert.deepEqual([isRefused(who.address), isOver], [true, true]);
});

test("an account that nobody could look at when its player came is looked at again soon", async () => {
  const seen = stellar();
  const mine = await device();
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App");
  localStorage.removeItem(`passkey-checked-${who.address}`);
  seen.isDown = true;
  mock.timers.enable({ apis: ["setTimeout"] });
  const turns = async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done)); };
  const behind = readyBehind(net, "App", who);
  mock.timers.tick(0);
  await turns();
  seen.isDown = false;
  mock.timers.tick(2000);
  await behind;
  mock.timers.reset();
  seen.isDown = true;
  await seenLately(net, "App", who);
});

test("whoever this app knows logs in while Stellar says nothing, and nobody else does", async () => {
  const seen = stellar();
  const mine = await device();
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App"), place = `passkey-checked-${who.address}`, note = localStorage.getItem(place);
  seen.isDown = true;
  assert.deepEqual(await findPasskey(net, "App"), who);
  mock.method(rpc.Server.prototype, "getContractData", () => new Promise(() => {}));
  mock.timers.enable({ apis: ["setTimeout"] });
  const silent = findPasskey(net, "App");
  for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
  mock.timers.tick(5000);
  assert.deepEqual(await silent, who);
  mock.timers.reset();
  assert.equal(localStorage.getItem(place), note, "it doesn't count as looked at");
  // Another passkey that says it is this one gets nowhere.
  answer = { ...(await (await device()).answers()), credentialId: text(mine.id) };
  mock.method(rpc.Server.prototype, "getContractData", async () => { throw new Error("no connection"); });
  await findPasskey(net, "App");
  assert(isRefused(who.address));
  localStorage.removeItem("flyby-refused");
  localStorage.removeItem(place);
  answer = await mine.answers();
  await assert.rejects(findPasskey(net, "App"), /no connection/);
});

test("a server that doesn't know an account which was theirs before is asked to make it, and nothing goes there until it is there", async () => {
  const seen = stellar();
  const mine = await device();
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App");
  seen.made = undefined;
  const send = mock.method(rpc.Server.prototype, "sendTransaction", async () => { throw new Error("it exists"); });
  await assert.rejects(takesPayment(net, "App", who), /isn't on Stellar right now, and we couldn't make it. Nothing was sent/);
  assert.equal(send.mock.callCount() > 0, true, "it was tried");
  mock.method(rpc.Server.prototype, "sendTransaction", async () => (seen.sent++, seen.made = mine.signer, { status: "PENDING" }));
  await takesPayment(net, "App", who);
  assert.equal(seen.sent, 1);
});

test("a withdrawal has an account made that is not there yet, without the XLM for fees", async () => {
  const seen = stellar();
  const mine = await device();
  const who = await made(mine);
  mock.method(rpc.Server.prototype, "sendTransaction", async () => (seen.sent++, seen.made = mine.signer, { status: "PENDING" }));
  await takesPayment(net, "App", who);
  await takesPayment(net, "App", who);
  assert.deepEqual([seen.sent, seen.gifts], [1, []]);
});

test("a log-in says why an account is refused where the browser can't note it", async () => {
  const seen = stellar();
  const mine = await device();
  Object.assign(seen, { made: mine.signer, rule: { policies: [VERIFIER] } });
  answer = await mine.answers();
  mock.method(localStorage as { setItem(place: string, text: string): void }, "setItem", () => { throw new Error("full"); });
  await assert.rejects(findPasskey(net, "App"), NotTheirs);
});

test("an account that this site made earlier is taken as it is on Stellar", async () => {
  const seen = stellar();
  seen.real = REAL;
  const call = Operation.invokeHostFunction({ func: xdr.HostFunction.fromXdr(REAL.made, "base64"), auth: [] });
  const envelope = new TransactionBuilder(new Account(deployer, "1"), { fee: "100", networkPassphrase: net.passphrase }).addOperation(call).setTimeout(60).build().toXdr();
  seen.last = { ledger: 500, events: [[500, "a"], [500, "a"]], envelope };
  const bytes = (scValToNative(xdr.ScVal.fromXdr(REAL.rule, "base64")) as { signers: [string, string, Uint8Array][] }).signers[0]![2];
  const who = { address: REAL.address, how: "passkey" as const, id: text(bytes.slice(65)), key: text(bytes.slice(0, 65)) };
  assert.equal((await ready(net, "App", who)).address, who.address);
  assert.equal(seen.sent, 0, "it is not made again");
  assert(seen.gifts.includes(who.address), "it is filled");
});

test("an account is not made if Stellar's server asks for too much", async () => {
  const seen = stellar();
  const who = await made(await device());
  mock.method(rpc.Server.prototype, "sendTransaction", async () => (seen.sent++, { status: "PENDING" }));
  seen.fee = "200000001";
  await assert.rejects(ready(net, "App", who), /fee of over 20 XLM/);
  assert.equal(seen.sent, 0);
});

test("an approval lasts for two minutes, whatever the server's answer says", async () => {
  const seen = stellar();
  const mine = await device();
  const who = await made(mine);
  seen.made = mine.signer;
  signed = undefined;
  await (await ready(net, "App", who)).approve({} as never);
  assert.deepEqual(signed, { expiration: 1024 });
});

test("an existing passkey finds its account on Stellar, on any device, and always the same one", async () => {
  const seen = stellar();
  const one = await device();
  seen.made = one.signer;
  // Signatures differ in length, so more than one.
  const found = new Set<string>();
  for (let i = 0; i < 40; i++) {
    answer = await one.answers();
    found.add((await findPasskey(net, "App")).address);
  }
  assert.equal(found.size, 1);
  assert.match([...found][0]!, /^C[A-Z2-7]{55}$/);
});

test("a passkey without an account has it made after it was used twice, in a browser that never saw it", async () => {
  const seen = stellar();
  const one = await device();
  mock.method(rpc.Server.prototype, "sendTransaction", async () => (seen.sent++, seen.made = one.signer, { status: "PENDING" }));
  answer = await one.answers();
  await assert.rejects(findPasskey(net, "App"), NoAccount);
  answer = await one.answers();
  const who = await findPasskey(net, "App");
  assert.equal(who.key, text(one.publicKey));
  assert.equal((await ready(net, "App", who)).address, who.address);
  assert.equal(seen.sent, 1);
});

test("a passkey that another app made has its account made here, too", async () => {
  const seen = stellar();
  const one = await device();
  mock.method(rpc.Server.prototype, "sendTransaction", async () => (seen.sent++, seen.made = one.signer, { status: "PENDING" }));
  const who = await made(one);
  // The other app's page: nothing in its storage.
  saved.clear();
  localStorage.removeItem(`passkey-unmade-${who.address}`);
  await ready(net, "App", who);
  assert.equal(seen.sent, 1);
});

test("nobody is asked for a passkey once the dialog is closed, and one confirmed after that is forgotten", async () => {
  stellar();
  const closed = new AbortController();
  const { id, publicKey } = await device();
  next = { credential: { credentialId: text(id), publicKey, contractId: VERIFIER, createdAt: 1 } };
  let confirm = () => {};
  confirmed = new Promise((done) => (confirm = done));
  const making = createPasskey(net, "App", closed.signal);
  await new Promise((done) => setTimeout(done, 5));
  closed.abort();
  confirm();
  await assert.rejects(making);
  confirmed = undefined;
  await new Promise((done) => setTimeout(done, 5));
  assert.equal(saved.size, 0);
  assert.deepEqual(Object.keys(localStorage), []);
  await assert.rejects(createPasskey(net, "App", closed.signal));
  assert.equal(saved.size, 0);
  await assert.rejects(findPasskey(net, "App", closed.signal), { name: "AbortError" });
});

test("a device that says no is told from a failure", async () => {
  next = Object.assign(new Error("not allowed"), { name: "NotAllowedError" });
  await assert.rejects(createPasskey(net, "App"), WalletError);
  next = new Error("broken");
  await assert.rejects(createPasskey(net, "App"), /broken/);
  assert.deepEqual(Object.keys(localStorage), []);
});
