import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { type Flyby, isCall, type Kept, openHub, type StellarNetwork, TOKEN } from "@flyby/sdk";
import { Account, Contract, Keypair, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Predict } from "../src/predict.ts";
import { Predict as Rounds } from "../src/rounds.ts";
import { LOW, MOST, PURSE, startHouse } from "./house.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const APP = toBase58(address(7)), BEFORE = toBase58(address(6));

interface World {
  /** None in a market with the contract from before. */
  banked?: bigint;
  held: bigint;
  /** What it has on rounds of the market before, and which of those are over. */
  stakes?: Record<string, readonly [bigint, bigint]>;
  over?: string[];
  /** The round that takes stakes there. */
  open?: bigint;
  /** Friendbot or the faucet gives nothing. */
  isDry?: boolean;
  /** A round whose stake can't be read. */
  broken?: string;
}

const NET = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" } as StellarNetwork;
const HUB = StrKey.encodeContract(Buffer.alloc(32, 1)), XLM = StrKey.encodeContract(Buffer.alloc(32, 2));
const ME = address(9);
const hub = openHub(NET, HUB);
const argsOf = (from: string, amount: bigint) => ({ from, operator: 1, token: XLM, player: Buffer.from(ME), amount });

/** What is kept of a deposit under way. */
function depositOf(from: string, amount: bigint) {
  const call = new Contract(HUB).call("deposit", ...hub.spec.funcArgsToScVals("deposit", argsOf(from, amount)));
  return new TransactionBuilder(new Account(from, "1"), { fee: "100", networkPassphrase: NET.passphrase }).addOperation(call).setTimeout(60).build().toXdr();
}

/** A house on a pretended session, with what an earlier run left in its file. */
async function house(t: TestContext, left: object, world: World) {
  const dir = mkdtempSync(join(tmpdir(), "house-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "house.json");
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), engine: "22".repeat(32), app: APP, stakes: [], ...left }));
  const calls: string[] = [];
  let tip = 0n;
  t.mock.method(Predict.v0_1.bank, "view", async () => {
    if (world.banked === undefined) throw new Error("Contract view aborted with unknown selector 0xe562d59059c60ac3");
    return { value: world.banked };
  });
  t.mock.method(Predict.v0_1.fund, "invocation", (_at: unknown, _gas: unknown, { amount }: { amount: bigint }) => calls.push(`fund ${amount / TOKEN}`));
  t.mock.method(Rounds.v0_1.stakeOf, "view", async ({ args: { round } }: { args: { round: bigint } }) => {
    if (String(round) === world.broken) throw new Error("broken");
    return { value: world.stakes?.[String(round)] ?? [0n, 0n] };
  });
  t.mock.method(Rounds.v0_1.market, "view", async () => ({ value: { open: world.open ?? 5n } }));
  t.mock.method(Rounds.v0_1.result, "view", async ({ args: { round } }: { args: { round: bigint } }) => ({ value: world.over?.includes(String(round)) ? {} : null }));
  t.mock.method(Rounds.v0_1.claim, "invocation", (at: Uint8Array, _gas: unknown, { round }: { round: bigint }) => calls.push(`claim ${round} of ${toBase58(at as ContractAddress) === BEFORE ? "before" : "now"}`));
  const flyby = {
    client: { getChainTip: async () => ({ blockHeight: ++tip }), getBalance: async () => ({ rawBalance: 100n * TOKEN }) },
    status: { tokens: [{ stellar: XLM, engine: toBase58(address(8)) }], network: NET },
    // What it sends is seen above.
    wallet: () => ({ account: { address: ME }, executeAndWait: async () => ({ receipt: {} }) }),
    balance: async () => world.held,
    deposit: async (from: Keypair, token: string, _player: unknown, amount: bigint, kept: Kept) => {
      // The SDK's own check: it takes up what is kept only if that is the same call.
      assert.ok(isCall(NET, kept.get()!, hub, "deposit", argsOf(from.publicKey(), amount)), "kept holds a different deposit");
      assert.equal(token, XLM);
      calls.push("deposit");
    },
    faucet: async () => {
      calls.push("faucet");
      if (world.isDry) throw new Error("Too many requests");
    },
    approve: async () => calls.push("approve"),
  } as unknown as Flyby;
  const reports: { kind: string; job?: string; why?: string }[] = [];
  const stop = await startHouse(flyby, APP, file, (event) => reports.push(event as (typeof reports)[number]));
  t.after(stop);
  await stop.opened;
  return { calls, reports, saved: JSON.parse(readFileSync(file, "utf8")) };
}

test("it fills a bank that is low, and leaves another alone", async (t) => {
  assert.deepEqual((await house(t, {}, { banked: LOW - 1n, held: PURSE })).calls, ["fund 1000"]);
  assert.deepEqual((await house(t, {}, { banked: LOW, held: PURSE })).calls, []);
});

test("it fills the bank ten times an hour at most, also when it is started again, and says once that it holds back", async (t) => {
  const { calls, reports, saved } = await house(t, {}, { banked: 0n, held: PURSE });
  assert.deepEqual([calls.length, saved.fills.length, reports.map(({ kind }) => kind)], [1, 1, ["stocked"]]);
  const ago = (...minutes: number[]) => minutes.map((one) => Date.now() - one * 60_000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const full = await house(t, { fills: ago(59, 50, 45, 40, 35, 30, 25, 20, 15, 10) }, { banked: 0n, held: PURSE });
  const { bank } = Predict.v0_1 as unknown as { bank: { view: { mock: { callCount(): number } } } };
  // Its next look.
  t.mock.timers.tick(5000);
  for (let i = 0; i < 50; i++) await new Promise(setImmediate);
  assert.equal(bank.view.mock.callCount(), 2);
  t.mock.timers.reset();
  assert.deepEqual([MOST, full.calls, full.reports.map(({ kind }) => kind)], [10, [], ["holding back"]]);
  const again = await house(t, { fills: ago(61, 50, 45, 40, 35, 30, 25, 20, 15, 10) }, { banked: 0n, held: PURSE });
  assert.deepEqual([again.calls, again.saved.fills.length], [["fund 1000"], 10]);
});

test("a deposit that was under way when it stopped is ended, not made again, also one of the program that still bet", async (t) => {
  // As the program before this one kept it, for the 1,000 XLM that it always brought.
  const owner = Keypair.fromRawEd25519Seed(Buffer.from("11".repeat(32), "hex"));
  const deposit = depositOf(owner.publicKey(), 1000n * TOKEN);
  const { calls, saved, reports } = await house(t, { deposit }, { banked: 0n, held: PURSE });
  assert.deepEqual([calls, saved.deposit, reports.map(({ kind }) => kind)], [["deposit", "fund 1000"], undefined, ["stocked"]]);
});

test("a market that was put there anew is allowed its tokens first", async (t) => {
  const { calls, saved } = await house(t, { app: BEFORE }, { banked: 0n, held: PURSE });
  assert.deepEqual([calls, saved.app], [["faucet", "approve", "fund 1000"], APP]);
});

test("what it had on rounds of the market before is collected, and nothing that is still open is forgotten", async (t) => {
  const stakes = ["1", "2", "3", "4"].map((round) => ({ app: BEFORE, round }));
  const { calls, saved, reports } = await house(t, { stakes }, {
    banked: LOW, held: 0n, stakes: { 1: [5n, 0n], 2: [0n, 0n], 3: [0n, 7n], 4: [1n, 1n] }, over: ["1", "2", "4"],
  });
  assert.deepEqual(calls, ["claim 1 of before", "claim 4 of before"]);
  assert.deepEqual([saved.stakes, reports], [[{ app: BEFORE, round: "3" }], []]);
});

test("a round that still takes stakes is not forgotten, and one before it without a stake or a result is", async (t) => {
  const stakes = ["4", "5"].map((round) => ({ app: BEFORE, round }));
  const { saved } = await house(t, { stakes }, { banked: LOW, held: 0n, open: 5n });
  assert.deepEqual(saved.stakes, [{ app: BEFORE, round: "5" }]);
});

test("after a filling that failed it asks for nothing for a minute", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const { calls } = await house(t, { app: BEFORE }, { banked: 0n, held: 0n, isDry: true });
  const looks = async (times: number) => {
    for (let i = 0; i < times; i++) {
      t.mock.timers.tick(5000);
      for (let turns = 0; turns < 50; turns++) await new Promise(setImmediate);
    }
  };
  await looks(11);
  assert.deepEqual(calls, ["faucet"]);
  await looks(2);
  assert.deepEqual(calls, ["faucet", "faucet"]);
});

test("a round that can't be read keeps it from nothing else", async (t) => {
  const stakes = ["1", "2"].map((round) => ({ app: BEFORE, round }));
  const { calls, saved, reports } = await house(t, { stakes }, { banked: 0n, held: PURSE, broken: "1", stakes: { 2: [5n, 0n] }, over: ["2"] });
  assert.deepEqual([calls, saved.stakes], [["fund 1000", "claim 2 of before"], [{ app: BEFORE, round: "1" }]]);
  assert.deepEqual(reports.filter((one) => one.kind === "retrying"), [{ kind: "retrying", job: "collect 1", why: "broken" }]);
});

test("at a market that was not replaced it says what to do", async (t) => {
  const { calls, reports } = await house(t, {}, { held: PURSE });
  assert.deepEqual([calls, reports.length], [[], 1]);
  assert.match(reports[0]!.why!, /^This market still has the contract with rounds.* --replace$/);
});
