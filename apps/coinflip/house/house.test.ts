import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { type Flyby, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Coinflip } from "../src/coinflip.ts";
import { LOW, PURSE, startHouse } from "./house.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const APP = toBase58(address(7));

/** A house on a pretended session, with what an earlier run left in its file. */
async function house(t: TestContext, left: object, world: { banked: bigint; held: bigint }) {
  const dir = mkdtempSync(join(tmpdir(), "house-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "house.json");
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app: APP, ...left }));
  const calls: string[] = [];
  let tip = 0n;
  t.mock.method(Coinflip.v0_1.bank, "view", async () => ({ value: world.banked }));
  t.mock.method(Coinflip.v0_1.fund, "invocation", (_at: unknown, _gas: unknown, { amount }: { amount: bigint }) => calls.push(`fund ${amount / TOKEN}`));
  const flyby = {
    client: { getChainTip: async () => ({ blockHeight: ++tip }) },
    status: { tokens: [{ stellar: "C", engine: toBase58(address(8)) }], network: {} },
    // What it sends is seen above.
    wallet: () => ({ account: { address: address(9) }, executeAndWait: async () => { throw new Error("sent"); } }),
    balance: async () => world.held,
    deposit: async () => calls.push("deposit"),
    faucet: async () => calls.push("faucet"),
    approve: async () => calls.push("approve"),
  } as unknown as Flyby;
  const stop = await startHouse(flyby, APP, file, () => {});
  t.after(stop);
  await stop.opened;
  return { calls, saved: () => JSON.parse(readFileSync(file, "utf8")) };
}

test("it fills a bank that is low, and leaves another alone", async (t) => {
  assert.deepEqual((await house(t, {}, { banked: LOW - 1n, held: PURSE })).calls, ["fund 2000"]);
  assert.deepEqual((await house(t, {}, { banked: LOW, held: PURSE })).calls, []);
});

test("a deposit that was under way when it stopped is ended, not made again", async (t) => {
  const { calls, saved } = await house(t, { deposit: "xdr" }, { banked: 0n, held: PURSE });
  assert.deepEqual([calls, saved().deposit], [["deposit", "fund 2000"], undefined]);
});

test("a coin that was put there anew is allowed its tokens first", async (t) => {
  const { calls, saved } = await house(t, { app: toBase58(address(6)) }, { banked: 0n, held: PURSE });
  assert.deepEqual([calls, saved().app], [["faucet", "approve", "fund 2000"], APP]);
});
