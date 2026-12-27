import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import type { StellarNetwork } from "@flyby/sdk";
import { Account, Address, Asset, contract, Keypair, Operation, rpc } from "@stellar/stellar-sdk";
import { localStorage } from "./pretend.ts";

const net: StellarNetwork = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test SDF Network ; September 2015", friendbot: "http://127.0.0.1:1/friendbot" };
const VERIFIER = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
const CODE = Uint8Array.from("c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1".match(/../g)!, (byte) => parseInt(byte, 16));
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const deployer = Keypair.random().publicKey();
Object.assign(globalThis, { location: { hostname: "localhost" } });

interface Saved { credentialId: string; publicKey: Uint8Array; contractId: string; createdAt: number; nickname?: string }
/** What this browser keeps of passkeys, and what the device answers. */
const saved = new Map<string, Saved>();
let next: { credential: Saved } | Error;
let answer: { credentialId: string; rawResponse: { response: object } };
let options: Record<string, unknown>;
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
      credentials = { deploy: async (id: string) => {
        if (!saved.has(id)) throw new Error("not in storage");
        return { relayerPayload };
      } };
    },
  },
});
const { createPasskey, findPasskey, NoAccount, passkey, ready } = await import("./passkey.ts");
const { WalletError } = await import("./wallet.ts");

/** Stellar as far as a passkey's account needs it. */
function stellar() {
  const seen = { sent: 0, made: undefined as Uint8Array | undefined, isDown: false, code: CODE };
  const now = () => Math.floor(Date.now() / 1000);
  const { prototype } = rpc.Server;
  const reach = <T>(give: () => T) => async () => {
    if (seen.isDown) throw new Error("no connection");
    return give();
  };
  mock.method(globalThis, "fetch", reach(() => ({ ok: true })));
  mock.method(prototype, "getAccount", async (address: string) => reach(() => new Account(address, "1"))());
  mock.method(prototype, "getLatestLedger", reach(() => ({ closeTime: String(now()) })));
  mock.method(prototype, "getSACBalance", reach(() => ({})));
  mock.method(prototype, "prepareTransaction", async (tx: unknown) => tx);
  mock.method(prototype, "getContractData", reach(() => {
    if (!seen.made) throw Object.assign(new Error("not found"), { code: 404 });
    return { val: { type: "contractData", contractData: { val: { type: "scvContractInstance", instance: { executable: { type: "contractExecutableWasm", wasmHash: { toBytes: () => seen.code } } } } } } };
  }));
  mock.method(contract.AssembledTransaction, "build", async () => ({ result: { signers: [["External", VERIFIER, seen.made]] } }));
  mock.method(prototype, "getTransaction", reach(() => ({ status: seen.sent ? "SUCCESS" : "NOT_FOUND", latestLedgerCloseTime: now() })));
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
  assert(!Object.keys(localStorage).some((key) => key.includes(who.address)), "nothing is left to do");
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
  await assert.rejects(ready(net, "App", who), /belongs to another/);
  saved.clear();
  answer = await mine.answers();
  await assert.rejects(findPasskey(net, "App"), /belongs to another/);
  seen.made = mine.signer;
  seen.code = new Uint8Array(32);
  await assert.rejects(findPasskey(net, "App"), /other code/);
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

test("a passkey made for another site name is not taken for this one's", async () => {
  const seen = stellar();
  const [old, fresh] = [await device(), await device()];
  saved.set("old", { credentialId: "old", publicKey: old.publicKey, contractId: VERIFIER, createdAt: 9, nickname: "Exchange test account - 12/27/2026" });
  next = { credential: { credentialId: text(fresh.id), publicKey: fresh.publicKey, contractId: Address.contract(fresh.publicKey.slice(1, 33)).toString(), createdAt: 1 } };
  seen.made = fresh.signer;
  for (let visit = 0; visit < 2; visit++) assert.equal((await passkey(net, "App")).address, next.credential.contractId);
});

test("a device that says no is told from a failure", async () => {
  next = Object.assign(new Error("not allowed"), { name: "NotAllowedError" });
  await assert.rejects(createPasskey(net, "App"), WalletError);
  next = new Error("broken");
  await assert.rejects(createPasskey(net, "App"), /broken/);
  assert.deepEqual(Object.keys(localStorage), []);
});
