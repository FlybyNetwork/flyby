import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { type Flyby, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { COVER, reply } from "../src/bet.ts";
import { Predict } from "../src/predict.ts";
import { sign, startHouse } from "./house.ts";

const NONE = [0n, 0n] as const;

test("it adds to the smaller side what that lacks", () => {
  assert.deepEqual(reply([5n * TOKEN, 0n], NONE, COVER), { up: false, amount: 5n * TOKEN });
  assert.deepEqual(reply([0n, 7n * TOKEN], NONE, COVER), { up: true, amount: 7n * TOKEN });
  assert.equal(reply([5n * TOKEN, 5n * TOKEN], [0n, 5n * TOKEN], COVER), undefined);
  // They put more on it, or bet on both sides.
  assert.deepEqual(reply([9n * TOKEN, 5n * TOKEN], [0n, 5n * TOKEN], COVER), { up: false, amount: 4n * TOKEN });
  assert.deepEqual(reply([5n * TOKEN, 20n * TOKEN], [0n, 5n * TOKEN], COVER), { up: true, amount: 15n * TOKEN });
  assert.equal(reply([2n * COVER, COVER], [0n, COVER], COVER), undefined);
});

test("it stays out of an empty round and an even one, and stakes no more than its most or than it has", () => {
  assert.equal(reply(NONE, NONE, COVER), undefined);
  assert.equal(reply([5n * TOKEN, 5n * TOKEN + 1n], NONE, COVER), undefined);
  assert.equal(reply([1000n * TOKEN, 0n], NONE, 1000n * TOKEN)!.amount, COVER);
  assert.equal(reply([1000n * TOKEN, 0n], NONE, 3n * TOKEN)!.amount, 3n * TOKEN);
  // The contract takes no less than a tenth.
  assert.equal(reply([1000n * TOKEN, 0n], NONE, 0n), undefined);
});

test("its sign of life is in the page's folder, also if that has a space and an accent in its name", () => {
  const folder = mkdtempSync(join(tmpdir(), "my dir é ")), word = { app: "a", bot: "b", at: 1 };
  const page = new URL("public/", pathToFileURL(`${folder}/`));
  for (const at of [1, 2]) {
    const file = sign(page, { ...word, at });
    assert.equal(file, join(folder, "public", "house.json"));
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ...word, at });
  }
  assert.deepEqual([readdirSync(folder), readdirSync(join(folder, "public"))], [["public"], ["house.json"]]);
});

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;

/** A house on a pretended session, with what an earlier run left in its file. */
async function house(t: TestContext, left: object, balance: bigint, other: object = {}) {
  const app = toBase58(address(7));
  const file = join(mkdtempSync(join(tmpdir(), "house-")), "house.json");
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app, stakes: [], ...left }));
  const { market, pots, stakeOf, result, stake, claim } = Predict.v0_1;
  const calls: string[] = [];
  let tip = 0n;
  t.mock.method(market, "view", async () => ({ value: { open: 5n } }));
  t.mock.method(pots, "view", async () => ({ value: [2n * TOKEN, 0n] }));
  t.mock.method(stakeOf, "view", async ({ args }: { args: { round: bigint } }) => ({ value: args.round > 0n && args.round < 5n ? [1n, 0n] : [0n, 0n] }));
  t.mock.method(result, "view", async ({ args }: { args: { round: bigint } }) => ({ value: args.round > 0n && args.round < 4n ? {} : undefined }));
  t.mock.method(stake, "invocation", (_at: unknown, _gas: unknown, { round, up }: { round: bigint; up: boolean }) => calls.push(`stake ${round} ${up ? "up" : "down"}`));
  t.mock.method(claim, "invocation", (at: ContractAddress, _gas: unknown, { round }: { round: bigint }) => calls.push(`claim ${round} of ${at[0]}`));
  const flyby = {
    client: { getChainTip: async () => ({ blockHeight: ++tip }) },
    status: { tokens: [{ stellar: "C", engine: toBase58(address(8)) }], network: {} },
    // What it sends is seen above, and its answer is not looked at.
    wallet: () => ({ account: { address: address(9) }, executeAndWait: async () => { throw new Error("sent"); } }),
    balance: async () => balance,
    deposit: async () => calls.push("deposit"),
    faucet: async () => calls.push("faucet"),
    follow: () => () => {},
    ...other,
  } as unknown as Flyby;
  const said: { kind: string; job?: string; why?: string }[] = [], signs: number[] = [];
  const stop = await startHouse(flyby, app, file, (event) => said.push(event as typeof said[0]), () => signs.push(calls.length));
  t.after(stop);
  return { calls, said, signs, act: stop.act, saved: () => JSON.parse(readFileSync(file, "utf8")) };
}

test("a deposit that arrived while it was away is not waited for again", async (t) => {
  const { said, act, saved } = await house(t, { deposit: "xdr" }, 1000n * TOKEN);
  await act();
  await new Promise((done) => setTimeout(done, 100));
  assert.ok(said.some(({ kind }) => kind === "stocked"), JSON.stringify(said));
  assert.equal(saved().deposit, undefined);
});

test("it answers and collects also while no money can be brought, and from a market that was replaced", async (t) => {
  const old = toBase58(address(6));
  const { calls, act, saved } = await house(t, { stakes: [{ app: old, round: "3" }, { app: old, round: "0" }] }, TOKEN);
  await act();
  assert.equal(calls[0], "stake 5 down");
  assert.ok(calls.includes("claim 3 of 6"), calls.join());
  // Neither was confirmed, so both are remembered. Round 0 never had a stake.
  assert.deepEqual(saved().stakes.map(({ round }: { round: string }) => round), ["3", "5"]);
});

test("it plays while its deposit takes long, and one that cannot be made is not asked for at every event", async (t) => {
  const never = () => new Promise(() => {});
  const slow = await house(t, { deposit: "xdr" }, 20n * TOKEN, { deposit: never });
  await slow.act();
  assert.equal(slow.calls[0], "stake 5 down");

  const refused = await house(t, { app: toBase58(address(6)) }, 20n * TOKEN, { approve: async () => { throw new Error("no"); } });
  for (let i = 0; i < 5; i++) await refused.act();
  assert.deepEqual(refused.calls, ["faucet"], "nor does it stake in a market that may not take its tokens");
});

test("a bet that failed is tried once more at once, if the round still lacks it, and no third time", async (t) => {
  // Its purse stays under way, as it would look again once that is full.
  const deposit = () => new Promise(() => {});
  const { calls, signs, act } = await house(t, { deposit: "xdr" }, 20n * TOKEN, { deposit });
  await act();
  assert.deepEqual([calls, signs], [["stake 5 down", "stake 5 down"], []]);
  // The first got in, and only its answer was lost.
  let isIn = false;
  const executeAndWait = async () => { isIn = true; throw new Error("lost"); };
  const lost = await house(t, { deposit: "xdr" }, 20n * TOKEN, { deposit, wallet: () => ({ account: { address: address(9) }, executeAndWait }) });
  t.mock.method(Predict.v0_1.pots, "view", async () => ({ value: isIn ? [2n * TOKEN, 2n * TOKEN] : [2n * TOKEN, 0n] }));
  await lost.act();
  assert.deepEqual([lost.calls, lost.signs], [["stake 5 down"], [1]]);
});

test("it gives a sign of life only while it can cover bets", async (t) => {
  const executeAndWait = async () => ({ receipt: { outcome: {} } });
  const refused = await house(t, { app: toBase58(address(6)) }, COVER, { approve: async () => { throw new Error("no"); } });
  await refused.act();
  assert.deepEqual(refused.signs, [], "the market may not take its tokens");
  const failing = await house(t, {}, COVER);
  await failing.act();
  assert.deepEqual(failing.signs, [], "its stake did not go through");
  t.mock.method(Predict.v0_1.pots, "view", async () => ({ value: [0n, 0n] }));
  const idle = await house(t, {}, COVER, { wallet: () => ({ account: { address: address(9) }, executeAndWait }) });
  t.mock.method(Predict.v0_1.pots, "view", async () => ({ value: [0n, 0n] }));
  await idle.act();
  assert.ok(idle.signs.length > 0, "nobody bet");
});
