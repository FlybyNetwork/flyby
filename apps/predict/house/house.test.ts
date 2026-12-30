import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { type Flyby, isCall, type Kept, NoAnswer, NotTaken, openHub, type StellarNetwork, TOKEN } from "@flyby/sdk";
import { Account, Contract, Keypair, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { predict, Predict } from "../src/predict.ts";
import { Predict as Rounds } from "../src/rounds.ts";
import { LOW, MOST, OVERDUE_MS, PURSE, startHouse } from "./house.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const APP = toBase58(address(7)), BEFORE = toBase58(address(6));

interface World {
  /** None in a market with the contract from before. */
  banked?: bigint;
  held: bigint;
  isOpen?: boolean;
  /** What its gateway says of the session. */
  says?: { closing?: boolean; full?: boolean };
  /** What it has on rounds of the market before, and which of those are over. */
  stakes?: Record<string, readonly [bigint, bigint]>;
  over?: string[];
  /** The round that takes stakes there, and none if that market is gone. */
  open?: bigint | null;
  /** What the market's contract told, oldest first: how long ago a bet ended, or that one was settled. */
  events?: { block: bigint; bet?: readonly [id: bigint, ago: number]; settled?: bigint }[];
  /** What the contract or the session says to settling a bet. */
  refuses?: Record<string, string>;
  /** How long it takes to settle one. */
  secondsEach?: number;
  /** Its events can't be read. */
  isDeaf?: boolean;
  /** Stellar never answers to a deposit. */
  isStuck?: boolean;
  /** A deposit that Stellar took doesn't arrive. */
  isLost?: boolean;
  /** What becomes of the call that fills the bank. */
  fundFails?: Error;
  /** Friendbot or the faucet gives nothing. */
  isDry?: boolean;
  /** A round whose stake can't be read. */
  broken?: string;
  /** The oldest block that the session still has. Each takes a second from when the tests began. */
  oldest?: bigint;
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
  t.mock.method(Predict.v0_1.fund, "invocation", (_at: unknown, _gas: unknown, { amount }: { amount: bigint }) => (calls.push(`fund ${amount / TOKEN}`), {}));
  t.mock.method(Rounds.v0_1.stakeOf, "view", async ({ args: { round } }: { args: { round: bigint } }) => {
    if (String(round) === world.broken) throw new Error("broken");
    return { value: world.stakes?.[String(round)] ?? [0n, 0n] };
  });
  t.mock.method(Rounds.v0_1.market, "view", async () => ({ value: world.open === null ? null : { open: world.open ?? 5n } }));
  t.mock.method(Rounds.v0_1.result, "view", async ({ args: { round } }: { args: { round: bigint } }) => ({ value: world.over?.includes(String(round)) ? {} : null }));
  t.mock.method(Rounds.v0_1.claim, "invocation", (at: Uint8Array, _gas: unknown, { round }: { round: bigint }) => calls.push(`claim ${round} of ${toBase58(at as ContractAddress) === BEFORE ? "before" : "now"}`));
  t.mock.method(Predict.v0_1.settle, "invocation", (_at: unknown, _gas: unknown, { id }: { id: bigint }) => {
    calls.push(`settle ${id}`);
    if (world.secondsEach) t.mock.timers.tick(1000 * world.secondsEach);
    return world.refuses?.[String(id)];
  });
  const { BetEvent, SettleEvent } = predict.v0_1;
  t.mock.method(BetEvent, "decode", (({ bet }: { bet?: [bigint, number] }) => bet && { fields: { bet: { id: bet[0], ends: BigInt(START - bet[1]) } } }) as never);
  t.mock.method(SettleEvent, "decode", (({ settled }: { settled?: bigint }) => settled && { fields: { bet: { id: settled } } }) as never);
  let pages = 0;
  /** Newest first, two to a page. */
  const getEvents = async ({ cursor }: { cursor?: string }) => {
    if (world.isDeaf) throw new Error("no events");
    pages++;
    const { oldest = 1n } = world, all = (world.events ?? []).filter(({ block }) => oldest === 1n || block >= oldest).toReversed(), from = Number(cursor ?? 0);
    return { events: all.slice(from, from + 2).map((event) => ({ event, blockHeight: event.block })), nextCursor: from + 2 < all.length ? String(from + 2) : null, oldestIndexedBlockHeight: oldest };
  };
  const getBlockByHeight = async ({ blockHeight }: { blockHeight: bigint }) => ({ blockTimepoint: (BigInt(START) + blockHeight * 1000n) * 1_000_000n });
  t.mock.method(Predict.v0_1.look, "view", async () => ({ value: { is_open: world.isOpen ?? true } }));
  t.mock.method(globalThis, "fetch", async () => Response.json(world.says ?? {}));
  const flyby = {
    url: "http://session",
    client: { getEvents, getBlockByHeight, getChainTip: async () => ({ blockHeight: ++tip }), getBalance: async () => ({ rawBalance: 100n * TOKEN }) },
    status: { tokens: [{ stellar: XLM, engine: toBase58(address(8)) }], network: NET },
    // What it sends is seen above.
    wallet: () => ({ account: { address: ME }, executeAndWait: async ({ invocation }: { invocation: unknown }) => {
      if (typeof invocation === "string") throw new NotTaken(invocation);
      if (typeof invocation === "object" && world.fundFails) throw world.fundFails;
      return { receipt: {} };
    } }),
    balance: async () => world.held,
    deposit: async (from: Keypair, token: string, _player: unknown, amount: bigint, kept: Kept) => {
      // The SDK's own check: it takes up what is kept only if that is the same call.
      assert.ok(isCall(NET, kept.get()!, hub, "deposit", argsOf(from.publicKey(), amount)), "kept holds a different deposit");
      assert.equal(token, XLM);
      calls.push("deposit");
      if (world.isStuck) await new Promise(() => {});
    },
    faucet: async () => {
      calls.push("faucet");
      if (world.isDry) throw new Error("Too many requests");
    },
    approve: async () => calls.push("approve"),
  } as unknown as Flyby;
  /** Its jobs that go wrong. */
  const wrong = new Set<string>();
  const signs = { went: (job: string, well: boolean) => void (well ? wrong.delete(job) : wrong.add(job)), over: (job: string) => void wrong.delete(job), alive() {} };
  const reports: { kind: string; job?: string; why?: string }[] = [];
  const stop = await startHouse(flyby, APP, file, (event) => reports.push(event as (typeof reports)[number]), signs);
  t.after(stop);
  const turns = async () => { for (let i = 0; i < 100; i++) await new Promise(setImmediate); };
  await (world.isStuck || world.isLost ? turns() : stop.opened);
  /** Its next looks. */
  const looks = async (times: number) => {
    for (let i = 0; i < times; i++) {
      t.mock.timers.tick(5000);
      await turns();
    }
  };
  const kept = () => JSON.parse(readFileSync(file, "utf8"));
  return { calls, reports, looks, stop, wrong, pages: () => pages, kept, saved: kept() };
}
const START = Date.now();

test("it fills a bank that is low, and leaves another alone", async (t) => {
  assert.deepEqual((await house(t, {}, { banked: LOW - 1n, held: PURSE })).calls, ["fund 1000"]);
  assert.deepEqual((await house(t, {}, { banked: LOW, held: PURSE })).calls, []);
});

test("a bank that is low, or a bet that can't be settled, is a job that goes wrong for as long as it lasts", async (t) => {
  clock(t);
  const full = await house(t, {}, { banked: LOW, held: PURSE });
  assert.deepEqual([...full.wrong], []);
  // Neither is tried again at each look.
  const dry = await house(t, {}, { banked: 0n, held: 0n, isDry: true });
  for (let i = 0; i < 15; i++, await dry.looks(1)) assert.deepEqual([...dry.wrong], ["bank"]);
  const refuses: Record<string, string> = { 1: "NoPrice" };
  const stuck = await house(t, {}, { banked: LOW, held: PURSE, events: [{ block: 1n, bet: [1n, 60_000] }], refuses });
  for (let i = 0; i < 15; i++, await stuck.looks(1)) assert.deepEqual([...stuck.wrong], ["settle"]);
  delete refuses["1"];
  await stuck.looks(13);
  assert.deepEqual([...stuck.wrong], []);
});

test("a market that went home, or a session that is about to end or has no room, gets nothing for its bank, and that's no trouble", async (t) => {
  for (const world of [{ isOpen: false }, { says: { closing: true } }, { says: { full: true } }]) {
    const { calls, wrong, saved } = await house(t, {}, { banked: 0n, held: PURSE, ...world });
    assert.deepEqual([calls, [...wrong], saved.fills], [[], [], undefined]);
  }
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

test("a round of a market that is gone is forgotten if there is no stake on it, as none can come any more", async (t) => {
  const stakes = ["4", "5"].map((round) => ({ app: BEFORE, round }));
  const { saved, reports } = await house(t, { stakes }, { banked: LOW, held: 0n, open: null, stakes: { 4: [5n, 0n] } });
  assert.deepEqual([saved.stakes, reports], [[{ app: BEFORE, round: "4" }], []]);
});

const full = { banked: LOW, held: 0n };
/** Both clocks go by the mocked time: the computer's, and the one that nobody sets. Gives back what sets the first alone. */
function clock(t: TestContext) {
  let off = 0;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  const now = Date.now;
  t.mock.method(performance, "now", () => now() - START + 1);
  t.mock.method(Date, "now", () => now() + off);
  return (ms: number) => void (off = ms);
}

test("it settles a bet that is still open long after its end, and no other", async (t) => {
  clock(t);
  const events = [
    { block: 1n, bet: [1n, OVERDUE_MS + 5] }, { block: 2n, bet: [2n, OVERDUE_MS + 4] }, { block: 3n, bet: [3n, OVERDUE_MS] }, { block: 4n, bet: [4n, OVERDUE_MS - 1] },
    { block: 5n, settled: 2n }, { block: 6n, bet: [6n, -9000] },
  ] as const;
  const { calls, reports, looks } = await house(t, {}, { ...full, events: [...events] });
  assert.deepEqual([calls, reports], [["settle 1", "settle 3"], [{ kind: "settled", bet: "1" }, { kind: "settled", bet: "3" }]]);
  await looks(1);
  assert.deepEqual(calls.slice(2), ["settle 4"]);
  await looks(5);
  assert.deepEqual(calls.slice(3), ["settle 6"]);
});

test("with every bet settled in time it sends nothing", async (t) => {
  clock(t);
  const events = Array.from({ length: 9 }, (_, i) => [{ block: BigInt(2 * i), bet: [BigInt(i + 1), 60_000] as const }, { block: BigInt(2 * i + 1), settled: BigInt(i + 1) }]).flat();
  const { calls, reports, looks } = await house(t, {}, { ...full, events });
  await looks(30);
  assert.deepEqual([calls, reports], [[], []]);
});

test("started again it reads from the oldest bet that was open, and in a new market everything", async (t) => {
  clock(t);
  const events = [...Array.from({ length: 40 }, (_, i) => ({ block: BigInt(i), settled: BigInt(i + 100) })), { block: 50n, bet: [1n, 0] as const }, { block: 51n, settled: 90n }, { block: 60n, settled: 91n }];
  const first = await house(t, {}, { ...full, events });
  assert.deepEqual([first.calls, first.saved.since], [[], { app: APP, block: "50" }]);
  first.stop();
  t.mock.timers.tick(OVERDUE_MS);
  const again = await house(t, { since: first.saved.since }, { ...full, events });
  again.stop();
  assert.deepEqual([again.calls, again.pages()], [["settle 1"], 2]);
  const other = await house(t, { since: { app: BEFORE, block: "60" } }, { ...full, events });
  assert.deepEqual([other.calls, other.pages()], [["settle 1"], 22]);
});

test("it says so if the session let blocks go that it had not read", async (t) => {
  clock(t);
  const { reports, looks } = await house(t, { since: { app: APP, block: "50" } }, { ...full, oldest: 65n, events: [{ block: 70n, bet: [2n, 0] }, { block: 71n, settled: 2n }] });
  await looks(3);
  assert.deepEqual(reports, [{ kind: "unseen", from: 50, until: 65 }]);
});

test("a quiet market is not said to have gone unseen, whether the house ran on or was started again", async (t) => {
  clock(t);
  const world: World = { ...full, events: [{ block: 1n, bet: [1n, 0] }, { block: 2n, settled: 1n }] };
  const { reports, looks, kept, stop } = await house(t, {}, world);
  await looks(20);
  // Nothing came in the 100 seconds since, and the session has let all from before go.
  world.oldest = 90n;
  await looks(1);
  world.events!.push({ block: 120n, bet: [2n, 0] }, { block: 121n, settled: 2n });
  await looks(3);
  assert.deepEqual(reports, []);
  stop();
  const { since } = kept(), restarted = async (oldest: bigint) => (await house(t, { since }, { ...full, oldest, events: [] })).reports;
  assert.deepEqual(await restarted(110n), []);
  // It was away for longer than the session keeps blocks.
  assert.deepEqual(await restarted(200n), [{ kind: "unseen", from: Number(since.block), until: 200 }]);
});

test("it misses none if it could not read the events for a while", async (t) => {
  clock(t);
  const world: World = { ...full, events: [{ block: 1n, bet: [1n, 0] }] };
  const { calls, reports, looks } = await house(t, {}, world);
  world.isDeaf = true;
  world.events!.push({ block: 2n, bet: [2n, 0] }, { block: 3n, bet: [3n, 0] }, { block: 4n, bet: [4n, 0] }, { block: 5n, settled: 3n });
  await looks(3);
  assert.deepEqual([calls, reports.map(({ kind, job }) => `${kind} ${job}`)], [[], Array(3).fill("retrying settle")]);
  world.isDeaf = false;
  await looks(1);
  assert.deepEqual(calls, ["settle 1", "settle 2", "settle 4"]);
});

test("a bet that can't be settled holds up no other, and is tried again a minute later", async (t) => {
  clock(t);
  const world: World = { ...full, events: [1n, 2n, 3n].map((id) => ({ block: id, bet: [id, 60_000] as const })), refuses: { 1: "NotOver", 2: "NoBet" } };
  const { calls, reports, looks } = await house(t, {}, world);
  assert.deepEqual([calls, reports], [["settle 1", "settle 2", "settle 3"], [{ kind: "retrying", job: "settle 1", why: "NotOver" }, { kind: "settled", bet: "3" }]]);
  await looks(11);
  assert.equal(calls.length, 3);
  world.refuses = {};
  await looks(1);
  assert.deepEqual(calls.slice(3), ["settle 1"]);
});

test("a clock that was a day ahead and is set right holds up no bet that is overdue, nor the bank", async (t) => {
  const set = clock(t);
  set(86_400_000);
  const world: World = { ...full, events: [1n, 2n].map((id) => ({ block: id, bet: [id, 60_000] as const })), refuses: { 1: "NotOver" } };
  const { calls, looks } = await house(t, {}, world);
  assert.deepEqual(calls, ["settle 1", "settle 2"]);
  Object.assign(world, { refuses: {}, banked: 0n, held: PURSE, fundFails: new NotTaken("full") });
  await looks(1);
  assert.deepEqual(calls.slice(2), ["fund 1000"]);
  set(0);
  await looks(10);
  assert.deepEqual(calls.slice(3), [], "within the minute");
  await looks(1);
  assert.deepEqual(calls.slice(3), ["settle 1"]);
  await looks(1);
  assert.deepEqual(calls.slice(4), ["fund 1000"]);
});

test("a clock that is set right a day back neither lengthens the wait for a deposit nor keeps the house from noting how far it read", async (t) => {
  const set = clock(t);
  set(86_400_000);
  const owner = Keypair.fromRawEd25519Seed(Buffer.from("11".repeat(32), "hex"));
  const world: World = { banked: 0n, held: 0n, isLost: true, events: [{ block: 1n, bet: [1n, -86_400_000] }, { block: 2n, settled: 1n }] };
  const { reports, looks, kept } = await house(t, { deposit: depositOf(owner.publicKey(), PURSE) }, world);
  assert.equal(kept().since.block, "2");
  world.events!.push({ block: 9n, settled: 1n });
  set(0);
  await looks(13);
  assert.equal(kept().since.block, "9");
  assert.equal(reports.length, 0);
  await looks(6);
  assert.match(String(reports[0]?.why), /did not arrive/);
});

test("fillings from a clock that was a day ahead hold none back once that is set right, also after a restart", async (t) => {
  const set = clock(t);
  set(86_400_000);
  const world: World = { banked: 0n, held: PURSE };
  const ahead = await house(t, {}, world);
  await ahead.looks(12 * MOST + 12);
  assert.deepEqual([ahead.calls.length, ahead.reports.at(-1)!.kind], [MOST, "holding back"]);
  ahead.stop();
  set(0);
  const { calls, kept } = await house(t, { fills: ahead.kept().fills }, world);
  assert.deepEqual([calls, kept().fills.length], [["fund 1000"], 1]);
});

test("fillings from a clock that was a day ahead don't count a day later either, if the bank was full until then", async (t) => {
  const set = clock(t);
  set(86_400_000);
  const world: World = { banked: 0n, held: PURSE };
  const { calls, kept, looks } = await house(t, {}, world);
  await looks(12 * MOST + 12);
  assert.equal(calls.length, MOST);
  world.banked = LOW;
  set(0);
  await looks(1);
  assert.deepEqual(kept().fills, []);
  set(86_400_000);
  world.banked = 0n;
  await looks(1);
  assert.equal(calls.length, MOST + 1);
});

test("a clock that is ahead or behind has no bet settled twice within a minute, and none before it is overdue by that clock", async (t) => {
  const set = clock(t);
  const world: World = { ...full, events: [{ block: 1n, bet: [1n, 60_000] }, { block: 2n, bet: [2n, -600_000] }], refuses: { 1: "NotOver", 2: "NotOver" } };
  const { calls, looks } = await house(t, {}, world);
  assert.deepEqual(calls, ["settle 1"]);
  set(-86_400_000);
  await looks(3);
  assert.equal(calls.length, 1);
  set(86_400_000);
  await looks(8);
  assert.deepEqual(calls.slice(1), ["settle 2"], "the first had its try less than a minute ago");
});

test("however many bets are overdue, it looks after the bank in between", async (t) => {
  clock(t);
  const world: World = { ...full, events: Array.from({ length: 12 }, (_, i) => ({ block: BigInt(i), bet: [BigInt(i + 1), 60_000] as const })), secondsEach: 2 };
  const { calls, looks } = await house(t, {}, world);
  assert.deepEqual(calls, ["settle 1", "settle 2", "settle 3"]);
  world.banked = 0n;
  world.held = PURSE;
  await looks(1);
  assert.deepEqual(calls.slice(3), ["fund 1000", "settle 4", "settle 5", "settle 6"]);
});

test("while Stellar takes its time with a deposit, overdue bets are settled and no second one is made", async (t) => {
  clock(t);
  const owner = Keypair.fromRawEd25519Seed(Buffer.from("11".repeat(32), "hex"));
  const world: World = { banked: 0n, held: 0n, isStuck: true, events: [{ block: 1n, bet: [1n, 60_000] }, { block: 2n, bet: [2n, 0] }] };
  const { calls, looks } = await house(t, { deposit: depositOf(owner.publicKey(), PURSE) }, world);
  assert.deepEqual(calls, ["deposit", "settle 1"]);
  await looks(60);
  assert.deepEqual(calls, ["deposit", "settle 1", "settle 2"]);
});

test("a filling without an answer counts in the hour, as it may have landed, and one that surely failed doesn't", async (t) => {
  clock(t);
  const world: World = { banked: 0n, held: PURSE, fundFails: new NoAnswer("lost") };
  const lost = await house(t, {}, world);
  assert.equal(lost.saved.fills.length, 1);
  await lost.looks(12 * MOST + 12);
  assert.deepEqual([lost.calls.length, lost.kept().fills.length, lost.reports.at(-1)!.kind], [MOST, MOST, "holding back"]);
  lost.stop();
  for (const why of [new NotTaken("full"), Object.assign(new Error("TooSmall"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } })]) {
    world.fundFails = why;
    const failed = await house(t, {}, world);
    await failed.looks(12 * MOST + 12);
    assert.deepEqual([failed.calls.length > MOST, failed.kept().fills], [true, []]);
    failed.stop();
  }
});

test("after a filling that failed it asks for nothing for a minute", async (t) => {
  clock(t);
  const { calls, looks } = await house(t, { app: BEFORE }, { banked: 0n, held: 0n, isDry: true });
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
