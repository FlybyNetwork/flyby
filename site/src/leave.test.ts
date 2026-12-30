import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { Address, Asset, contract as stellar, hash, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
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
  let fails: sdk.Leaving["failed"] = [];
  let isOpen = true, isSilent = true, lost = "", waits: Promise<void> | undefined, slow: Promise<void> | undefined;
  t.mock.module("@flyby/sdk", {
    namedExports: {
      ...sdk,
      friendbot: async () => {},
      openRpc: () => ({ getLedgerEntries: async () => ({ entries: isOpen ? [{ val: { value: {} } }] : [] }) }),
      passkeyOf: () => there(),
      openHub: () => ({ standing: async () => (await slow, { result: { closed: true, close_from: null }, simulation: { latestLedger: 9 } }) }),
      dueTo: async (_: sdk.Left, { seed, to }: { seed?: Uint8Array; to?: string }) => [{ token: xlm, amount: (seed ? own : 0n) + ((to && kept[to]) || 0n) }],
      leave: async ({ network }: sdk.Left, { seed, to }: { seed?: Uint8Array; to: string }) => {
        left.push({ to, rpc: network.rpcUrl });
        if (lost) throw new Error(lost);
        await waits;
        if (!isSilent) return { waitFor: { ledger: 20, seconds: 60 }, paid: [], failed: fails };
        const amount = (seed ? own : 0n) + (kept[to] ?? 0n);
        if (seed) own = 0n;
        kept[to] = 0n;
        return { paid: [{ token: xlm, amount }], failed: fails };
      },
    },
  });
  await import("./leave.ts");
  const [file, to, go, due, says, leave] = ["file", "to", "go", "due", "says", "leave"].map((id) => document.getElementById(id) as any);
  // Each file and address begins as in a browser that knows nothing of the account, so that no step lives on the proof of the one before.
  const choose = async (text: string) => {
    notes.clear();
    file.files = [{ text: async () => text }];
    await file.onchange();
  };
  const enter = async (address: string) => {
    notes.clear();
    to.value = address;
    to.onchange();
    await sleep(5);
  };
  const press = () => leave.onsubmit({ preventDefault() {} });

  await choose("not one of ours");
  assert.equal(due.textContent, "This isn't a file that one of our apps saved.");
  // Some browsers let go of the file when the next choice is called off.
  file.files = [];
  await file.onchange();
  assert.deepEqual([due.textContent, go.disabled], ["The file stays in your browser.", true]);
  assert(go.disabled);

  // Paid, and then no answer: the sum from before doesn't stay, and the button only looks.
  own = 50_000_000n;
  await choose(JSON.stringify({ network: sdk.NETWORKS.testnet, hub, operator: 1, tokens: [xlm], key: "07".repeat(32) }));
  to.value = Keypair.random().publicKey();
  waits = Promise.resolve().then(() => { slow = Promise.reject(new Error("503")); slow.catch(() => {}); });
  await press();
  assert.match(says.textContent, /^5 XLM went to your account\./);
  assert.deepEqual([/5 XLM/.test(due.textContent), go.textContent], [false, "Try again"]);
  [waits, slow, to.value] = [undefined, undefined, ""];
  await press();
  assert.equal(left.length, 1);
  left.length = 0;

  // The server that the file names is not asked.
  const network = { ...sdk.NETWORKS.testnet, rpcUrl: "https://operator.example" };
  await choose(JSON.stringify({ network, hub, operator: 1, tokens: [xlm], key: "07".repeat(32) }));
  assert.match(due.textContent, /counts nothing for you so far\. Enter your address/);
  assert(go.disabled);
  // With nothing to press, only this can say that the address is wrong.
  await enter("GABC");
  assert.match(due.textContent, /^The hub counts nothing for you so far\. What you entered isn't a Stellar address\. It starts with G or C and has 56 characters\.$/);
  assert(go.disabled);
  await enter("");
  await choose(JSON.stringify({ network, hub, operator: 1, tokens: [xlm], key: "07".repeat(32), partial: true }));
  assert.match(due.textContent, /^The hub counts nothing for you so far\..* The file doesn't name all of that session's tokens, so there may be more\.$/);
  // What Stellar says late of the file before is nothing to the one chosen since.
  let answer = () => {};
  slow = new Promise((done) => (answer = done));
  const earlier = choose(JSON.stringify({ network, hub, operator: 1, tokens: [xlm], key: "07".repeat(32) }));
  await sleep(5);
  await choose("not one of ours");
  answer();
  await earlier;
  assert.equal(due.textContent, "This isn't a file that one of our apps saved.");
  // Without an answer the button looks once more, and sends nothing.
  slow = Promise.reject(new Error("503"));
  slow.catch(() => {});
  await choose(JSON.stringify({ network, hub, operator: 1, tokens: [xlm], key: "07".repeat(32) }));
  assert.deepEqual([go.textContent, go.disabled], ["Try again", false]);
  assert.match(due.textContent, /Check your connection and try again/);
  slow = undefined;
  await press();
  assert.match(due.textContent, /counts nothing for you so far/);
  assert.deepEqual([go.textContent, go.disabled, left.length], ["Take my money out", true, 0]);
  await choose(JSON.stringify({ network, hub, operator: 1, tokens: [xlm], key: "07".repeat(32) }));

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

  // What the hub holds for that address alone goes there and asks for no passkey.
  [own, kept[contract]] = [0n, 30_000_000n];
  await choose(JSON.stringify(theirs));
  await press();
  assert.equal(says.textContent, "3 XLM went to your account.");
  // Also if that account may not be the player's alone, with a word on it.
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
    assert.match(says.textContent, /^3 XLM went to your account\. The rest is still in the hub\. (?!.*[Nn]othing (was|is) sent)/);
    assert.equal(due.textContent, "The hub counts 1 XLM for you.");
  }
  there = before;
  // Before that the operator is asked for a sign of life, which needs no proof either.
  isSilent = false;
  [own, kept[contract]] = [0n, 30_000_000n];
  await choose(JSON.stringify(theirs));
  await press();
  assert.match(says.textContent, /^The operator has until about .* to answer\. Come back then with the same file\.$/);
  isSilent = true;
  assert.deepEqual([left.length, asked], [8, 3]);
  // Whoever doesn't confirm it still gets what is held for that address.
  answers = async () => { throw Object.assign(new Error("no"), { name: "NotAllowedError" }); };
  own = 10_000_000n;
  await choose(JSON.stringify(theirs));
  await press();
  assert.equal(says.textContent, "3 XLM went to your account. The rest is still in the hub. Your passkey didn't confirm it. Try again, or enter another account of yours that starts with G.");
  answers = mine.answers;
  // Nor does it wait for an account that nobody has made yet: it can go nowhere else.
  there = async () => undefined;
  for (const [mine, word] of [[0n, "There's no account at that address yet. What goes there waits: use its passkey in the app you made it with, and the account is made."],
    [10_000_000n, "The rest is still in the hub. There's no account at that address yet. Use another address."]] as const) {
    [own, kept[contract]] = [mine, 30_000_000n];
    await choose(JSON.stringify(theirs));
    await press();
    assert.equal(says.textContent, `3 XLM went to your account. ${word}`);
  }
  there = before;
  // What the hub itself turned down is told the same way, and once.
  own = 0n;
  fails = [{ token: xlm, why: "This account is locked: no key can move money out of it any more. Use another one" }];
  kept[person] = 30_000_000n;
  await enter(person);
  await press();
  assert.equal(says.textContent, "3 XLM went to your account. The rest of your XLM hasn't arrived. That account is locked: no key can move money out of it any more. Use another address.");
  // And already while the operator still has time to answer.
  isSilent = false;
  kept[person] = 30_000_000n;
  await enter(person);
  await press();
  assert.match(says.textContent, /^The operator has until about .* to answer\. Come back then with the same file\. For now only a part of your money could go there\. That account is locked: no key can move money out of it any more\. Use another address\.$/);
  // What the account can't take yet can still be put right.
  fails = [{ token: hub, kind: "missing", why: "" }];
  await press();
  assert.match(says.textContent, /^The operator has until about .* with the same file\. As your account is now, your token C\w{3}…\w{4} couldn't go there\. Your account can't hold it yet\. Add a trustline for it in your wallet, then come back\.$/);
  left.pop();
  fails = [{ token: hub, kind: "frozen", why: "" }];
  await press();
  assert.match(says.textContent, /^The operator has until about .* with the same file\. As your account is now, your token C\w{3}…\w{4} couldn't go there\. The issuer of this coin has frozen it in your account on Stellar, .* Your own money can go to another account of yours\.$/);
  assert.doesNotMatch(says.textContent, /connection|only a part/);
  left.pop();
  isSilent = true;
  // Closed, it is the token that refuses, and this is how the SDK reads that.
  const holder = StrKey.encodeContract(new Uint8Array(32).fill(9));
  let canHub = true;
  t.mock.method(stellar.AssembledTransaction, "build", async ({ method }: { method: string }) => ({ result: method === "balance" ? 10n ** 9n : canHub }));
  const refused = async (code: number): Promise<sdk.Leaving["failed"]> => {
    const by = { event: { contractId: Buffer.from(StrKey.decodeContract(hub)).toString("hex"), body: { v0: { topics: [xdr.ScVal.scvSymbol("error")] } } } };
    const tx = { options: { contractId: holder }, simulation: { error: `HostError: Error(Contract, #${code})`, events: [by] } };
    const e = await sdk.checkTransfer(sdk.NETWORKS.testnet, tx as never, hub, 1n).then(() => assert.fail(), (e: Error & { kind?: sdk.Trouble }) => e);
    return [{ token: hub, why: e.message, kind: e.kind }];
  };
  for (const [code, means, can] of [[11, /frozen it in your account.* Your own money can go to another account of yours\.$/, true], [13, /Add a trustline for it/, true], [14, /send at least 1 XLM/, true],
    [11, /The hub on Stellar can't move this coin now: .* Another account doesn't change that\. Try again later\.$/, false]] as const) {
    canHub = can;
    fails = await refused(code);
    kept[person] = 30_000_000n;
    await enter(person);
    await press();
    assert.match(says.textContent, /hasn't arrived\./);
    assert.match(says.textContent, means);
    assert.doesNotMatch(says.textContent, /connection|nothing was sent/);
    assert.equal(/in your account/.test(says.textContent), can && code === 11);
    left.pop();
  }
  // What only that account can have can't go to another.
  fails = [{ token: hub, kind: "frozen", why: "The token refused: the account may not use it. What the hub holds for it waits there until then" }];
  kept[person] = 30_000_000n;
  await enter(person);
  await press();
  assert.match(says.textContent, /Only the issuer can change that\. What an app's contract kept for it waits in the hub until then\.$/);
  left.pop();
  canHub = true;
  fails = await refused(10);
  kept[person] = 30_000_000n;
  await enter(person);
  await press();
  assert.match(says.textContent, /Your token C\w{3}…\w{4} hasn't arrived\. Your account has a limit for it that is too low\. Raise the limit in your wallet, then come back\.$/);
  left.pop();
  kept[person] = 0n;
  left.pop();
  fails = [];
  await enter(contract);
  left.length = 2;

  // Nobody has an account there: the player hears that before anything is sent, and the next press means it. Too little can't open one.
  isOpen = false;
  own = 10_000_000n;
  await enter(person);
  await press();
  assert.equal(says.textContent, "There's no account at this address yet. Sending this opens it. If it should be there already, the address is wrong. If it's right, press again.");
  await enter(person);
  await press();
  assert.match(says.textContent, /press again\.$/, "not for an address that was entered anew");
  assert.equal(left.length, 2);
  await press();
  assert.equal(says.textContent, "1 XLM went to your account.");
  for (const [mine, theirs, word] of [[9_999_999n, 0n, ""], [0n, 9_999_999n, " What an app's contract kept for it waits in the hub until then."]] as const) {
    [own, kept[person]] = [mine, theirs];
    await enter(person);
    for (const _ of [1, 2]) {
      await press();
      assert.equal(says.textContent, `There's no account at that address yet. Check it, or send at least 1 XLM, which opens it.${word}`);
    }
  }
  assert.equal(left.length, 3);
  [isOpen, own, kept[person]] = [true, 0n, 0n];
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
  lost = "That address needs a memo, as an exchange's does, which this cannot carry. Use an account of your own";
  await press();
  assert.match(says.textContent, /asks for a note with each payment, .* So nothing was sent\. Enter another account of yours\.$/);
  lost = "That address needs a memo, as an exchange's does, which this cannot carry. What the hub holds for it waits there until its entry config.memo_required is taken away";
  await press();
  assert.match(says.textContent, /So nothing was sent\. .* waits in the hub .* config\.memo_required away, then come back\./);
  lost = "";
  // And an account that isn't open, with too little to open it.
  fails = [{ token: hub, kind: "reserve", why: "The token refused: there is no account yet, and it takes 1 XLM or more to open it. What the hub holds for it waits there until then" }];
  await press();
  assert.match(says.textContent, /There's no account at that address yet\. Check it, or send at least 1 XLM, which opens it\. What an app's contract kept for it waits in the hub until then\.$/);
  fails = [];
  left.length = 3;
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
  assert.deepEqual([left.length, asked], [3, 4]);
});
