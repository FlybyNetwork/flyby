import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { type Flyby, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Predict } from "../src/predict.ts";
import { Predict as Rounds } from "../src/rounds.ts";
import { LOW, MOST, PURSE, startHouse } from "./house.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const APP = toBase58(address(7)), BEFORE = toBase58(address(6));

interface World {
  banked: bigint;
  held: bigint;
  /** What it has on rounds of the market before, and which of those are over. */
  stakes?: Record<string, readonly [bigint, bigint]>;
  over?: string[];
  /** A round whose stake can't be read. */
  broken?: string;
}

/** A house on a pretended session, with what an earlier run left in its file. */
async function house(t: TestContext, left: object, world: World) {
  const dir = mkdtempSync(join(tmpdir(), "house-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "house.json");
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app: APP, ...left }));
  const calls: string[] = [];
  let tip = 0n;
  t.mock.method(Predict.v0_1.bank, "view", async () => ({ value: world.banked }));
  t.mock.method(Predict.v0_1.fund, "invocation", (_at: unknown, _gas: unknown, { amount }: { amount: bigint }) => calls.push(`fund ${amount / TOKEN}`));
  t.mock.method(Rounds.v0_1.stakeOf, "view", async ({ args: { round } }: { args: { round: bigint } }) => {
    if (String(round) === world.broken) throw new Error("broken");
    return { value: world.stakes?.[String(round)] ?? [0n, 0n] };
  });
  t.mock.method(Rounds.v0_1.result, "view", async ({ args: { round } }: { args: { round: bigint } }) => ({ value: world.over?.includes(String(round)) ? {} : null }));
  t.mock.method(Rounds.v0_1.claim, "invocation", (at: Uint8Array, _gas: unknown, { round }: { round: bigint }) => calls.push(`claim ${round} of ${toBase58(at as ContractAddress) === BEFORE ? "before" : "now"}`));
  const flyby = {
    client: { getChainTip: async () => ({ blockHeight: ++tip }), getBalance: async () => ({ rawBalance: 100n * TOKEN }) },
    status: { tokens: [{ stellar: "C", engine: toBase58(address(8)) }], network: {} },
    // What it sends is seen above.
    wallet: () => ({ account: { address: address(9) }, executeAndWait: async () => ({ receipt: {} }) }),
    balance: async () => world.held,
    deposit: async () => calls.push("deposit"),
    faucet: async () => calls.push("faucet"),
    approve: async () => calls.push("approve"),
  } as unknown as Flyby;
  const reports: { kind: string; job?: string; why?: string }[] = [];
  const stop = await startHouse(flyby, APP, file, (event) => reports.push(event as (typeof reports)[number]));
  t.after(stop);
  await stop.opened;
  return { calls, reports, saved: JSON.parse(readFileSync(file, "utf8")) };
}

test("it fills a bank that is low, and leaves another alone", async (t) => {
  assert.deepEqual((await house(t, {}, { banked: LOW - 1n, held: PURSE })).calls, ["fund 2000"]);
  assert.deepEqual((await house(t, {}, { banked: LOW, held: PURSE })).calls, []);
});

test("it fills the bank five times an hour at most, also when it is started again, and says once that it holds back", async (t) => {
  const { calls, reports, saved } = await house(t, {}, { banked: 0n, held: PURSE });
  assert.deepEqual([calls.length, saved.fills.length, reports.map(({ kind }) => kind)], [1, 1, ["stocked"]]);
  const ago = (...minutes: number[]) => minutes.map((one) => Date.now() - one * 60_000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const full = await house(t, { fills: ago(59, 40, 30, 20, 10) }, { banked: 0n, held: PURSE });
  const { bank } = Predict.v0_1 as unknown as { bank: { view: { mock: { callCount(): number } } } };
  // Its next look.
  t.mock.timers.tick(5000);
  for (let i = 0; i < 50; i++) await new Promise(setImmediate);
  assert.equal(bank.view.mock.callCount(), 2);
  t.mock.timers.reset();
  assert.deepEqual([MOST, full.calls, full.reports.map(({ kind }) => kind)], [5, [], ["holding back"]]);
  const again = await house(t, { fills: ago(61, 40, 30, 20, 10) }, { banked: 0n, held: PURSE });
  assert.deepEqual([again.calls, again.saved.fills.length], [["fund 2000"], 5]);
});

test("a deposit that was under way when it stopped is ended, not made again", async (t) => {
  const { calls, saved } = await house(t, { deposit: "xdr" }, { banked: 0n, held: PURSE });
  assert.deepEqual([calls, saved.deposit], [["deposit", "fund 2000"], undefined]);
});

test("a market that was put there anew is allowed its tokens first", async (t) => {
  const { calls, saved } = await house(t, { app: BEFORE }, { banked: 0n, held: PURSE });
  assert.deepEqual([calls, saved.app], [["faucet", "approve", "fund 2000"], APP]);
});

test("what it had on rounds of the market before is collected, and nothing that is still open is forgotten", async (t) => {
  const stakes = ["1", "2", "3", "4"].map((round) => ({ app: BEFORE, round }));
  const { calls, saved, reports } = await house(t, { stakes }, {
    banked: LOW, held: 0n, stakes: { 1: [5n, 0n], 2: [0n, 0n], 3: [0n, 7n], 4: [1n, 1n] }, over: ["1", "2", "4"],
  });
  assert.deepEqual(calls, ["claim 1 of before", "claim 4 of before"]);
  assert.deepEqual([saved.stakes, reports], [[{ app: BEFORE, round: "3" }], []]);
});

test("a market before that can't be read keeps the bank from nothing", async (t) => {
  const { calls, saved, reports } = await house(t, { stakes: [{ app: BEFORE, round: "1" }] }, { banked: 0n, held: PURSE, broken: "1" });
  assert.deepEqual([calls, saved.stakes.length], [["fund 2000"], 1]);
  assert.deepEqual(reports.filter((one) => one.kind === "retrying"), [{ kind: "retrying", job: "collect", why: "broken" }]);
});
