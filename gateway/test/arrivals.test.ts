// Deposits and records that reach the hub at the same time, and what it notes of them.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { Client as Counter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { clientOptions, friendbot, NETWORKS, openHub, uploadCode } from "@flyby/sdk";
import { notedSince } from "../src/absence.ts";
import { assetContract } from "../src/stellar.ts";

const net = NETWORKS.local;
const code = (name: string) => readFileSync(new URL(`../../contracts/stellar/${name}.wasm`, import.meta.url));

test("all who come at the same time are taken in, and the notes add up to what came", async () => {
  const people = Array.from({ length: 10 }, () => Keypair.random());
  const owner = Keypair.random();
  for (const key of [owner, ...people]) await friendbot(net, key.publicKey());
  const [hubCode, counterCode] = [await uploadCode(net, owner, code("flyby_hub")), await uploadCode(net, owner, code("flyby_counter"))];
  const id = (await (await Hub.deploy({ ...clientOptions(net, owner), wasmHash: hubCode })).signAndSend()).result.options.contractId;
  const hub = openHub(net, id, owner);
  const operator = (await (await hub.register_operator({ owner: owner.publicKey(), signers: [owner.rawPublicKey()] as never, threshold: 1 })).signAndSend()).result.unwrap();
  // A new network has none for XLM yet.
  const token = await assetContract(net, owner);
  await (await hub.set_cap({ operator, token, cap: 10n ** 10n })).signAndSend();
  const deployed = await Counter.deploy({ hub: id, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash: counterCode });
  const counter = (await deployed.signAndSend()).result.options.contractId;
  await (await new Counter({ ...clientOptions(net, owner), contractId: counter }).set_session({ operator, engine_app: Buffer.alloc(32, 1) })).signAndSend();

  const deposit = (key: Keypair, amount: bigint) =>
    openHub(net, id, key).deposit({ from: key.publicKey(), operator, token, player: Buffer.alloc(32, 7), amount });
  const lock = (key: Keypair) =>
    new Counter({ ...clientOptions(net, key), contractId: counter }).delegate({ user: key.publicKey(), player: Buffer.alloc(32, 7) });
  /** All are worked out before any of them is sent, as when people press the button in the same seconds. */
  const atOnce = async (calls: (() => ReturnType<typeof deposit> | ReturnType<typeof lock>)[]) => {
    const ready = await Promise.all(calls.map((call) => call()));
    return Promise.all(ready.map(async (call) => (await call.signAndSend()).result.unwrap() as bigint));
  };
  const [ann, ben] = people as [Keypair, Keypair];
  const came: bigint[] = [];
  const amounts = new Map<bigint, bigint>();
  const deposits = async (...all: [Keypair, bigint][]) => {
    const numbers = await atOnce(all.map(([key, amount]) => () => deposit(key, amount)));
    numbers.forEach((number, i) => amounts.set(number, all[i]![1]));
    came.push(...numbers);
  };
  await deposits([ann, 1n], [ben, 2n]);
  await deposits(...people.map((key, i): [Keypair, bigint] => [key, 10n + BigInt(i)]));
  came.push(...(await atOnce(people.map((key) => () => lock(key)))));
  for (const [key, amount] of [[ann, 100n], [ben, 200n], [ann, 300n], [ben, 400n]] as const) await deposits([key, amount]);
  assert.deepEqual(came.toSorted((a, b) => Number(a - b)), Array.from({ length: 26 }, (_, i) => BigInt(i + 1)));

  // From the first on, and by one who was away since somewhere in the middle of them.
  for (const from of [1n, 5n, 24n, 27n]) {
    const noted = (await notedSince(hub, operator, from))!;
    const since = [...noted].filter(([number]) => number >= from);
    assert.equal(since.length, 27 - Number(from));
    const sum = since.reduce((all, [, brought]) => all + (brought.tag === "Deposit" ? brought.values[2] : 0n), 0n);
    assert.equal(sum, [...amounts].reduce((all, [number, amount]) => all + (number >= from ? amount : 0n), 0n));
    for (const [number, brought] of since) assert.equal(brought.tag, amounts.has(number) ? "Deposit" : "Record");
  }
  assert.equal((await hub.pool({ operator, token })).result.deposited, [...amounts.values()].reduce((a, b) => a + b));
});
