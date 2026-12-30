import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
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
const ROUND = 100_000;
interface World {
  banked?: bigint;
  faucet?: bigint;
  gone?: boolean;
  /** What its gateway says of the session. */
  says?: object;
  onGift?: () => void;
  balls?: Record<number, bigint>;
  /** Those of another table. */
  others?: Record<number, bigint>;
  /** When the session's oldest block began, if it let older ones go. */
  oldest?: number;
  /** Pages of other events that came after the rounds. */
  pages?: number;
  /** No ball ever ends, and there is always one more page. */
  isEndless?: boolean;
  /** By how much the clock of the house's computer is ahead of the session's, in milliseconds. */
  ahead?: number;
  /** By how much the session's list of events is behind, in milliseconds. */
  behind?: number;
  isPoor?: boolean;
  refuse?: number;
  stop?: number;
  /** The call that fails. */
  breaks?: string;
  isAlone?: () => boolean;
  isCleared?: (round: number) => boolean;
  /** Whether the table lets nobody clear a round for others. */
  isOlder?: boolean;
  /** Whose bets it doesn't clear. */
  stuck?: number;
  /** For whose bets no call gets an answer. */
  mute?: number;
}
interface Asked {
  filters: [{ addresses: [ContractAddress] }];
  cursor?: string;
  limit: number;
  start?: { order: string; anchor: { blockHeight?: bigint } };
}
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

/** A house on a pretended session at a time of ours, with what an earlier run left in its file. The clock of its computer is `ahead`. */
async function house(t: TestContext, at: number, left: object = {}, world: World = {}) {
  let now = at, ahead = world.ahead ?? 0;
  t.mock.method(Date, "now", () => now + ahead);
  t.mock.method(performance, "now", () => now);
  // What it waits for comes as `until` goes on, however busy the machine is, and its own turns only when a test says so, or one of them could
  // be under way when the test asks for one.
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Else the house keeps the `setTimeout` that it imported.
  syncBuiltinESMExports();
  clock = t.mock.timers;
  let turn = () => {};
  t.mock.method(globalThis, "setInterval", (does: () => void) => { turn = does; });
  t.mock.method(globalThis, "clearInterval", () => { turn = () => {}; });
  const dir = mkdtempSync(join(tmpdir(), "house-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "house.json");
  const key = (n: number) => String(n).repeat(64);
  writeFileSync(file, JSON.stringify({ bank: key(1), players: [2, 3, 4].map(key), app: APP, next: ROUND, bets: [], ...left }));
  const held: Record<number, bigint> = { 1: 0n, 2: 500n * DOLLAR, 3: 500n * DOLLAR, 4: 500n * DOLLAR };
  const balls: Record<number, bigint> = { ...world.balls };
  const ballsOf = (of: number) => (of === 5 ? world.others ?? balls : balls);
  const calls: string[] = [];
  const said: { kind: string; job?: string; why?: string }[] = [];
  let [banked, tip, gifts, refuse] = [world.banked ?? POOL, 0n, 0, world.refuse ?? 0];
  const bets = new Map<string, bigint[]>();
  const { table, ball, bank, betsOf, fund, bet, spin, collect, clear, void: giveBack } = Roulette.v0_1;
  t.mock.method(table, "view", async () => ({ value: world.gone ? null : new Uint8Array() }));
  t.mock.method(globalThis, "fetch", async () => Response.json(world.says ?? {}));
  t.mock.method(bank, "view", async () => ({ value: banked }));
  t.mock.method(ball, "view", async ({ address: [of], args }: { address: ContractAddress; args: { round: bigint } }) => {
    const stage = ballsOf(of!)[Number(args.round)];
    return { value: stage === undefined ? null : { stage, number: 0 } };
  });
  t.mock.method(betsOf, "view", async ({ args }: { args: { round: bigint; player: ContractAddress } }) => ({
    value: bets.get(`${args.round}/${args.player[0]}`) ?? Array(SPOTS).fill(0n),
  }));
  type Call = (who: number, its: string[]) => void;
  /** The house of a test before this one may still be filling its bank. */
  const invoke = (method: object, does: (of: number, args: never) => (who: number) => void) =>
    t.mock.method(method as { invocation: () => unknown }, "invocation", ((to: ContractAddress, _gas: unknown, args: never): Call => (who, its) => {
      if (its === calls) does(to[0]!, args)(who);
    }) as never);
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
  invoke(spin, (of, { round }: { round: bigint }) => () => {
    if (world.breaks === "spin") throw new Error("broken");
    calls.push(`spin ${round}`);
    ballsOf(of)[Number(round)] = ROLLING;
  });
  invoke(giveBack, (of, { round }: { round: bigint }) => () => {
    calls.push(`void ${round} of ${of}`);
    ballsOf(of)[Number(round)] = VOID;
  });
  invoke(collect, (of, { round, spots }: { round: bigint; spots: bigint[] }) => (who) => {
    calls.push(`collect ${round} of ${of} by ${who}: ${spots}`);
    bets.delete(`${round}/${who}`);
  });
  invoke(clear, (of, { round, left }: { round: bigint; left: { player: ContractAddress; spots: bigint[] }[] }) => (who) => {
    if (world.breaks === "clear") throw new Error("broken");
    calls.push(`clear ${round}${of === 7 ? "" : ` of ${of}`} by ${who}: ${left.map(({ player, spots }) => `${player[0]} on ${spots.length > 5 ? spots.length : spots}`).join(", ")}`);
    if (world.isCleared?.(Number(round))) throw new NotTaken("NothingToCollect");
    if (left.some(({ player }) => player[0] === world.mute)) throw new Error("no answer");
    if (world.isOlder || left.some(({ player }) => player[0] === world.stuck)) throw Object.assign(new Error("no"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } });
  });
  t.mock.method(roulette.v0_1.BetEvent, "filter", ((about: object) => about) as never);
  t.mock.method(roulette.v0_1.BetEvent, "decode", ((e: { fields?: object }) => (e.fields ? e : undefined)) as never);
  t.mock.method(roulette.v0_1.BallEvent, "filter", ((about: object) => about) as never);
  t.mock.method(roulette.v0_1.BallEvent, "decode", ((e: { fields?: object }) => (e.fields ? undefined : e)) as never);
  /** Who bet on which spot of a round. */
  const placed: Record<number, [who: number, spot: number][]> = {};
  const answered: Record<number, number> = {};
  t.mock.method(FlybyRandom.v0_1.sealed, "view", async ({ args }: { args: { tag: bigint } }) => ({ value: { answer: Number(args.tag) in answered ? { at: BigInt(answered[Number(args.tag)]!) } : null } }));
  /** A block a second. The bets on a round come in its fourth, and its ball lands five after they closed. */
  function pageOf({ filters: [{ addresses: [table] }], cursor, limit, start }: Asked) {
    const first = BigInt(Math.ceil((world.oldest ?? 1000) / 1000)), from = start?.anchor.blockHeight ?? first;
    if (from < first) throw new Error("the session has let go of it");
    const own = ballsOf(table[0]!);
    const events = Object.keys(own).flatMap((name) => {
      const round = Number(name), topics = { round: BigInt(round) };
      const bets = (placed[round] ?? []).map(([who, spot]) => ({ event: { topics, fields: { player: address(who), spot: BigInt(spot) } }, blockHeight: BigInt(round * 18 + 3) }));
      return [...bets, ...(world.isEndless || own[round]! < LANDED ? [] : [{ event: { topics }, blockHeight: BigInt(round * 18 + 16) }])];
    }).filter(({ blockHeight }) => blockHeight >= from);
    const isUp = start?.order === "ascending";
    // Backwards from the end, what came since is in the way.
    const page = Number(cursor ?? (isUp ? world.pages ?? 0 : 0)), isThere = page >= (world.pages ?? 0);
    return {
      events: limit === 1 || !isThere ? [] : isUp ? events : events.reverse(), nextCursor: isThere && !world.isEndless ? null : String(page + 1),
      oldestIndexedBlockHeight: first, latestIndexedBlockHeight: BigInt(Math.floor((now - (world.behind ?? 0)) / 1000)),
    };
  }
  const flyby = {
    url: "http://session",
    client: { getEvents: async (asked: Asked) => pageOf(asked), getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => ({ blockTimepoint: blockHeight > NEWEST ? (blockHeight - NEWEST) / 1000n * 1_000_000n : blockHeight * 1_000_000_000n }), getChainTip: async () => ({ blockHeight: NEWEST + BigInt(now) * 1000n + ++tip }), getBalance: async () => ({ rawBalance: 10n ** 12n }) },
    status: { account: toBase58(address(9)), random: toBase58(address(5)), tokens: [{ symbol: "XLM", engine: toBase58(address(6)) }, { symbol: "TESTUSD", engine: toBase58(address(8)) }] },
    wallet: (seed: Uint8Array) => {
      const who = seed[0]! & 15;
      return {
        account: { address: address(who) },
        executeAndWait: async ({ invocation }: { invocation: Call }) => {
          invocation(who, calls);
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
  if (!world.isPoor) await during(stop.opened);
  const { act, stock, play, opened, bots } = stop;
  const its = { act: () => during(act()), stock: () => during(stock()), play: (round: number) => during(play(round)), opened, bots, stop };
  return {
    world, calls, said, wrong, balls, bets, answered, placed, held, house: its, to: (time: number) => void (now = time), set: (ms: number) => void (ahead = ms), tick: () => turn(),
    looks: () => looks, banked: () => banked, gifts: () => gifts, saved: () => JSON.parse(readFileSync(file, "utf8")),
  };
}

/** The newest block is of this moment, and is told from the others by its height: a thousand can come in a millisecond. */
const NEWEST = 10n ** 18n;
let clock: TestContext["mock"]["timers"];
/** Lets this much time go by for all that waits. `Date` has its own. */
async function pass(ms: number) {
  for (let i = 0; i < ms; i += 10) {
    clock.tick(10);
    await new Promise(setImmediate);
  }
}

/** Waits, and not for ever. */
async function until(met: () => boolean) {
  for (let i = 0; !met(); i++) {
    assert.ok(i < 6000);
    await pass(10);
  }
}

async function during<T>(work: Promise<T>) {
  let isDone = false;
  const done = () => void (isDone = true);
  work.then(done, done);
  await until(() => isDone);
  return work;
}

/** The same, with the house's own timer going on. */
const turns = (it: { tick: () => void }, met: () => boolean) => until(() => (it.tick(), met()));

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

test("a house that was stopped puts nothing more into the bank", async (t) => {
  const it = await house(t, ROUND * ROUND_MS + BETS_MS, {}, { banked: 0n });
  const first = it.banked();
  it.house.stop();
  await pass(5000);
  assert.deepEqual([first > 0n && first < POOL, it.banked()], [true, first]);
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
  await pass(700);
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
  await pass(50);
  assert.equal(it.gifts(), 0);
  assert.match(it.said[0]!.why!, /few TESTUSD/);
});

test("a round that can't be ended or cleared goes wrong until it can, and nothing else does", async (t) => {
  const world: World = { balls: { [ROUND]: WAITING } };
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
  its.to(late + CLEAR_MS + 3000 + 2 * AGAIN_MS);
  await its.house.act();
  assert.deepEqual([...its.wrong], []);
});

test("a table that went home gets nothing for its bank, as nobody could take it out again", async (t) => {
  const it = await house(t, late, {}, { banked: 50_000n * DOLLAR, gone: true });
  it.to(late + 120_000 - (120_000 % ROUND_MS));
  await it.house.act();
  await it.house.stock();
  await pass(50);
  assert.deepEqual([it.calls, [...it.wrong]], [[], []]);
});

test("a new house at a closed table does its other jobs, and gets its bank once the table is there", async (t) => {
  const world: World = { banked: 0n, gone: true, isPoor: true, balls: { [ROUND]: WAITING } };
  const it = await house(t, late, { app: undefined }, world);
  await turns(it, () => it.looks() > 1 && it.calls.includes(`spin ${ROUND}`));
  assert.deepEqual([[...it.wrong], it.banked()], [[], 0n]);
  world.gone = false;
  await until(() => it.banked() > 0n);
  await during(it.house.opened);
});

test("no bank is filled in a session that is about to end, nor once the table went home meanwhile", async (t) => {
  const it = await house(t, late, {}, { banked: 0n, isPoor: true, says: { closing: true } });
  await turns(it, () => it.looks() > 1);
  assert.equal(it.gifts(), 0);
  const world: World = { banked: 0n, isPoor: true };
  world.onGift = () => { world.gone = true; };
  const its = await house(t, late, {}, world);
  await turns(its, () => its.gifts() > 0 && its.looks() > 1);
  await pass(50);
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
  it.tick();
  it.tick();
  await pass(900);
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
  assert.deepEqual([it.saved().clear, it.saved().aside], [ROUND, [{ app: APP, round: ROUND - 2 }]]);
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
  assert.deepEqual(it.saved().aside, [{ app: APP, round: first }]);
  assert.ok(it.saved().old[0].from - first <= 10, "a few at a time");
  for (let i = 0; i < 50; i++) await it.house.act();
  assert.equal(cleared(ROUND - 20), 1);
  assert.ok(it.saved().clear > ROUND - 3 && it.saved().old[0].from < ROUND - WEEK / 2, "the last hour is done long before the week");
  assert.equal(cleared(first), 1, "it isn't tried at every turn");
  it.to(late + 3 * CLEAR_MS);
  await it.house.act();
  assert.equal(cleared(first), 2);
  isBroken = false;
  it.to(late + 8 * CLEAR_MS);
  await it.house.act();
  assert.deepEqual(it.saved().aside, []);
});

test("it gets to the end of a long stop, also if it is started again or stops once more on the way", async (t) => {
  const it = await house(t, late, { clear: ROUND - 1000, old: [{ app: APP, from: ROUND - 1200, to: ROUND - 1150 }], aside: [{ app: APP, round: ROUND - 1300 }] }, { balls: { [ROUND - 1300]: LANDED, [ROUND - 1200]: LANDED, [ROUND - 1100]: LANDED, [ROUND - 999]: LANDED, [ROUND - 230]: LANDED } });
  // What it had cleared between the two isn't looked at again.
  for (const round of [1300, 1200, 1100, 999, 230]) it.placed[ROUND - round] = [[20, 17]];
  for (let i = 0; i < 250 && (i < 2 || it.saved().old.length); i++) await it.house.act();
  assert.deepEqual(it.calls.filter((call) => call.startsWith("clear")), [1300, 1200, 999, 230].map((round) => `clear ${ROUND - round} by 1: 20 on 17`));
  assert.deepEqual([it.saved().old, it.saved().aside], [[], []]);
});

const clears = ({ calls }: { calls: string[] }) => calls.filter((call) => call.startsWith("clear"));

test("a bet is found however much came after its round", async (t) => {
  const it = await house(t, late + CLEAR_MS, { clear: ROUND }, { balls: { [ROUND]: LANDED }, pages: 2000 });
  it.placed[ROUND] = [[20, 17]];
  await it.house.act();
  assert.deepEqual(clears(it), [`clear ${ROUND} by 1: 20 on 17`]);
  assert.deepEqual([it.said, it.saved().aside], [[], []]);
});

test("a round whose bets the session let go of, or that has too many, stays set aside, is told once and holds up no other", async (t) => {
  const [first, half, whole] = [ROUND - 600, ROUND - 599, ROUND - 598];
  const unseen = (round: number) => ({ app: APP, round, isUnseen: true });
  const many = Array.from({ length: 100 }, (_, i) => unseen(i));
  const world: World = { balls: Object.fromEntries([first, half, whole].map((round) => [round, LANDED])), oldest: half * ROUND_MS + 2000 };
  const it = await house(t, late + CLEAR_MS, { clear: ROUND + 1, old: [{ app: APP, from: first, to: whole + 1 }], aside: many }, world);
  // Of the second round the session still has what was bet after its first seconds, and all of the third.
  for (const round of [first, half, whole]) it.placed[round] = [[20, 17]];
  await it.house.act();
  assert.deepEqual(clears(it), [half, whole].map((round) => `clear ${round} by 1: 20 on 17`));
  assert.deepEqual(it.said, [first, half].map((round) => ({ kind: "unseen", job: `clear ${round}` })));
  assert.deepEqual([it.saved().old, it.saved().aside, [...it.wrong]], [[], [...many, unseen(first), unseen(half)], []]);
  it.house.stop();
  const next = await house(t, late + 3 * CLEAR_MS, it.saved(), world);
  await next.house.act();
  assert.deepEqual([clears(next), next.said, next.saved().aside.length], [[], [], 102]);
  const endless = await house(t, late + CLEAR_MS, { clear: ROUND + 1, aside: [{ app: APP, round: first }] }, { balls: { [first]: LANDED }, isEndless: true });
  endless.placed[first] = [[20, 17]];
  await endless.house.act();
  assert.deepEqual([clears(endless).length, endless.said, endless.saved().aside], [1, [{ kind: "unseen", job: `clear ${first}` }], [unseen(first)]]);
});

test("what is left at a table that was replaced is cleared there", async (t) => {
  const old = toBase58(address(5));
  const world: World = { balls: { [ROUND + 3]: LANDED }, others: { [ROUND - 600]: LANDED, [ROUND - 2]: LANDED, [ROUND - 1]: WAITING, [ROUND]: LANDED } };
  const it = await house(t, late, { app: old, next: ROUND - 1, clear: ROUND - 3, aside: [{ app: old, round: ROUND - 600 }] }, world);
  for (const round of [600, 2, 1, 0]) it.placed[ROUND - round] = [[20, 17]];
  it.placed[ROUND + 3] = [[21, 5]];
  for (let i = 0; i < 2; i++) await it.house.act();
  // Of the others nothing can be cleared yet.
  assert.deepEqual(clears(it), [`clear ${ROUND - 600} of 5 by 1: 20 on 17`]);
  world.others![ROUND - 1] = LANDED;
  it.to(closes(ROUND + 3) + CLEAR_MS + 1600);
  // At the new one it looks through the last hour, a few rounds at a time.
  for (let i = 0; i < 60; i++) await it.house.act();
  assert.deepEqual(clears(it).slice(1).toSorted(), [`clear ${ROUND + 3} by 1: 21 on 5`, ...[0, 1, 2].map((round) => `clear ${ROUND - round} of 5 by 1: 20 on 17`)].toSorted());
  assert.deepEqual([it.said.filter(({ kind }) => kind !== "stocked"), it.saved().aside], [[], []]);
});

test("a round is cleared again when the session's list of events is behind", async (t) => {
  const world: World = { balls: { [ROUND]: LANDED }, behind: CLEAR_MS + 5000 };
  const it = await house(t, late + CLEAR_MS, { clear: ROUND }, world);
  it.placed[ROUND] = [[20, 17]];
  await it.house.act();
  assert.deepEqual([clears(it), it.said.map(({ kind, why }) => [kind, why]), it.saved().aside], [[], [["retrying", "The session's list of events is behind"]], [{ app: APP, round: ROUND }]]);
  world.behind = 0;
  it.to(late + 2 * CLEAR_MS);
  await it.house.act();
  assert.deepEqual([clears(it), it.saved().aside], [[`clear ${ROUND} by 1: 20 on 17`], []]);
});

test("a table that was replaced is looked after until it takes no more bets, also while the new one has no bank, and when it's back", async (t) => {
  const old = toBase58(address(5));
  const world: World = { others: { [ROUND]: LANDED }, banked: 0n, faucet: 0n, isPoor: true };
  const it = await house(t, late, { app: old, next: ROUND, clear: ROUND }, world);
  // By the house's own clock, as it isn't open.
  const at = async (round: number, from: number | undefined) => {
    it.to(closes(round) + CLEAR_MS + 1600);
    await until(() => (it.tick(), it.saved().old?.[0]?.from === from));
  };
  it.placed[ROUND] = it.placed[ROUND + 3] = it.placed[ROUND + 9] = [[20, 17]];
  await at(ROUND + 1, ROUND + 2);
  // Somebody still has the old page open.
  world.others![ROUND + 3] = LANDED;
  await at(ROUND + 5, ROUND + 6);
  assert.deepEqual(clears(it), [ROUND, ROUND + 3].map((round) => `clear ${round} of 5 by 1: 20 on 17`));
  assert.deepEqual(it.saved().old, [{ app: old, from: ROUND + 6, to: ROUND + 6, isOpen: true }]);
  // The last bet can come just before it goes home.
  world.gone = true;
  world.others![ROUND + 9] = LANDED;
  await at(ROUND + 6, undefined);
  let now = closes(ROUND + 12) + CLEAR_MS;
  await until(() => (it.to(now += 1000), it.tick(), !it.saved().aside.length));
  assert.deepEqual(clears(it).slice(2), [`clear ${ROUND + 9} of 5 by 1: 20 on 17`]);
  it.house.stop();
  const back = await house(t, late, { app: old, clear: ROUND, old: [{ app: APP, from: ROUND - 9, to: ROUND - 2, isOpen: true }] }, { ...world, gone: false });
  assert.deepEqual([back.saved().clear, back.saved().old], [ROUND - 9, [{ app: old, from: ROUND, to: ROUND, isOpen: true }]]);
  // A file from before the house kept count.
  const first = await house(t, late, { app: old }, { ...world, gone: false });
  assert.deepEqual(first.saved().old, [{ app: old, from: ROUND - 220, to: ROUND - 220, isOpen: true }]);
});

test("rounds in a file from an older version, which didn't note their table, are cleared at its own", async (t) => {
  const left = { clear: ROUND + 1, old: [[ROUND - 9, ROUND - 7]], aside: [ROUND - 20, ROUND - 30] };
  const rounds = [ROUND - 9, ROUND - 8, ROUND - 20, ROUND - 30], landed = Object.fromEntries(rounds.map((round) => [round, LANDED]));
  for (const [app, world, at] of [[APP, { balls: landed }, ""], [toBase58(address(5)), { others: landed }, " of 5"]] as const) {
    const it = await house(t, late, { ...left, app }, world);
    for (const round of rounds) it.placed[round] = [[20, 17]];
    await it.house.act();
    assert.deepEqual(clears(it).sort(), rounds.map((round) => `clear ${round}${at} by 1: 20 on 17`).sort());
    assert.deepEqual([it.saved().aside, it.saved().old.filter((one: { isOpen?: true }) => !one.isOpen), it.said.filter(({ kind }) => kind !== "stocked")], [[], [], []]);
  }
});

test("a table that clears no round is asked ever less often, and then left until the next start", async (t) => {
  const it = await house(t, late + CLEAR_MS, { clear: ROUND }, { balls: { [ROUND]: LANDED }, isOlder: true });
  it.placed[ROUND] = [[20, 17]];
  const asked = () => it.said.filter(({ kind, job }) => kind === "retrying" && job === `clear ${ROUND}`).length;
  let now = late + CLEAR_MS;
  const turns = async (many: number, ms: number) => {
    for (let i = 0; i < many; i++) {
      it.to(now += ms);
      await it.house.act();
    }
  };
  await it.house.act();
  await turns(3, 60_000);
  assert.equal(asked(), 2, "again after two minutes");
  await turns(24, 3_600_000);
  assert.deepEqual([asked(), it.said.filter(({ kind }) => kind === "left")], [8, [{ kind: "left", job: `clear ${ROUND}`, app: APP, players: [toBase58(address(20))] }]]);
  assert.deepEqual(it.saved().aside, [{ app: APP, round: ROUND }]);
});

test("a player that the table refuses holds up nobody in the same call", async (t) => {
  const it = await house(t, late + CLEAR_MS, { clear: ROUND }, { balls: { [ROUND]: LANDED }, stuck: 31 });
  it.placed[ROUND] = [[30, 1], [31, 17], [32, 5], [30, 2]];
  await it.house.act();
  assert.deepEqual(clears(it), ["30 on 1,2, 31 on 17, 32 on 5", "30 on 1,2", "31 on 17", "32 on 5"].map((left) => `clear ${ROUND} by 1: ${left}`));
  assert.deepEqual(it.saved().aside, [{ app: APP, round: ROUND }]);
  // Without a refusal one call is enough.
  const calm = await house(t, late + CLEAR_MS, { clear: ROUND }, { balls: { [ROUND]: LANDED } });
  calm.placed[ROUND] = [[30, 1], [31, 17], [32, 5]];
  await calm.house.act();
  assert.equal(clears(calm).length, 1);
});

test("a player whose calls get no answer holds up the others for one turn at most, and all who are left are named", async (t) => {
  const start = late + CLEAR_MS, spots = (who: number, many: number) => Array.from({ length: many }, (_, spot): [number, number] => [who, spot]);
  for (const [placed, stuck, unpaid] of [
    // Two calls, or all three in one.
    [[...spots(30, 49), [31, 0], ...spots(32, 3)], undefined, [30]],
    [[[30, 1], [31, 17], [32, 5]], 31, [30, 31]],
  ] as [[number, number][], number | undefined, number[]][]) {
    const it = await house(t, start, { clear: ROUND }, { balls: { [ROUND]: LANDED }, mute: 30, stuck });
    it.placed[ROUND] = placed;
    for (let i = 0; i < 40; i++) {
      it.to(start + i * 3_600_000);
      const before = clears(it).length;
      await it.house.act();
      const silent = clears(it).slice(before).filter((call) => call.includes("30 on")).length;
      assert.ok(silent <= 2, "no more than two wait for an answer");
      if (i === 1) for (const who of [31, 32].filter((who) => who !== stuck)) assert.ok(clears(it).some((call) => call.includes(`${who} on`) && !call.includes("30 on")), `${who} is paid`);
    }
    assert.deepEqual(it.said.filter(({ kind }) => kind === "left"), [{ kind: "left", job: `clear ${ROUND}`, app: APP, players: unpaid.map((who) => toBase58(address(who))) }]);
    assert.deepEqual(it.saved().aside, [{ app: APP, round: ROUND }]);
  }
});

test("while nobody gets an answer, a round's turn ends after two calls", async (t) => {
  const it = await house(t, late + CLEAR_MS, { clear: ROUND }, { balls: { [ROUND]: LANDED }, isCleared: () => { throw new Error("no answer"); } });
  it.placed[ROUND] = Array.from({ length: 60 }, (_, i): [number, number] => [20 + i, 17]);
  await it.house.act();
  assert.equal(clears(it).length, 2);
  it.to(late + CLEAR_MS + 2 * AGAIN_MS);
  await it.house.act();
  assert.equal(clears(it).length, 4);
});

test("a call that is refused holds up no other of its round, and all of them count as one try", async (t) => {
  const start = late + CLEAR_MS;
  // Two calls, and one for each player of a call that was refused.
  for (const [stuck, tries] of [[30, [4, 4, 8]], [31, [4, 4, 8]]] as const) {
    const it = await house(t, start, { clear: ROUND }, { balls: { [ROUND]: LANDED }, stuck });
    // Too many places for one call, and player 31 is in both.
    it.placed[ROUND] = [30, 31].flatMap((who) => Array.from({ length: 37 }, (_, spot): [number, number] => [who, spot]));
    for (const [i, calls] of tries.entries()) {
      it.to(start + i * AGAIN_MS);
      await it.house.act();
      assert.equal(clears(it).length, calls);
    }
  }
});

test("a table that clears no round hides no gap in what the session still has of it", async (t) => {
  const start = late + CLEAR_MS;
  const it = await house(t, start, { clear: ROUND }, { balls: { [ROUND]: LANDED }, isOlder: true, oldest: ROUND * ROUND_MS + 1000 });
  it.placed[ROUND] = [[20, 17]];
  for (let i = 0; i < 30; i++) {
    it.to(start + i * 3_600_000);
    await it.house.act();
  }
  assert.deepEqual(it.said.filter(({ kind, job }) => job === `clear ${ROUND}` && kind !== "retrying").map(({ kind }) => kind), ["unseen", "left"]);
});

test("a table that is back keeps its rounds if another one takes its place before it has a bank", async (t) => {
  const old = toBase58(address(5)), next = [{ app: old, from: ROUND - 9, to: ROUND - 2, isOpen: true }];
  const poor: World = { banked: 0n, faucet: 0n, isPoor: true };
  // It is back, but nobody approves anything yet. Then the file goes to a house at another table.
  const back = await house(t, late, { app: toBase58(address(6)), old: [{ ...next[0], app: APP }] }, poor);
  assert.equal(back.saved().clear, ROUND - 9);
  back.house.stop();
  const saved = JSON.parse(JSON.stringify(back.saved()).replaceAll(APP, old));
  const it = await house(t, late, saved, poor);
  assert.deepEqual(it.saved().old.find((one: { app: string }) => one.app === old), { app: old, from: ROUND - 9, to: ROUND - 9, isOpen: true });
});

test("while nothing can be cleared it goes back only so far, and it makes up for that later", async (t) => {
  const old = ROUND - 2000, aside = Array.from({ length: 98 }, (_, i) => ({ app: APP, round: ROUND - 3000 + i }));
  const it = await house(t, late, { clear: ROUND, old: [{ app: APP, from: old, to: ROUND - 1000 }], aside });
  const view = Roulette.v0_1.ball.view;
  let isDown = true;
  t.mock.method(Roulette.v0_1.ball, "view", async (call: Parameters<typeof view>[0]) => {
    if (isDown) throw new Error("no connection");
    return view(call);
  });
  for (let i = 0; i < 2; i++) await it.house.act();
  assert.deepEqual([it.saved().old[0].from, it.saved().aside.length], [old + 2, 100]);
  isDown = false;
  it.to(late + 2 * AGAIN_MS);
  for (let i = 0; i < 25; i++) await it.house.act();
  assert.deepEqual(it.saved().aside, []);
  assert.ok(it.saved().old[0].from > old + 50);
});

test("a round that couldn't be cleared is in the file as soon as the house is past it", async (t) => {
  const open = ROUND + 5, now = open * ROUND_MS + 100, done = ROUND + 1;
  for (const [first, left] of [[ROUND - 1, { clear: ROUND - 1 }], [ROUND - 600, { clear: done, old: [{ app: APP, from: ROUND - 600, to: ROUND - 590 }] }]] as const) {
    let isDown = true;
    const world = { balls: { [first]: LANDED, [first + 1]: LANDED }, isCleared: () => {
      if (isDown) throw new Error("no connection");
      return false;
    } };
    const it = await house(t, now, { next: open, ...left }, world);
    it.placed[first] = [[20, 17]];
    const view = Roulette.v0_1.ball.view;
    let killed: object | undefined;
    t.mock.method(Roulette.v0_1.ball, "view", async (call: Parameters<typeof view>[0]) => {
      // A computer sits down meanwhile, which writes the file, and then the house is killed.
      if (Number(call.args.round) === first + 1 && !killed) {
        await it.house.play(open);
        killed = it.saved();
      }
      return view(call);
    });
    await it.house.act();
    it.house.stop();
    isDown = false;
    const next = await house(t, now, killed, world);
    next.placed[first] = [[20, 17]];
    await next.house.act();
    assert.deepEqual(next.calls.filter((call) => call.startsWith("clear")), [`clear ${first} by 1: 20 on 17`]);
  }
});

test("rounds that keep failing, each for long, take turns", async (t) => {
  const rounds = Array.from({ length: 12 }, (_, i) => ROUND - 3000 + i), aside = rounds.map((round) => ({ app: APP, round }));
  const it = await house(t, late, { clear: ROUND, aside }, { balls: Object.fromEntries(rounds.map((round) => [round, LANDED])), isCleared: () => { throw new Error("no such page"); } });
  for (const round of rounds) it.placed[round] = [[20, 17]];
  for (let i = 1; i <= 3; i++) {
    await it.house.act();
    it.to(late + i * AGAIN_MS);
  }
  assert.equal(new Set(it.calls.filter((call) => call.startsWith("clear"))).size, 12);
  assert.deepEqual(it.saved().aside.toSorted((a: { round: number }, b: { round: number }) => a.round - b.round), aside);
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
  await turns(it, () => it.calls.includes(`spin ${ROUND}`));
  it.balls[ROUND] = LANDED;
  it.to((ROUND + 1) * ROUND_MS + 5000);
  await turns(it, () => !it.saved().bets.length);
  for (let round = ROUND + 1; round < ROUND + 4; round++) {
    it.to(round * ROUND_MS + 100);
    it.tick();
    await pass(100);
  }
  assert.ok(!it.calls.some((call) => call.startsWith("bet")), it.calls.join());
  alone = false;
  it.tick();
  await until(() => it.calls.includes(`bet ${ROUND + 3} by 2`));
});

const DAY = 86_400_000;
test("a round that is stuck gets its ball or is given back, whatever this computer's clock says and however often it is set", async (t) => {
  const it = await house(t, late, {}, { ahead: DAY, balls: { [ROUND]: WAITING, [ROUND + 1]: WAITING } });
  await it.house.act();
  assert.deepEqual(it.calls, [`spin ${ROUND}`]);
  it.set(0);
  it.to(late + ROUND_MS);
  await it.house.act();
  assert.deepEqual(it.calls.slice(1), [`spin ${ROUND + 1}`]);
  it.set(-DAY);
  it.to(closes(ROUND + 1) + LOST_MS + 100);
  await it.house.act();
  assert.deepEqual(it.calls.slice(2), [`void ${ROUND} of 7`, `void ${ROUND + 1} of 7`]);
  assert.ok(it.saved().next <= ROUND + 10);
});

test("rounds that a wrong clock noted in the file are not believed: those that are stuck are found, and what players left is cleared", async (t) => {
  const later = ROUND + DAY / ROUND_MS, balls = { [ROUND - 6]: LANDED, [ROUND - 2]: ROLLING, [ROUND]: WAITING };
  const it = await house(t, late + CLEAR_MS, { next: later, clear: later, old: [{ app: APP, from: later - 5, to: later }] }, { balls });
  it.placed[ROUND - 6] = [[20, 17]];
  await it.house.act();
  assert.deepEqual(it.calls.slice(0, 1), [`spin ${ROUND}`]);
  for (let i = 0; i < 100; i++) await it.house.act();
  assert.ok(it.calls.some((call) => call.startsWith(`clear ${ROUND - 6} `)), it.calls.join());
  assert.ok(it.saved().next <= ROUND + 10 && it.saved().clear <= ROUND + 10);
  assert.ok((it.saved().old as { to: number }[]).every(({ to }) => to <= ROUND + 10));
  it.to(closes(ROUND) + LOST_MS + 100);
  await it.house.act();
  assert.ok(it.calls.includes(`void ${ROUND - 2} of 7`) && it.calls.includes(`void ${ROUND} of 7`));
});

test("a bank that was filled, or a round that couldn't be cleared, by a clock a day ahead is seen to again a minute later", async (t) => {
  const it = await house(t, late, { clear: ROUND }, { ahead: DAY, balls: { [ROUND]: LANDED }, breaks: "clear" });
  it.placed[ROUND] = [[20, 17]];
  it.to(late + CLEAR_MS);
  await it.house.act();
  await it.house.stock();
  assert.ok(it.wrong.has("tidy"));
  it.set(0);
  it.held[2] = 0n;
  it.to(late + 4 * CLEAR_MS);
  const gifts = it.gifts();
  await it.house.stock();
  assert.ok(it.gifts() > gifts);
  it.world.breaks = undefined;
  await it.house.act();
  assert.ok(it.calls.some((call) => call.startsWith(`clear ${ROUND} `)));
});
