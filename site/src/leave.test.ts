import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { Asset, Keypair, StrKey } from "@stellar/stellar-sdk";

test("money that contracts kept for a Stellar address is shown and paid to it, with a key that has nothing", async (t) => {
  const elements: Record<string, any> = {};
  let noted: string | null = null;
  const localStorage = { getItem: (key: string) => (key === "flyby-refused" ? noted : null) };
  Object.assign(globalThis, { localStorage, location: { hostname: "localhost" }, document: { getElementById: (id: string) => (elements[id] ??= { textContent: "", value: "" }) } });
  const xlm = Asset.native().contractId(sdk.NETWORKS.testnet.passphrase);
  const hub = StrKey.encodeContract(Buffer.alloc(32, 1));
  const [person, contract] = [Keypair.random().publicKey(), StrKey.encodeContract(Buffer.alloc(32, 2))];
  const kept: Record<string, bigint> = { [person]: 3_000_000n, [contract]: 70_000_000n };
  const left: { to: string; rpc: string }[] = [];
  let lost = "";
  t.mock.module("@flyby/sdk", {
    namedExports: {
      ...sdk,
      friendbot: async () => {},
      openHub: () => ({ standing: async () => ({ result: { closed: true, close_from: null }, simulation: { latestLedger: 9 } }) }),
      dueTo: async (_: sdk.Left, { to }: { to?: string }) => [{ token: xlm, amount: (to && kept[to]) || 0n }],
      leave: async ({ network }: sdk.Left, { to }: { to: string }) => {
        left.push({ to, rpc: network.rpcUrl });
        if (lost) throw new Error(lost);
        const amount = kept[to]!;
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

  for (const [address, amount] of [[person, "0.3"], [contract, "7"]] as const) {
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
  const own = { network, hub, operator: 1, tokens: [xlm], key: "07".repeat(32) };
  kept[contract] = 1n;
  for (const [list, refused] of [[contract, undefined], [null, [contract]]] as const) {
    noted = list;
    await choose(JSON.stringify({ ...own, refused }));
    assert(!go.disabled);
    await press();
    assert.match(says.textContent, /^Somebody else may be able to spend from this passkey account, so nothing is sent to it\./);
  }
  assert.equal(left.length, 2);
  await choose(JSON.stringify(own));

  // What an error says is for the console.
  t.mock.method(console, "warn", () => {});
  kept[person] = 1n;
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
  assert.match(says.textContent, /^Enter the address/);
  assert.equal(left.length, 3);
});
