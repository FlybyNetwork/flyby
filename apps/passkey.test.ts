import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, mock, test } from "node:test";
import { leave, type StellarNetwork } from "@flyby/sdk";
import { Account, Address, Asset, contract, Keypair, nativeToScVal, Operation, rpc, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { localStorage } from "./pretend.ts";
import { device, REAL, text } from "./pretend.passkey.ts";
import { isRefused, signedIn, type Who, whoIs } from "./who.ts";

const net: StellarNetwork = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test SDF Network ; September 2015", friendbot: "http://127.0.0.1:1/friendbot" };
const VERIFIER = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
const CODE = Uint8Array.from("c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1".match(/../g)!, (byte) => parseInt(byte, 16));
const deployer = Keypair.random().publicKey();
Object.assign(globalThis, { location: { hostname: "localhost" } });

interface Saved { credentialId: string; publicKey: Uint8Array; contractId: string; createdAt: number; nickname?: string }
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
const { createPasskey, findPasskey, NoAccount, notRefused, NotTheirs, onlyTheirs, ready, readyBehind, seenLately, takesPayment, whoseIs } = await import("./passkey.ts");
const { WalletError } = await import("./wallet.ts");
const { passkeyAt } = await import("./recipient.ts");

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

type Device = Awaited<ReturnType<typeof device>>;

const someContract = () => Address.contract(crypto.getRandomValues(new Uint8Array(32))).toString();
/** Has the device's passkey made in this browser. Its address comes from the credential, whatever is said of it. */
async function made({ id, publicKey }: Device) {
  next = { credential: { credentialId: text(id), publicKey, contractId: someContract(), createdAt: 1 } };
  return createPasskey(net, "App");
}

/** What this app keeps of an account, but for who is signed in. */
const notesOf = ({ address }: { address: string }) => Object.keys(localStorage).filter((key) => key.startsWith("passkey-") && key.includes(address));
/** As in another of our apps, which has only the shared sign-in. */
function forget(who: { address: string }) {
  for (const key of notesOf(who)) localStorage.removeItem(key);
}
/** Of somebody else, who made the account of this passkey first. */
const signerOf = (theirs: Device, mine: Device) => Uint8Array.from([...theirs.publicKey, ...mine.id]);
/** Pays, and gives how often the passkey was asked for. */
async function pays(who: Who, how = takesPayment) {
  let asked = 0;
  await how(net, "App", who, () => void asked++);
  onlyTheirs(who.address);
  return asked;
}
/** Stellar says nothing from now on. Resolves once it is asked, and the clock for its answer starts in that same turn. */
const silence = () => new Promise<void>((done) => mock.method(rpc.Server.prototype, "getContractData", () => (done(), new Promise(() => {}))));
const OTHER = /isn't the passkey of this account, so nothing was sent/;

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
    localStorage.removeItem("flyby-refused");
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

test("nothing goes to an account while Stellar doesn't say whose it is, also if it was theirs before, and none needs Friendbot's XLM", async () => {
  const seen = stellar();
  const mine = await device();
  const who = await made(mine);
  seen.made = mine.signer;
  assert.equal(await pays(who), 0);
  seen.isDown = true;
  await assert.rejects(pays(who), /Stellar didn't answer, so nothing was sent/);
  // Nor does it wait for ever for a server that says nothing at all.
  mock.timers.enable({ apis: ["setTimeout"] });
  const isAsked = silence();
  const silent = assert.rejects(pays(who), /Stellar didn't answer, so nothing was sent/);
  await isAsked;
  mock.timers.tick(20_000);
  await silent;
  mock.timers.reset();
  mock.restoreAll();
  Object.assign(stellar(), { made: mine.signer, rule: { policies: [VERIFIER] } });
  await assert.rejects(pays(who), NotTheirs);
  await assert.rejects(pays(who), NotTheirs, "also from memory");
  assert.throws(() => onlyTheirs(who.address), NotTheirs);
  assert.deepEqual(seen.gifts, []);
});

test("an address, a key or a credential that isn't the passkey's own gets nothing, whatever the shared sign-in says", async () => {
  const seen = stellar();
  const [mine, theirs] = [await device(), await device()];
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App");
  forget(who);
  for (const isThere of [true, false]) {
    seen.made = isThere ? mine.signer : undefined;
    for (const lie of [{ address: someContract() }, { key: text(theirs.publicKey) }, { id: text(theirs.id) }]) {
      for (const how of [takesPayment, seenLately]) await assert.rejects(pays({ ...who, ...lie }, how), OTHER, Object.keys(lie)[0]);
      assert.throws(() => onlyTheirs({ ...who, ...lie }.address), /nothing was sent/);
      assert.deepEqual([notesOf({ ...who, ...lie }), seen.sent], [[], 0]);
    }
  }
  seen.made = mine.signer;
  assert.deepEqual([await pays(who), await pays(who)], [1, 0]);
});

test("an address that somebody typed and that starts with C is paid only if one passkey alone can spend from it", async () => {
  const mine = await device(), who = await made(mine), other = await device();
  forget(who);
  const leaves = () => leave({ network: net, hub: someContract(), operator: 1, tokens: [] }, { to: who.address, payer: Keypair.random() });
  const seen = stellar();
  await assert.rejects(passkeyAt(net, who.address), /no account at that address yet, so nothing was sent/);
  await assert.rejects(leaves(), /no account at this address/);
  seen.made = mine.signer;
  seen.code = new Uint8Array(32);
  await assert.rejects(passkeyAt(net, who.address), /isn't an account that one passkey alone can spend from\. Nothing was sent/);
  await assert.rejects(leaves(), /isn't an account that one passkey alone can sign for/);
  seen.code = CODE;
  seen.rule = { valid_until: 9 };
  await assert.rejects(passkeyAt(net, who.address), /isn't an account that one passkey alone/);
  seen.rule = {};
  seen.isDown = true;
  await assert.rejects(passkeyAt(net, who.address), /Stellar didn't answer/);
  await assert.rejects(leaves(), /did not say who can spend from this address/);
  seen.isDown = false;
  // The account names both the passkey and its key, so the passkey can be asked for a proof of that.
  const theirs = whoseIs(who.address, await passkeyAt(net, who.address));
  assert.deepEqual(theirs, who);
  answer = await mine.answers();
  assert.equal(await pays(theirs), 1);
  forget(who);
  // Made by somebody else with a key of theirs, it looks the same but for that key.
  seen.made = signerOf(other, mine);
  answer = await mine.answers();
  await assert.rejects(pays(whoseIs(who.address, await passkeyAt(net, who.address))), OTHER);
});

test("a sign-in that lies about the key at first gives no proof for later, and one that lies later changes nothing", async () => {
  const seen = stellar();
  const [mine, theirs] = [await device(), await device()];
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App"), lie = { ...who, key: text(theirs.publicKey) };
  // The lie first: somebody else has made the account, and names their own key until this app has looked.
  forget(who);
  seen.made = signerOf(theirs, mine);
  await readyBehind(net, "App", lie);
  await ready(net, "App", lie);
  assert.deepEqual(notesOf(who), []);
  await assert.rejects(pays(who, seenLately), NotTheirs);
  assert(isRefused(who.address));
  localStorage.removeItem("flyby-refused");
  // A lie about an account that is really theirs is over once the truth is back.
  forget(who);
  seen.made = mine.signer;
  await assert.rejects(readyBehindNow(lie), NotTheirs);
  assert(!isRefused(who.address));
  assert.equal(await pays(who), 1);
  // The truth first: from then on this app has its own word for the key.
  assert.equal(await pays(lie), 0);
  seen.isDown = true;
  await assert.rejects(pays(lie), /Stellar didn't answer/);
  Object.assign(seen, { isDown: false, made: signerOf(theirs, mine) });
  await assert.rejects(pays(lie), NotTheirs);
});
/** The look that `readyBehind` takes, with what comes of it. */
const readyBehindNow = (who: Who) => (import("./passkey.ts?another" as string) as Promise<typeof import("./passkey.ts")>).then(({ ready }) => ready(net, "App", who)).catch((e: Error) => {
  // This one has classes of its own.
  throw e.constructor.name === "NotTheirs" ? new NotTheirs(String(e)) : e;
});

test("an app that knows an account without a proof asks the passkey, also after the test network began again", async () => {
  const seen = stellar();
  const [mine, theirs] = [await device(), await device()];
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App"), lie = { ...who, key: text(theirs.publicKey) };
  // The notes as earlier versions wrote them: Stellar's word for a key that nobody had shown, and a proof that doesn't say of which passkey.
  const old: Record<string, string>[] = [
    { [`app-known-${who.address}`]: "1" },
    { [`passkey-checked-${who.address}`]: `${Date.now()}.${lie.key}` },
    { [`passkey-checked-${who.address}`]: `${Date.now()}.${lie.key}`, [`passkey-proven-${who.address}`]: lie.key },
  ];
  for (const notes of old) {
    forget(who);
    for (const [place, note] of Object.entries(notes)) localStorage.setItem(place, note);
    seen.made = signerOf(theirs, mine);
    assert.throws(() => onlyTheirs(who.address), /nothing was sent/);
    await assert.rejects(pays(lie, seenLately), OTHER);
    await assert.rejects(pays(who, seenLately), NotTheirs);
    localStorage.removeItem("flyby-refused");
    seen.made = mine.signer;
    forget(who);
    for (const [place, note] of Object.entries(notes)) localStorage.setItem(place, note);
    assert.deepEqual([await pays(who), await pays(who)], [1, 0]);
  }
  // Stellar begins again: the proof stays, and whoever makes the account first with another key gets nothing.
  seen.made = signerOf(theirs, mine);
  await assert.rejects(pays(who), NotTheirs);
});

test("two apps at once each have their own proof, also if the shared sign-in changes between the passkey and the payment", async () => {
  const seen = stellar();
  const [mine, theirs] = [await device(), await device()];
  seen.made = mine.signer;
  answer = await mine.answers();
  const who = await findPasskey(net, "App"), lie = { ...who, key: text(theirs.publicKey) }, first = notesOf(who).map((place) => [place, localStorage.getItem(place)!] as const);
  forget(who);
  signedIn(who);
  // The second app is asked, though the first one isn't any more, and the sign-in turns false while it is.
  let asked = 0;
  await takesPayment(net, "Second", who, () => {
    asked++;
    signedIn(lie);
  });
  assert.equal(asked, 1);
  onlyTheirs(who.address);
  // It opens again with the lie, and so does the first one.
  assert.equal(await pays(whoIs()!), 0);
  forget(who);
  for (const [place, note] of first) localStorage.setItem(place, note);
  seen.made = signerOf(theirs, mine);
  await assert.rejects(pays(whoIs()!), NotTheirs);
  signedIn();
});

test("a log-in with another passkey has to show its own key", async () => {
  const seen = stellar();
  const [one, two] = [await device(), await device()];
  seen.made = one.signer;
  answer = await one.answers();
  const first = await findPasskey(net, "App");
  assert.equal(await pays(first), 0);
  seen.made = two.signer;
  answer = await two.answers();
  const second = await findPasskey(net, "App");
  forget(second);
  assert.throws(() => onlyTheirs(second.address), /nothing was sent/);
  for (const mixed of [{ ...second, address: first.address }, { ...first, address: second.address }]) await assert.rejects(pays(mixed), OTHER);
  assert.equal(await pays(second), 1);
  seen.made = one.signer;
  assert.equal(await pays(first), 0, "and the first one keeps its own");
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
  assert.equal(await pays(who, seenLately), 0);
  localStorage.removeItem(`passkey-checked-${who.address}`);
  await assert.rejects(pays(who, seenLately), /Stellar didn't answer/);
  Object.assign(seen, { isDown: false, rule: { policies: [VERIFIER] } });
  await assert.rejects(pays(who, seenLately), NotTheirs);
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
  const who = await findPasskey(net, "App"), lie = { ...who, key: text(theirs.publicKey) };
  forget(who);
  seen.made = undefined;
  for (const how of [takesPayment, ready]) {
    await assert.rejects(how(net, "App", lie, () => {}), OTHER);
    answer = await theirs.answers();
    await assert.rejects(how(net, "App", who, () => {}), OTHER);
    answer = await mine.answers();
  }
  assert.deepEqual([seen.sent, saved.size, notesOf(who)], [0, 0, []]);
  // An earlier version may have kept a key that only the sign-in had named.
  saved.set(who.id, { credentialId: who.id, publicKey: theirs.publicKey, contractId: who.address, createdAt: 1 });
  mock.method(rpc.Server.prototype, "sendTransaction", async () => {
    seen.sent++;
    seen.made = mine.signer;
    return { status: "PENDING" };
  });
  assert.equal(await pays(who), 1);
  assert.deepEqual([seen.sent, [...saved.values()].map(({ publicKey }) => text(publicKey))], [1, [who.key]]);
});

test("a passkey is asked for a proof only by a press, which says why, also while the page gets the account ready by itself", async () => {
  const seen = stellar(), mine = await device(), who = await made(mine);
  forget(who);
  mock.method(rpc.Server.prototype, "sendTransaction", async () => {
    seen.sent++;
    seen.made = mine.signer;
    return { status: "PENDING" };
  });
  // Asked now, it would fail with another error.
  answer = undefined as never;
  await assert.rejects(ready(net, "App", who), /^Error: Your passkey has to confirm first that this account is yours, so nothing was sent/);
  assert.equal(seen.sent, 0);
  answer = await mine.answers();
  let asked = 0;
  const [byItself, pressed] = await Promise.allSettled([ready(net, "App", who), ready(net, "App", who, () => void asked++)]);
  assert.deepEqual([byItself.status, pressed.status, asked, seen.sent], ["rejected", "fulfilled", 1, 1]);
  assert.equal((await ready(net, "App", who)).address, who.address);
});

test("a page that opens asks nobody for a passkey, also if an account is still to be made", async () => {
  const seen = stellar();
  const mine = await device();
  answer = await mine.answers();
  seen.made = mine.signer;
  const who = await findPasskey(net, "App");
  forget(who);
  localStorage.setItem(`passkey-unmade-${who.address}`, "yes");
  [answer, seen.made] = [undefined as never, undefined];
  await readyBehind(net, "App", who);
  assert.deepEqual([seen.sent, notesOf(who)], [0, [`passkey-unmade-${who.address}`]]);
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
  mock.timers.enable({ apis: ["setTimeout"] });
  const isAsked = silence();
  const silent = findPasskey(net, "App");
  await isAsked;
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

test("with a full storage a payment says that this is why, and what to delete and what not", async () => {
  const seen = stellar(), mine = await device(), who = await made(mine);
  seen.made = mine.signer;
  forget(who);
  answer = await mine.answers();
  const { setItem } = localStorage;
  let full = "passkey-proven";
  mock.method(localStorage, "setItem", ((place: string, text: string) => {
    if (place.startsWith(full)) throw new Error("QuotaExceededError");
    setItem.call(localStorage, place, text);
  }) as never);
  mock.method(console, "warn", () => {});
  const FULL = /^Error: This browser's storage is full, so this app can't note that the account is yours\. Nothing was sent\. .* but not this site's: the keys to your money here are in it/;
  await assert.rejects(pays(who), FULL);
  await assert.rejects(made(await device()), FULL);
  full = "passkey-checked";
  await assert.rejects(pays(who), FULL);
  full = "no such note";
  assert.equal(await pays(who), 0);
});

test("who presses while this same tab still makes the account is told so, and not to close another one", async () => {
  const seen = stellar(), mine = await device(), who = await made(mine);
  let goesOn = () => {};
  const sending = new Promise<void>((done) => {
    mock.method(rpc.Server.prototype, "sendTransaction", async () => {
      done();
      await new Promise<void>((go) => { goesOn = go; });
      [seen.sent, seen.made] = [1, mine.signer];
      return { status: "PENDING" };
    });
  });
  const first = takesPayment(net, "App", who);
  await sending;
  const limit = mock.method(AbortSignal, "timeout", () => AbortSignal.abort(new DOMException("No answer in time", "TimeoutError")));
  await assert.rejects(takesPayment(net, "App", who), /^Error: Your account on Stellar is still being made ready, so nothing was sent\. Try again in a moment\.$/);
  limit.mock.restore();
  goesOn();
  await first;
});

test("a tab that sleeps while it makes the account holds up no other for longer than twenty seconds", async () => {
  const seen = stellar(), mine = await device(), who = await made(mine);
  let wake = () => {};
  const sleeps = navigator.locks.request(`passkey-${who.address}`, () => new Promise<void>((done) => { wake = done; }));
  const waits: number[] = [];
  const limit = mock.method(AbortSignal, "timeout", (ms: number) => (waits.push(ms), AbortSignal.abort(new DOMException("No answer in time", "TimeoutError"))));
  for (const how of [takesPayment, ready]) await assert.rejects(how(net, "App", who), /^Error: Another tab is still getting your account on Stellar ready, so nothing was sent/);
  assert.deepEqual([waits, seen.sent], [[20_000, 20_000], 0]);
  limit.mock.restore();
  wake();
  await sleeps;
  mock.method(rpc.Server.prototype, "sendTransaction", async () => (seen.sent++, seen.made = mine.signer, { status: "PENDING" }));
  assert.equal(await pays(who), 0);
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
