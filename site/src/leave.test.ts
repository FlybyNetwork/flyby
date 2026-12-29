import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { Address, Asset, hash, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { device, text } from "../../apps/pretend.passkey.ts";

test("money goes only to an account that can send it on, and to a passkey's only once that passkey has signed for it here", async (t) => {
  const elements: Record<string, any> = {};
  let noted: string | null = null;
  const notes = new Map<string, string>();
  const localStorage = { getItem: (key: string) => (key === "flyby-refused" ? noted : notes.get(key) ?? null), setItem: (key: string, value: string) => void notes.set(key, value), removeItem: (key: string) => void notes.delete(key) };
  Object.assign(globalThis, { localStorage, location: { hostname: "localhost" }, document: { getElementById: (id: string) => (elements[id] ??= { textContent: "", value: "" }) } });
  const xlm = Asset.native().contractId(sdk.NETWORKS.testnet.passphrase);
  const hub = StrKey.encodeContract(Buffer.alloc(32, 1));
  const [person, mine, other, deployer] = [Keypair.random().publicKey(), await device(), await device(), Keypair.random().publicKey()];
  const contract = sdk.contractAddress(sdk.NETWORKS.testnet, xdr.ContractIdPreimage.contractIdPreimageFromAddress(
    new xdr.ContractIdPreimageFromAddress({ address: Address.fromString(deployer).toScAddress(), salt: hash(mine.id) })));
  /** What Stellar says of the account that starts with C, and what the device answers. */
  let there = async (): Promise<sdk.AccountPasskey | undefined> => ({ publicKey: mine.publicKey, credentialId: mine.id });
  let answers: () => Promise<object> = other.answers, asked = 0;
  t.mock.module("smart-account-kit", { namedExports: {
    IndexedDBStorage: class {},
    SmartAccountKit: class {
      deployerPublicKey = deployer;
      authenticatePasskey = () => (asked++, answers());
    },
  } });
  /** What the hub counts for the player's key, which can go anywhere, and what it holds for an address alone. */
  let own = 0n;
  const kept: Record<string, bigint> = {};
  const left: { to: string; rpc: string }[] = [];
  let lost = "", waits: Promise<void> | undefined;
  t.mock.module("@flyby/sdk", {
    namedExports: {
      ...sdk,
      friendbot: async () => {},
      passkeyOf: () => there(),
      openHub: () => ({ standing: async () => ({ result: { closed: true, close_from: null }, simulation: { latestLedger: 9 } }) }),
      dueTo: async (_: sdk.Left, { seed, to }: { seed?: Uint8Array; to?: string }) => [{ token: xlm, amount: (seed ? own : 0n) + ((to && kept[to]) || 0n) }],
      leave: async ({ network }: sdk.Left, { seed, to }: { seed?: Uint8Array; to: string }) => {
        left.push({ to, rpc: network.rpcUrl });
        if (lost) throw new Error(lost);
        await waits;
        const amount = (seed ? own : 0n) + (kept[to] ?? 0n);
        if (seed) own = 0n;
        kept[to] = 0n;
        return { paid: [{ token: xlm, amount }], failed: [] };
      },
    },
  });
  await import("./leave.ts");
  const [file, to, go, due, says, leave] = ["file", "to", "go", "due", "says", "leave"].map((id) => document.getElementById(id) as any);
  const choose = async (text: string) => {
    file.files = [{ text: async () => text }];
    await file.onchange();
  };
  const enter = async (address: string) => {
    to.value = address;
    to.onchange();
    await sleep(5);
  };
  const press = () => leave.onsubmit({ preventDefault() {} });

  await choose("not one of ours");
  assert.equal(due.textContent, "This isn't a file that one of our apps saved.");
  assert(go.disabled);

  // The server that the file names is not asked.
  const network = { ...sdk.NETWORKS.testnet, rpcUrl: "https://operator.example" };
  await choose(JSON.stringify({ network, hub, operator: 1, tokens: [xlm], key: "07".repeat(32) }));
  assert.match(due.textContent, /counts nothing for you so far\. Enter your address/);
  assert(go.disabled);

  // A contract that isn't there, isn't one passkey's, or that nobody hears of. Then one whose passkey isn't the one on this device.
  own = 70_000_000n;
  await enter(contract);
  assert.equal(due.textContent, "The hub counts 7 XLM for you.");
  t.mock.method(console, "warn", () => {});
  for (const [is, told] of [
    [async () => undefined, /^There's no account at that address yet, so nothing was sent/],
    [async () => { throw new sdk.NotOnePasskeys("It runs other code"); }, /^That address starts with C, but it isn't an account that one passkey alone can spend from\. Nothing was sent/],
    [async () => { throw new Error("503"); }, /^Stellar didn't answer, .* Nothing was sent/],
  ] as const) {
    const before = there;
    there = is;
    await press();
    assert.match(says.textContent, told);
    assert.equal(asked, 0);
    there = before;
  }
  await press();
  assert.match(says.textContent, /^That isn't the passkey of this account, so nothing was sent/);
  answers = async () => { throw Object.assign(new Error("no"), { name: "NotAllowedError" }); };
  await press();
  assert.match(says.textContent, /^Your passkey didn't confirm it, so nothing was sent/);
  assert.deepEqual([left, asked, go.disabled], [[], 2, false]);
  answers = mine.answers;

  for (const [address, amount] of [[person, "0.3"], [contract, "7"]] as const) {
    own = address === person ? 3_000_000n : 70_000_000n;
    await enter(address);
    assert.equal(due.textContent, `The hub counts ${amount} XLM for you.`);
    assert(!go.disabled);
    await press();
    assert.equal(says.textContent, `${amount} XLM went to your account.`);
    assert.equal(due.textContent, "The hub counts nothing for you.");
    assert(go.disabled);
  }
  assert.deepEqual(left, [person, contract].map((to) => ({ to, rpc: sdk.NETWORKS.testnet.rpcUrl })));

  // One that an app refused, by this browser's list or by the one in the player's own file.
  const theirs = { network, hub, operator: 1, tokens: [xlm], key: "07".repeat(32) };
  own = 1n;
  for (const [list, refused] of [[contract, undefined], [null, [contract]]] as const) {
    noted = list;
    await choose(JSON.stringify({ ...theirs, refused }));
    assert(!go.disabled);
    await press();
    assert.match(says.textContent, /^Somebody else may be able to spend from this passkey account, so nothing is sent to it\./);
  }
  assert.equal(left.length, 2);

  // What the hub holds for that address alone goes there all the same, and asks for no passkey, with a word on whose it may be.
  const NOT_ALONE = "Stellar doesn't say that one passkey alone can spend from this address. The hub keeps this for it alone, so it can go nowhere else.";
  const before = there;
  for (const [is, refused] of [[before, [contract]], [async () => { throw new sdk.NotOnePasskeys("Its rules were changed"); }, undefined]] as const) {
    there = is;
    [own, kept[contract]] = [0n, 30_000_000n];
    await choose(JSON.stringify({ ...theirs, refused }));
    await press();
    assert.equal(says.textContent, `3 XLM went to your account. ${NOT_ALONE}`);
    // Beside money that could go anywhere, only that goes.
    [own, kept[contract]] = [10_000_000n, 30_000_000n];
    await choose(JSON.stringify({ ...theirs, refused }));
    await press();
    assert.match(says.textContent, /^3 XLM went to your account\. The rest is still there\. /);
    assert.equal(due.textContent, "The hub counts 1 XLM for you.");
  }
  there = before;
  [own, kept[contract]] = [0n, 30_000_000n];
  await choose(JSON.stringify(theirs));
  await press();
  assert.equal(says.textContent, "3 XLM went to your account.");
  assert.deepEqual([left.length, asked], [7, 3]);
  left.length = 2;

  // While one press runs there is no second, whatever a look at Stellar finds meanwhile, and the file and the address stay.
  own = 1n;
  let goesOn = () => {};
  waits = new Promise((done) => { goesOn = done; });
  await enter(person);
  const pressed = press();
  await enter(person);
  assert.deepEqual([go.disabled, file.disabled, to.readOnly], [true, true, true]);
  await press();
  goesOn();
  await pressed;
  waits = undefined;
  assert.deepEqual([left.length, says.textContent, go.disabled, file.disabled, to.readOnly], [3, "0.0000001 XLM went to your account.", true, false, false]);
  left.pop();

  // What an error says is for the console.
  own = 1n;
  lost = "socket hang up at 10.0.0.1";
  await enter(person);
  await press();
  assert.match(says.textContent, /nobody is paid twice/);
  assert(!go.disabled);
  lost = "This account is locked: no key can move money out of it any more. Use another one";
  await press();
  assert.match(says.textContent, /^That account is locked: .* Nothing was sent\. Use another address\.$/);
  left.pop();
  await enter(hub);
  go.disabled = false;
  await press();
  assert.match(says.textContent, /^That's Flyby's own contract\./);
  await enter(xlm);
  go.disabled = false;
  await press();
  assert.match(says.textContent, /^That's the coin's own contract\. Money sent there is lost\./);
  await enter("GABC");
  go.disabled = false;
  await press();
  assert.match(says.textContent, /^That isn't a Stellar address\. It starts with G or C/);
  await enter(" ");
  go.disabled = false;
  await press();
  assert.match(says.textContent, /^Enter the address/);
  assert.deepEqual([left.length, asked], [3, 3]);
});
