import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { type Flyby, NotTaken } from "@flyby/sdk";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Roulette, roulette } from "../src/roulette.ts";
import { BETS_MS, CLEAR_MS, closes, DOLLAR, LAND_MS, LEAST, LOST_MS, ROUND_MS, SPOTS } from "../src/table.ts";
import { AGAIN_MS, choose, POOL, startHouse } from "./house.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const APP = toBase58(address(7));
const ROUND = 1000;
const [WAITING, ROLLING, LANDED, VOID] = [0n, 1n, 2n, 3n];

test("a computer bets ten cents to five dollars on two or three spots, and risks little of the bank", () => {
  for (let i = 0; i < 500; i++) {
    const chips = choose();
    assert.ok(chips.length === 2 || chips.length === 3);
    assert.equal(new Set(chips.map(({ spot }) => spot)).size, chips.length);
    for (const { spot, amount } of chips) {
      assert.ok(spot >= 0n && spot < SPOTS);
      assert.ok(amount >= LEAST && amount <= (spot <= 36n ? 1n : 5n) * DOLLAR);
    }
  }
});

/** A house on a pretended session at a time of ours, with what an earlier run left in its file. */
async function house(t: TestContext, at: number, left: object = {}, world: { banked?: bigint; faucet?: bigint; gone?: boolean; says?: object; onGift?: () => void; balls?: Record<number, bigint>; isPoor?: boolean; refuse?: number; stop?: number; breaks?: string; isAlone?: () => boolean; isCleared?: (round: number) => boolean } = {}) {
  let now = at;
  t.mock.method(Date, "now", () => now);
  const dir = mkdtempSync(join(tmpdir(), "house-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "house.json");
  const key = (n: number) => String(n).repeat(64);
  writeFileSync(file, JSON.stringify({ bank: key(1), players: [2, 3, 4].map(key), app: APP, next: ROUND, bets: [], ...left }));
  const held: Record<number, bigint> = { 1: 0n, 2: 500n * DOLLAR, 3: 500n * DOLLAR, 4: 500n * DOLLAR };
  const balls: Record<number, bigint> = { ...world.balls };
  const calls: string[] = [];
  const said: { kind: string; job?: string; why?: string }[] = [];
  let [banked, tip, gifts, refuse] = [world.banked ?? POOL, 0n, 0, world.refuse ?? 0];
  const bets = new Map<string, bigint[]>();
  const { table, ball, bank, betsOf, fund, bet, spin, collect, clear, void: giveBack } = Roulette.v0_1;
  t.mock.method(table, "view", async () => ({ value: world.gone ? null : new Uint8Array() }));
  t.mock.method(globalThis, "fetch", async () => Response.json(world.says ?? {}));
  t.mock.method(bank, "view", async () => ({ value: banked }));
  t.mock.method(ball, "view", async ({ args }: { args: { round: bigint } }) => {
    const stage = balls[Number(args.round)];
    return { value: stage === undefined ? null : { stage, number: 0 } };
  });
  t.mock.method(betsOf, "view", async ({ args }: { args: { round: bigint; player: ContractAddress } }) => ({
    value: bets.get(`${args.round}/${args.player[0]}`) ?? Array(SPOTS).fill(0n),
  }));
  type Call = (who: number) => void;
  const invoke = (method: object, does: (of: number, args: never) => Call) =>
    t.mock.method(method as { invocation: () => unknown }, "invocation", ((to: ContractAddress, _gas: unknown, args: never) => does(to[0]!, args)) as never);
  invoke(fund, (_of, { amount }: { amount: bigint }) => (who) => {
    calls.push(`fund ${amount / DOLLAR}`);
    held[who]! -= amount;
    banked += amount;
  });
  invoke(bet, (_of, { round, bets: chips }: { round: bigint; bets: { spot: bigint; amount: bigint }[] }) => (who) => {
    if (refuse-- > 0) throw new NotTaken("Closed");
    calls.push(`bet ${round} by ${who}`);
    const mine = bets.get(`${round}/${who}`) ?? Array<bigint>(SPOTS).fill(0n);
    for (const { spot, amount } of chips) mine[Number(spot)]! += amount;
    bets.set(`${round}/${who}`, mine);
    balls[Number(round)] ??= WAITING;
  });
  invoke(spin, (_of, { round }: { round: bigint }) => () => {
    if (world.breaks === "spin") throw new Error("broken");
    calls.push(`spin ${round}`);
    balls[Number(round)] = ROLLING;
  });
  invoke(giveBack, (of, { round }: { round: bigint }) => () => {
    calls.push(`void ${round} of ${of}`);
    balls[Number(round)] = VOID;
  });
  invoke(collect, (of, { round, spots }: { round: bigint; spots: bigint[] }) => (who) => {
    calls.push(`collect ${round} of ${of} by ${who}: ${spots}`);
    bets.delete(`${round}/${who}`);
  });
  invoke(clear, (_of, { round, left }: { round: bigint; left: { player: ContractAddress; spots: bigint[] }[] }) => (who) => {
    if (world.breaks === "clear") throw new Error("broken");
    calls.push(`clear ${round} by ${who}: ${left.map(({ player, spots }) => `${player[0]} on ${spots.length > 5 ? spots.length : spots}`).join(", ")}`);
    if (world.isCleared?.(Number(round))) throw new NotTaken("NothingToCollect");
  });
  t.mock.method(roulette.v0_1.BetEvent, "filter", ((about: object) => about) as never);
  t.mock.method(roulette.v0_1.BetEvent, "decode", ((e: object) => e) as never);
  /** Who bet on which spot of a round, the newest first. */
  const placed: Record<number, [who: number, spot: number][]> = {};
  const answered: Record<number, number> = {};
  t.mock.method(FlybyRandom.v0_1.sealed, "view", async ({ args }: { args: { tag: bigint } }) => ({ value: { answer: Number(args.tag) in answered ? { at: BigInt(answered[Number(args.tag)]!) } : null } }));
  const flyby = {
    url: "http://session",
    client: { getEvents: async ({ filters }: { filters: { topics: { round: bigint } }[] }) => ({
      events: (placed[Number(filters[0]!.topics.round)] ?? []).map(([who, spot]) => ({ event: { fields: { player: address(who), spot: BigInt(spot) } }, blockHeight: 1n })), nextCursor: null,
    }), getChainTip: async () => ({ blockHeight: ++tip }), getBalance: async () => ({ rawBalance: 10n ** 12n }) },
    status: { account: toBase58(address(9)), random: toBase58(address(5)), tokens: [{ symbol: "XLM", engine: toBase58(address(6)) }, { symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: (seed: Uint8Array) => {
      const who = seed[0]! & 15;
      return {
        account: { address: address(who) },
        executeAndWait: async ({ invocation }: { invocation: Call }) => {
          invocation(who);
          return { receipt: { blockHeight: ++tip } };
        },
      };
    },
    // The faucet is the one that is no wallet of the house.
    balance: async (_coin: unknown, who: ContractAddress) => (who.every((byte) => byte === who[0]) ? held[who[0]!]! : world.faucet ?? 10n ** 13n),
    approve: async (wallet: { account: { address: ContractAddress } }) => calls.push(`approve by ${wallet.account.address[0]}`),
    faucet: async (who: ContractAddress) => {
      if (++gifts === world.stop) throw new Error("the gateway stopped");
      held[who[0]!]! += 1000n * DOLLAR;
      world.onGift?.();
    },
  } as unknown as Flyby;
  /** Its jobs that go wrong. */
  const wrong = new Set<string>();
  let looks = 0;
  const signs = { went: (job: string, well: boolean) => void (well ? wrong.delete(job) : wrong.add(job)), over: (job: string) => void wrong.delete(job), alive: () => void looks++ };
  const stop = await startHouse(flyby, APP, file, (event) => said.push(event as (typeof said)[0]), world.isAlone, signs);
  t.after(stop);
  if (!world.isPoor) await stop.opened;
  return {
    calls, said, wrong, balls, bets, answered, placed, held, house: stop, to: (time: number) => void (now = time),
    looks: () => looks, banked: () => banked, gifts: () => gifts, saved: () => JSON.parse(readFileSync(file, "utf8")),
  };
}

/** Waits, by the machine's own clock, and not for ever. */
async function until(met: () => boolean) {
  for (const end = performance.now() + 15_000; !met(); await new Promise((done) => setTimeout(done, 10))) assert.ok(performance.now() < end);
}

/** When a ball of a round should long have been thrown. */
const late = closes(ROUND) + 1600;

test("a new table gets its bank once, with what an earlier start already drew", async (t) => {
  const { calls, gifts, banked, house: its } = await house(t, ROUND * ROUND_MS + BETS_MS, { app: undefined }, { banked: 0n });
  assert.deepEqual(calls, ["approve by 1", "approve by 2", "approve by 3", "approve by 4", "fund 5000"], "it opens with the first part");
  await until(() => banked() === POOL);
  assert.equal(gifts(), 120);
  await its.stock();
  assert.equal(gifts(), 120, "a bank that is there is not filled twice");
});

test("a start that is cut short is made up for, and asks only for the rest", { timeout: 20_000 }, async (t) => {
  const { gifts, said, banked } = await house(t, ROUND * ROUND_MS + BETS_MS, {}, { banked: 0n, stop: 3 });
  assert.match(said[0]!.why!, /gateway stopped/);
  await until(() => banked() === POOL);
  assert.equal(gifts(), 121);
});

test("the table opens with what the faucet gave until it stopped, and gets the rest later", async (t) => {
  const it = await house(t, late, {}, { banked: 0n, stop: 7 });
  await until(() => it.said.some(({ kind }) => kind === "retrying"));
  assert.equal(it.banked(), 5000n * DOLLAR);
  it.to(late + ROUND_MS * 5);
  await it.house.act();
  await until(() => it.banked() === POOL);
  assert.equal(it.gifts(), 121);
});

test("a faucet that cannot fill a new bank holds up nobody else, and no bets are made meanwhile", async (t) => {
  const it = await house(t, ROUND * ROUND_MS + 1000, {}, { banked: 0n, faucet: 99_000n * DOLLAR, isPoor: true });
  assert.equal(it.house.bots.length, 3);
  await new Promise((done) => setTimeout(done, 700));
  assert.deepEqual(it.calls.filter((call) => !call.startsWith("approve")), []);
});

test("it tops the bank up when it is low, but only when no bet has part of it set aside", async (t) => {
  const it = await house(t, ROUND * ROUND_MS + 7000, {}, { banked: 99_000n * DOLLAR, balls: { [ROUND]: WAITING } });
  await it.house.act();
  await it.house.stock();
  assert.deepEqual(it.calls, []);
  it.balls[ROUND] = LANDED;
  it.to(late + 120_000 - (120_000 % ROUND_MS));
  await it.house.act();
  await until(() => it.banked() === POOL);
  assert.equal(it.calls.at(-1), "fund 1000");
});

test("it leaves a faucet alone that has little for others", async (t) => {
  const it = await house(t, late, {}, { banked: 9000n * DOLLAR, faucet: 99_000n * DOLLAR });
  it.to(late + ROUND_MS * 5);
  await it.house.act();
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(it.gifts(), 0);
  assert.match(it.said[0]!.why!, /few TESTUSD/);
});

test("a round that can't be ended or cleared goes wrong until it can, and nothing else does", async (t) => {
  const world: Parameters<typeof house>[3] = { balls: { [ROUND]: WAITING } };
  const its = await house(t, late, { clear: ROUND }, world);
  world.breaks = "spin";
  its.balls[ROUND] = WAITING;
  its.to(late + 3000);
  await its.house.act();
  assert.deepEqual([...its.wrong], ["watch"]);
  world.breaks = undefined;
  await its.house.act();
  assert.deepEqual([...its.wrong], []);
  its.balls[ROUND] = LANDED;
  its.placed[ROUND] = [[5, 1]];
  world.breaks = "clear";
  its.to(late + CLEAR_MS + 3000);
  await its.house.act();
  assert.deepEqual([...its.wrong], ["tidy"]);
  world.breaks = undefined;
  await its.house.act();
  assert.deepEqual([...its.wrong], ["tidy"], "it isn't tried again yet");
  its.to(late + CLEAR_MS + 3000 + AGAIN_MS);
  await its.house.act();
  assert.deepEqual([...its.wrong], []);
});

test("a table that went home gets nothing for its bank, as nobody could take it out again", async (t) => {
  const it = await house(t, late, {}, { banked: 50_000n * DOLLAR, gone: true });
  it.to(late + 120_000 - (120_000 % ROUND_MS));
  await it.house.act();
  await it.house.stock();
  await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual([it.calls, [...it.wrong]], [[], []]);
});

test("a new house at a closed table does its other jobs, and gets its bank once the table is there", async (t) => {
  const world: Parameters<typeof house>[3] = { banked: 0n, gone: true, isPoor: true, balls: { [ROUND]: WAITING } };
  const it = await house(t, late, { app: undefined }, world);
  await until(() => it.looks() > 1 && it.calls.includes(`spin ${ROUND}`));
  assert.deepEqual([[...it.wrong], it.banked()], [[], 0n]);
  world.gone = false;
  await until(() => it.banked() > 0n);
  await it.house.opened;
});

test("no bank is filled in a session that is about to end, nor once the table went home meanwhile", async (t) => {
  const it = await house(t, late, {}, { banked: 0n, isPoor: true, says: { closing: true } });
  await until(() => it.looks() > 1);
  assert.equal(it.gifts(), 0);
  const world: Parameters<typeof house>[3] = { banked: 0n, isPoor: true };
  world.onGift = () => { world.gone = true; };
  const its = await house(t, late, {}, world);
  await until(() => its.gifts() > 0 && its.looks() > 1);
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(its.banked(), 0n);
});

test("a refill that fails goes wrong until one goes well, also while the rest does", async (t) => {
  const its = await house(t, ROUND * ROUND_MS + BETS_MS, {}, { banked: 50_000n * DOLLAR, faucet: 100n });
  its.to((ROUND + 1) * ROUND_MS - 100);
  await its.house.act();
  await until(() => its.wrong.has("stock"));
  // It isn't tried again yet.
  its.to((ROUND + 1) * ROUND_MS - 50);
  await its.house.act();
  assert.deepEqual([...its.wrong], ["stock"]);
});

test("one computer opens a round by itself, again if it came too early, and the bets are kept", async (t) => {
  const it = await house(t, ROUND * ROUND_MS + 7000, {}, { refuse: 1 });
  it.to((ROUND + 1) * ROUND_MS + 100);
  await new Promise((done) => setTimeout(done, 900));
  assert.deepEqual(it.calls, [`bet ${ROUND + 1} by 2`]);
  assert.deepEqual(it.saved().bets, [{ app: APP, round: ROUND + 1, player: 0 }]);
  assert.equal(it.said[0]!.why, "Closed");
});

test("it does not bet when bets are nearly closed", async (t) => {
  const it = await house(t, closes(ROUND) - 400);
  await it.house.play(ROUND);
  assert.deepEqual([it.calls, it.saved().bets], [[], []]);
});

test("it does not bet at a table that went home", async (t) => {
  const it = await house(t, ROUND * ROUND_MS + 7000, {}, { gone: true });
  await it.house.play(ROUND);
  assert.deepEqual(it.calls, []);
});

test("it collects all its bets, also at a table that was replaced", async (t) => {
  const old = toBase58(address(5));
  const it = await house(t, closes(ROUND) + 100, { bets: [{ app: APP, round: ROUND, player: 1 }, { app: old, round: ROUND - 9, player: 2 }, { app: APP, round: ROUND - 3, player: 0 }] }, { balls: { [ROUND]: LANDED, [ROUND - 9]: LANDED } });
  const on = (...spots: number[]) => Array.from({ length: SPOTS }, (_, spot) => (spots.includes(spot) ? DOLLAR : 0n));
  it.bets.set(`${ROUND}/3`, on(0, 37));
  it.bets.set(`${ROUND - 9}/4`, on(4));
  await it.house.act();
  assert.deepEqual(it.calls, [`collect ${ROUND - 9} of 5 by 4: 4`]);
  const collected = () => it.calls.filter((call) => call.startsWith(`collect ${ROUND} `));
  it.to((ROUND + 1) * ROUND_MS - 1);
  await it.house.act();
  assert.deepEqual(collected(), [], "the page still has to tell whose chips these are");
  it.to((ROUND + 1) * ROUND_MS + 1600);
  await it.house.act();
  assert.deepEqual(collected(), [`collect ${ROUND} of 7 by 3: 0,37`]);
  assert.deepEqual(it.saved().bets.filter(({ round }: { round: number }) => round <= ROUND), []);
});

test("what players left on a round is cleared a minute later, once, and a ball in the air holds up no other round", async (t) => {
  const it = await house(t, closes(ROUND) + 100, { clear: ROUND - 2 }, { balls: { [ROUND - 2]: ROLLING, [ROUND - 1]: LANDED, [ROUND]: LANDED }, isCleared: (round) => round === ROUND });
  it.answered[ROUND - 2] = closes(ROUND - 2);
  // A spot can be named by several bets. The house's own computers, 2 to 4, look after theirs.
  it.placed[ROUND - 1] = [[20, 17], [21, 3], [20, 17], [20, 5], [2, 8]];
  it.placed[ROUND] = Array.from({ length: 60 }, (_, i) => [30 + Math.floor(i / 49), i % 49]);
  const cleared = () => it.calls.filter((call) => call.startsWith("clear"));
  it.to(closes(ROUND - 1) + CLEAR_MS);
  await it.house.act();
  assert.deepEqual(cleared(), []);
  it.to(closes(ROUND - 1) + CLEAR_MS + 1600);
  await it.house.act();
  await it.house.act();
  assert.deepEqual(cleared(), [`clear ${ROUND - 1} by 1: 20 on 17,5, 21 on 3`]);
  assert.deepEqual([it.saved().clear, it.saved().aside], [ROUND, [ROUND - 2]]);
  // Its players' own pages were first.
  it.to(closes(ROUND) + CLEAR_MS + 1600);
  it.balls[ROUND - 2] = LANDED;
  it.placed[ROUND - 2] = [[22, 1]];
  await it.house.act();
  assert.deepEqual(cleared().slice(1), [`clear ${ROUND} by 1: 30 on 49, 31 on 0`, `clear ${ROUND} by 1: 31 on 10`]);
  assert.equal(it.saved().clear, ROUND + 1);
  it.to(closes(ROUND) + 2 * CLEAR_MS + 1600);
  await it.house.act();
  await it.house.act();
  assert.deepEqual(cleared().slice(3), [`clear ${ROUND - 2} by 1: 22 on 1`]);
  assert.deepEqual(it.saved().aside, []);
  assert.deepEqual(it.said.filter(({ kind }) => kind === "retrying"), []);
});

test("after a week's stop it first clears the last hour, a few rounds at a time, and one that always fails holds up no other", async (t) => {
  const WEEK = 33_600, first = ROUND - WEEK;
  const balls = { [first]: LANDED, [first + 1]: LANDED, [ROUND - 20]: LANDED, [ROUND - 3]: WAITING };
  let isBroken = true;
  const it = await house(t, late + CLEAR_MS, { clear: first, next: first }, { balls, isCleared: (round) => {
    if (round === first && isBroken) throw new Error("no such page");
    return false;
  } });
  for (const [round, who] of [[first, 20], [first + 1, 21], [ROUND - 20, 22]] as const) it.placed[round] = [[who, 17]];
  const cleared = (round: number) => it.calls.filter((call) => call.startsWith(`clear ${round} `)).length;
  await it.house.act();
  // A ball that is stuck comes before all of that.
  assert.equal(it.calls[0], `spin ${ROUND - 3}`);
  assert.deepEqual([cleared(first), cleared(first + 1)], [1, 1]);
  assert.deepEqual(it.saved().aside, [first]);
  assert.ok(it.saved().old[0] - first <= 10, "a few at a time");
  for (let i = 0; i < 50; i++) await it.house.act();
  assert.equal(cleared(ROUND - 20), 1);
  assert.ok(it.saved().clear > ROUND - 3 && it.saved().old[0] < ROUND - WEEK / 2, "the last hour is done long before the week");
  assert.equal(cleared(first), 1, "it isn't tried at every turn");
  it.to(late + 3 * CLEAR_MS);
  await it.house.act();
  assert.equal(cleared(first), 2);
  isBroken = false;
  it.to(late + 5 * CLEAR_MS);
  await it.house.act();
  assert.ok(!it.saved().aside.includes(first));
});

test("it gets to the end of a long stop, also if it is started again or stops once more on the way", async (t) => {
  const it = await house(t, late, { clear: ROUND - 1000, old: [ROUND - 1200, ROUND - 1150], aside: [ROUND - 1300] }, { balls: { [ROUND - 1300]: LANDED, [ROUND - 1200]: LANDED, [ROUND - 999]: LANDED, [ROUND - 230]: LANDED } });
  for (const round of [1300, 1200, 999, 230]) it.placed[ROUND - round] = [[20, 17]];
  for (let i = 0; i < 250 && (i < 2 || it.saved().old); i++) await it.house.act();
  assert.deepEqual(it.calls.filter((call) => call.startsWith("clear")), [1300, 1200, 999, 230].map((round) => `clear ${ROUND - round} by 1: 20 on 17`));
  assert.deepEqual([it.saved().old, it.saved().aside], [undefined, []]);
});

test("while nothing can be cleared it goes back only so far, and it makes up for that later", async (t) => {
  const old = [ROUND - 2000, ROUND - 1000], aside = Array.from({ length: 98 }, (_, i) => ROUND - 3000 + i);
  const it = await house(t, late, { clear: ROUND, old, aside });
  const view = Roulette.v0_1.ball.view;
  let isDown = true;
  t.mock.method(Roulette.v0_1.ball, "view", async (call: Parameters<typeof view>[0]) => {
    if (isDown) throw new Error("no connection");
    return view(call);
  });
  for (let i = 0; i < 2; i++) await it.house.act();
  assert.deepEqual([it.saved().old[0], it.saved().aside.length], [old[0]! + 2, 100]);
  isDown = false;
  it.to(late + 2 * AGAIN_MS);
  for (let i = 0; i < 25; i++) await it.house.act();
  assert.deepEqual(it.saved().aside, []);
  assert.ok(it.saved().old[0] > old[0]! + 50);
});

test("it reads its bets again when blocks land while it reads them, and says nothing of it", async (t) => {
  const it = await house(t, late, { bets: [{ app: APP, round: ROUND - 2, player: 0 }], next: ROUND + 1 }, { balls: { [ROUND - 2]: LANDED } });
  it.bets.set(`${ROUND - 2}/2`, Array.from({ length: SPOTS }, (_, spot) => (spot === 5 ? DOLLAR : 0n)));
  const read = Roulette.v0_1.betsOf.view;
  let torn = 0;
  t.mock.method(Roulette.v0_1.betsOf, "view", async (call: Parameters<typeof read>[0]) => {
    if (torn++ < 12) throw new Error("simulation refused: SyscallErrorCode::kSyscallErrorCodeInvalidSyscallInput");
    return read(call);
  });
  await it.house.act();
  assert.deepEqual(it.calls, [`collect ${ROUND - 2} of 7 by 2: 5`]);
  assert.deepEqual(it.saved().bets, []);
  assert.deepEqual(it.said.filter(({ kind }) => kind === "retrying"), []);
});

test("it throws a ball that nobody threw, and gives a round back whose ball never lands", async (t) => {
  const it = await house(t, closes(ROUND) + 1000, {}, { balls: { [ROUND]: WAITING } });
  await it.house.act();
  assert.deepEqual(it.calls, []);
  it.to(late);
  await it.house.act();
  assert.deepEqual(it.calls, [`spin ${ROUND}`]);
  it.to(closes(ROUND) + LOST_MS - 100);
  await it.house.act();
  assert.equal(it.calls.length, 1);
  it.to(closes(ROUND) + LOST_MS + 100);
  await it.house.act();
  await it.house.act();
  assert.deepEqual(it.calls, [`spin ${ROUND}`, `void ${ROUND} of 7`]);
});

test("a ball that only waits for Stellar's ledger is given an hour, and no call is spent on it before", async (t) => {
  const it = await house(t, closes(ROUND) + LOST_MS + 100, {}, { balls: { [ROUND]: ROLLING } });
  it.answered[ROUND] = closes(ROUND) + 50;
  await it.house.act();
  it.to(closes(ROUND) + LAND_MS);
  await it.house.act();
  assert.deepEqual(it.calls, []);
  it.to(closes(ROUND) + LAND_MS + 100);
  await it.house.act();
  assert.deepEqual(it.calls, [`void ${ROUND} of 7`]);
});

test("after a stop it still finds a ball that is stuck, whoever bet on it", async (t) => {
  const it = await house(t, late + 50 * ROUND_MS, { next: ROUND - 5 }, { balls: { [ROUND - 2]: ROLLING, [ROUND]: WAITING } });
  await it.house.act();
  assert.deepEqual(it.calls, [`void ${ROUND - 2} of 7`, `void ${ROUND} of 7`]);
});

test("with nobody there it bets on nothing, but still ends every round, and it is back at the table with the first who comes", async (t) => {
  let alone = true;
  const left = { bets: [{ app: APP, round: ROUND, player: 0 }] };
  const it = await house(t, late, left, { balls: { [ROUND]: WAITING }, isAlone: () => alone });
  await until(() => it.calls.includes(`spin ${ROUND}`));
  it.balls[ROUND] = LANDED;
  it.to((ROUND + 1) * ROUND_MS + 5000);
  await until(() => !it.saved().bets.length);
  for (let round = ROUND + 1; round < ROUND + 4; round++) {
    it.to(round * ROUND_MS + 100);
    await new Promise((done) => setTimeout(done, 300));
  }
  assert.ok(!it.calls.some((call) => call.startsWith("bet")), it.calls.join());
  alone = false;
  const from = performance.now();
  await until(() => it.calls.includes(`bet ${ROUND + 3} by 2`));
  assert.ok(performance.now() - from < 1000);
});
