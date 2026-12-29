import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { NoAnswer, NoTokens, NotTaken, TooFewTokens } from "@flyby/sdk";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { sessionClock } from "../../clock.ts";
import { address, exiting, localStorage, session } from "../../pretend.ts";
import { Player } from "./player.ts";
import { Roulette, roulette } from "./roulette.ts";
import { broughtBy, closes, DOLLAR, roundAt, SPOTS } from "./table.ts";

const app = toBase58(address(1));
const place = (table: string) => `roulette-rounds-${table}-${toBase58(address(2))}`;
const kept = () => JSON.parse(localStorage.getItem(place(app)) ?? "[]");
const RED = 37;

/** A player with bets on `rounds`, each a dollar on 17 and two on red, and what was called for them. */
function playing(rounds: number[], balls: Record<number, { stage: 0n | 1n | 2n | 3n; number: bigint }>) {
  const { flyby, asked, balances } = session();
  const player = new Player(flyby, { app });
  localStorage.setItem(place(app), JSON.stringify(rounds));
  const called: string[] = [];
  const collected = new Set<bigint>();
  const { ball, betsOf, bet, takeBack, spin, collect } = Roulette.v0_1;
  mock.method(ball, "view", async ({ args }: { args: { round: bigint } }) => ({ value: balls[Number(args.round)] ?? null }));
  mock.method(betsOf, "view", async ({ args }: { args: { round: bigint } }) => ({
    value: Array.from({ length: SPOTS }, (_, spot) => (collected.has(args.round) || !balls[Number(args.round)] ? 0n : spot === 17 ? DOLLAR : spot === RED ? 2n * DOLLAR : 0n)),
  }));
  for (const [name, method] of Object.entries({ bet, takeBack, spin, collect, void: Roulette.v0_1.void })) {
    mock.method(method, "invocation", (_: ContractAddress, _gas: unknown, { round, spots, bets, spot, amount }: { round: bigint; spot?: bigint; amount?: bigint; spots?: bigint[]; bets?: { spot: bigint; amount: bigint }[] }) => {
      if (spots) collected.add(round);
      if (amount) return `${name} ${round} ${amount / DOLLAR} from ${spot}`;
      if (bets) return `${name} ${round} ${bets.map(({ spot, amount }) => `${amount / DOLLAR} on ${spot}`).join()}`;
      return `${name} ${round}${spots ? ` ${spots}` : ""}`;
    });
  }
  let fail: Error | ((call: string) => Error | undefined) | undefined;
  let slow: Promise<void> | undefined;
  mock.method(player, "call" as never, async (call: string) => {
    await slow;
    const why = typeof fail === "function" ? fail(call) : fail;
    if (why) throw why;
    called.push(call);
  });
  return { player, called, asked, balances, failing: (e?: typeof fail) => (fail = e), waiting: (until: Promise<void>) => (slow = until) };
}

const settled = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };
const done = () => new Promise((then) => setTimeout(then, 400));

test("a withdrawal never asks the faucet, also after a call that had too little to pay with", async () => {
  const { flyby, asked, balances } = session(), exits: bigint[] = [];
  let fails: Error | undefined = new TooFewTokens("too few");
  exiting(flyby, async ({ amount }) => {
    if (fails) throw fails;
    exits.push(amount);
    return { blockHeight: 1n };
  });
  const player = new Player(flyby, { app }), dollar = address(9);
  balances[toBase58(dollar)] = 500n * DOLLAR;
  const leave = () => player.payOut(player.account, dollar, 500n * DOLLAR, async () => {});
  await assert.rejects(leave(), TooFewTokens);
  fails = undefined;
  flyby.faucet = async () => assert.fail("asked");
  await leave();
  assert.deepEqual([exits, asked.funded], [[500n * DOLLAR], []]);
  // It paid for that one, so the next bet needs nothing either.
  balances[toBase58(dollar)] = 1000n * DOLLAR;
  await player.ready();
});

test("the table may take ten times what a player starts with, and what it could take before comes down to that", async () => {
  const { flyby, balances } = session();
  let may = 0n;
  mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: may }));
  flyby.approve = (async (...[, , , amount]: Parameters<typeof flyby.approve>) => void (may += amount)) as never;
  balances[toBase58(address(9))] = 1000n * DOLLAR;
  const player = new Player(flyby, { app });
  await player.ready();
  assert.equal(may, 10_000n * DOLLAR);
  may = 100_000n * DOLLAR;
  await player.funds();
  await new Promise((then) => setTimeout(then));
  assert.equal(may, 10_000n * DOLLAR);
  mock.restoreAll();
});

test("a round is remembered until its bets are collected, also those that lost", async () => {
  const { player, called } = playing([1, 2, 3, 4, 5, 9], {
    1: { stage: 2n, number: 17n }, 2: { stage: 2n, number: 1n }, 3: { stage: 2n, number: 0n }, 4: { stage: 3n, number: 0n },
  });
  // Nobody bet on the fifth, and the ninth is not over.
  const owed = await player.owed(5, closes(5) + 121_000);
  assert.deepEqual(owed.map(({ round, amount, staked, isVoid }) => [round, amount / DOLLAR, staked / DOLLAR, isVoid]), [
    [1, 36n, 3n, false], [2, 4n, 3n, false], [3, 0n, 3n, false], [4, 3n, 3n, true],
  ]);
  assert.deepEqual(kept(), [1, 2, 3, 4, 9]);
  for (const one of owed) await player.collect(one);
  assert.deepEqual(called, [1, 2, 3, 4].map((round) => `collect ${round} 17,${RED}`));
  await done();
  assert.deepEqual(kept(), [9]);
});

test("what the newest round came to is there when the page is opened again, whichever is told of last", () => {
  const { player } = playing([], {});
  assert.equal(player.last, undefined);
  player.ended(5, -125n * DOLLAR);
  player.ended(4, 3n * DOLLAR);
  assert.deepEqual(playing([], {}).player.last, { round: 5, net: -125n * DOLLAR });
  player.ended(6, 0n);
  assert.deepEqual(player.last, { round: 6, net: 0n });
});

test("a round without a ball is not forgotten while a bet may still be on its way", async () => {
  const { player } = playing([5], {});
  await player.owed(5, closes(5) + 60_000);
  assert.deepEqual(kept(), [5]);
});

test("winnings at a table that was replaced are collected there", async () => {
  const { player, called } = playing([], { 1: { stage: 2n, number: 17n } });
  const old = toBase58(address(2));
  localStorage.setItem(place(old), "[1]");
  const [one] = await player.owed(1, closes(1) + 5000);
  assert.deepEqual([toBase58(one!.app), one!.amount / DOLLAR], [old, 36n]);
  await player.collect(one!);
  assert.deepEqual(called, [`collect 1 17,${RED}`]);
  await done();
  assert.equal(localStorage.getItem(place(old)), null);
});

test("a ball that is stuck is thrown, or given up after two minutes, and its round is not forgotten", async () => {
  const hour = 3_600_000;
  for (const [stage, late, help, answered] of [
    [0n, 1000, []], [0n, 2000, ["spin 7"]], [1n, 2000, []], [1n, 121_000, ["void 7"]], [0n, 121_000, ["void 7"]],
    // The operator's part is out, so the table waits an hour for a ledger.
    [1n, 121_000, [], 5000], [1n, hour + 4000, [], 5000], [1n, hour + 6000, ["void 7"], 5000],
  ] as const) {
    mock.method(FlybyRandom.v0_1.sealed, "view", async () => ({ value: stage ? { answer: answered ? { at: BigInt(closes(7) + answered) } : null } : null }));
    const { player, called } = playing([7], { 7: { stage, number: 0n } });
    assert.deepEqual(await player.owed(7, closes(7) + late), []);
    await settled();
    assert.deepEqual(player.stuck.map(({ round, staked }) => [round, staked > 0n]), [[7, true]]);
    assert.deepEqual(called, help);
    assert.deepEqual(kept(), [7]);
    mock.restoreAll();
  }
});

test("bets that could not be collected are asked for again, and those another tab collected are not", async () => {
  const { player, failing } = playing([1], { 1: { stage: 2n, number: 17n } });
  const one = { app: address(1), round: 1, spots: [17] };
  failing(new Error("No answer"));
  await assert.rejects(player.collect(one));
  assert.deepEqual(kept(), [1]);
  failing(new Error("NothingToCollect"));
  await player.collect(one);
  await done();
  assert.deepEqual(kept(), []);
});

test("a bet is remembered before it is sent, as it may land without an answer", async () => {
  const { player, failing } = playing([], {});
  failing(new Error("No answer"));
  await assert.rejects(player.bet(3, 17, DOLLAR));
  assert.deepEqual(kept(), [3]);
});

test("the first chips share one gift from the faucet, and a player with dollars asks for none", async () => {
  const { player, asked, balances, waiting } = playing([], {});
  mock.method(player["flyby"], "faucet", async (_: unknown, account?: string) => {
    asked.funded.push(account);
    balances[toBase58(address(9))] = (balances[toBase58(address(9))] ?? 0n) + 1000n * DOLLAR;
  });
  await Promise.all([player.ready(), player.ready()]);
  await player.ready();
  assert.equal(asked.funded.length, 1);
  // The last dollars are on their way to the table, and the session still says that they are here.
  let answer = () => {};
  waiting(new Promise((then) => (answer = then)));
  const last = player.bet(3, 17, 1000n * DOLLAR);
  await player.ready();
  assert.equal(asked.funded.length, 2);
  answer();
  await last;
  balances[toBase58(address(9))] = 1000n * DOLLAR;
  await player.ready();
  assert.equal(asked.funded.length, 2);
});

test("an account that cannot pay for calls is topped up before its next bet, once", async () => {
  const { player, asked, called, balances, failing } = playing([], {});
  balances[toBase58(address(9))] = 1000n * DOLLAR;
  await player.ready();
  failing(new TooFewTokens("This account has too few session tokens for this: most calls need 5 at hand"));
  await assert.rejects(player.bet(3, 17, DOLLAR));
  assert.equal(asked.funded.length, 0);
  failing();
  await player.ready();
  await player.bet(3, 17, DOLLAR);
  await player.ready();
  assert.equal(asked.funded.length, 1);
  assert.deepEqual(called, ["bet 3 1 on 17"]);
});

test("each player has rounds of their own, and the first one those from before there was a sign-in", async () => {
  const balls = { 1: { stage: 2n, number: 17n }, 2: { stage: 2n, number: 17n } } as const;
  localStorage.setItem(`roulette-rounds-${app}`, "[1,2]");
  const another = `roulette-rounds-${app}-${toBase58(address(5))}`;
  localStorage.setItem(another, "[7]");
  const { flyby } = session();
  new Player(flyby, { app });
  assert.deepEqual(kept(), [1, 2]);
  assert.equal(localStorage.getItem(`roulette-rounds-${app}`), null);
  const { player } = playing([1, 2], balls);
  assert.deepEqual((await player.owed(9, closes(9))).map(({ round }) => round), [1, 2]);
  assert.equal(localStorage.getItem(another), "[7]");
});

test("a round that an old tab still adds to the list from before is not lost", () => {
  const { player } = playing([1, 2], {});
  localStorage.setItem(`roulette-rounds-${app}`, "[2,3]");
  assert.deepEqual(player["rounds"](address(1)), [1, 2, 3]);
  assert.equal(localStorage.getItem(`roulette-rounds-${app}`), null);
});

test("chips that are tapped while a call is out go together in the next one", async () => {
  const { player, called, waiting } = playing([], {});
  let answer = () => {};
  waiting(new Promise((then) => (answer = then)));
  const chips = [17, 18, 17, RED].map((spot) => player.bet(3, spot, DOLLAR));
  // Bets of another round never share a call.
  chips.push(player.bet(4, 5, DOLLAR));
  answer();
  await Promise.all(chips);
  assert.deepEqual(called, ["bet 3 1 on 17", `bet 3 1 on 18,1 on 17,1 on ${RED}`, "bet 4 1 on 5"]);
  await player.bet(4, 6, DOLLAR);
  assert.equal(called.length, 4);
});

test("a spot that is full turns away only its own chip, and a close all of them with one error", async () => {
  const { player, called, failing } = playing([], {});
  failing((call) => (/on 17/.test(call) ? new Error("SpotFull") : undefined));
  const bet = (...spots: number[]) => Promise.all(spots.map((spot) => player.bet(3, spot, DOLLAR).then(() => "taken", (e) => e)));
  const [first, full, other] = await bet(1, 17, 18);
  assert.deepEqual([first, (full as Error).message, other], ["taken", "SpotFull", "taken"]);
  assert.deepEqual(called, ["bet 3 1 on 1", "bet 3 1 on 18"]);
  failing(() => new Error("Closed"));
  const [, second, third] = await bet(1, 2, 4);
  assert.equal((second as Error).message, "Closed");
  assert.equal(second, third);
  failing();
  assert.deepEqual(await bet(9), ["taken"]);
});

test("a round comes to the same whether the page saw the ball rest or was opened again before", async () => {
  const landed = { 7: { stage: 2n as const, number: 17n }, 8: { stage: 3n as const, number: 0n } };
  const mine = Array.from({ length: SPOTS }, (_, spot) => (spot === 17 ? DOLLAR : spot === RED ? 2n * DOLLAR : 0n));
  const { net } = broughtBy(mine, 17);
  assert.equal(net, 33n * DOLLAR);
  const { player, called } = playing([7], landed);
  // This page is gone before it says anything, and the next one reads the round.
  const again = new Player(player["flyby"], { app });
  const [one] = await again.owed(7, closes(7) + 7000);
  assert.equal(one!.net, net);
  again.ended(7, one!.net);
  assert.deepEqual(again.last, { round: 7, net });
  mock.method(again, "call" as never, async (call: string) => void called.push(call));
  await again.collect(one!);
  assert.deepEqual(called, [`collect 7 17,${RED}`]);
  // Once it is collected nothing is left to sum up, and what it came to stays.
  const third = new Player(player["flyby"], { app });
  assert.deepEqual(await third.owed(7, closes(7) + 9000), []);
  assert.deepEqual(third.last, { round: 7, net });
  third.ended(7, 0n);
  assert.deepEqual(third.last, { round: 7, net });
});

const chips = (player: Player, round: number) => player.chips.last(round) && [player.chips.last(round)!.spot, player.chips.last(round)!.amount / DOLLAR];
const lie = (...on: [number, bigint][]) => {
  const bets = Array<bigint>(SPOTS).fill(0n);
  for (const [spot, dollars] of on) bets[spot]! += dollars * DOLLAR;
  return bets;
};

test("Undo takes the chips back from the last to the first, and they count as held again", async () => {
  const { player, called } = playing([], {});
  await player.funds();
  const { held } = player["known"]!;
  await player.bet(3, 17, DOLLAR);
  await player.bet(3, RED, 2n * DOLLAR);
  await player.undo(3);
  await player.undo(3);
  await player.undo(3);
  assert.deepEqual(called.slice(2), [`takeBack 3 2 from ${RED}`, "takeBack 3 1 from 17"]);
  assert.equal(player["known"]!.held, held);
});

test("an Undo that never got to the table can be pressed again for the same chip", async () => {
  const { player, called, failing } = playing([], {});
  await player.bet(3, 17, DOLLAR);
  await player.bet(3, RED, 2n * DOLLAR);
  for (const why of [new NotTaken("Too many calls from your network"), new NoTokens("This account has no session tokens"), new Error("Closed")]) {
    failing(why);
    await assert.rejects(player.undo(3), why);
    assert.deepEqual(chips(player, 3), [RED, 2n], why.message);
  }
  failing();
  await player.undo(3);
  assert.deepEqual(called.at(-1), `takeBack 3 2 from ${RED}`);
  assert.deepEqual(chips(player, 3), [17, 1n]);
});

test("after a call without an answer there is no Undo until the table was read, and then the right one", async () => {
  const { player, failing } = playing([], {});
  await player.bet(3, 17, DOLLAR);
  failing(new NoAnswer("No answer to the call"));
  await assert.rejects(player.bet(3, RED, 2n * DOLLAR));
  assert.equal(chips(player, 3), undefined);
  // It was there all the same.
  player.chips.read(3, lie([17, 1n], [RED, 2n]));
  assert.deepEqual(chips(player, 3), [RED, 2n]);
  // The same of an Undo that did work.
  await assert.rejects(player.undo(3));
  assert.equal(chips(player, 3), undefined);
  player.chips.read(3, lie([17, 1n]));
  assert.deepEqual(chips(player, 3), [17, 1n]);
  // Of two on one spot, the one that never came is not taken for the one that did.
  await assert.rejects(player.bet(3, 17, 5n * DOLLAR));
  failing();
  await player.bet(3, 17, 3n * DOLLAR);
  player.chips.read(3, lie([17, 4n]));
  assert.deepEqual(chips(player, 3), [17, 3n]);
  // A chip that was refused is not there.
  failing(new NotTaken("Too many calls"));
  await assert.rejects(player.bet(3, 5, DOLLAR));
  assert.deepEqual(chips(player, 3), [17, 3n]);
});

test("Undo goes on after a reload, also for a chip that this browser did not see go down", async () => {
  const { player } = playing([], {});
  await player.bet(3, 17, DOLLAR);
  await player.bet(3, RED, 2n * DOLLAR);
  const again = new Player(player["flyby"], { app });
  assert.deepEqual(chips(again, 3), [RED, 2n]);
  again.chips.read(3, lie([17, 1n], [RED, 2n], [5, 4n]));
  assert.deepEqual(chips(again, 3), [RED, 2n]);
  again.chips.read(3, lie([5, 4n]));
  assert.deepEqual(chips(again, 3), [5, 4n]);
  // Another round has chips of its own.
  assert.equal(chips(again, 4), undefined);
  again.chips.read(4, lie());
  assert.equal(chips(again, 3), undefined);
});

const [house, ann] = [address(3), address(4)];
/** A table with these pots and so many players, where this player and the house have these bets. */
function table(pots: bigint[], players: bigint, mine: bigint[], theirs: bigint[]) {
  const { player } = playing([], {});
  mock.method(Roulette.v0_1.laid, "view", async ({ args }: { args: { round: bigint } }) => ({ value: { round: args.round, pots, players } }));
  mock.method(Roulette.v0_1.betsOf, "view", async ({ args }: { args: { player: ContractAddress } }) => ({
    value: toBase58(args.player) === toBase58(house) ? theirs : toBase58(args.player) === toBase58(player.address) ? mine : lie(),
  }));
  return player;
}

test("the contract says what lies there and how many players have a bet, and the computers are not counted", async () => {
  const [pots, mine, theirs] = [lie([17, 1n], [RED, 5n], [4, 2n]), lie([17, 1n]), lie([RED, 5n])];
  // One computer has no bet in this round.
  assert.deepEqual(await table(pots, 4n, mine, theirs).bets(5, [house, ann]), { all: pots, mine, computers: theirs, people: 3, bots: 1 });
  // Somebody else took all of theirs back, up to the last moment.
  const less = lie([17, 1n], [RED, 5n]);
  assert.deepEqual(await table(less, 2n, mine, theirs).bets(5, [house, ann]), { all: less, mine, computers: theirs, people: undefined, bots: 1 });
  // One who only watches sees the others.
  assert.equal((await table(lie([4, 2n]), 1n, lie(), lie()).bets(5, [house])).people, 1);
  assert.equal((await table(theirs, 1n, lie(), theirs).bets(5, [house])).people, undefined);
});

test("while nobody knows who the computers are, all players are counted", async () => {
  const [pots, mine, theirs] = [lie([17, 1n], [RED, 5n]), lie([17, 1n]), lie([RED, 5n])];
  assert.deepEqual(await table(pots, 2n, mine, theirs).bets(5, []), { all: pots, mine, computers: lie(), people: 2, bots: 0 });
  assert.equal((await table(mine, 1n, mine, lie()).bets(5, [])).people, undefined);
});

test("Undo is there though the device's clock was two minutes ahead until the first price", (t) => {
  const { player } = playing([], {});
  const now = 1_800_000_003_000;
  t.mock.method(Date, "now", () => now + 120_000);
  const clock = sessionClock();
  const early = roundAt(clock.now()).round;
  assert.equal(clock.isTold, false);
  clock.heard(BigInt(now) * 1_000_000n);
  const { round } = roundAt(clock.now());
  assert.deepEqual([clock.isTold, early > round], [true, true]);
  player.chips.read(early, lie());
  player.chips.is(player.chips.put(round, 17, DOLLAR), "down");
  assert.deepEqual(chips(player, round), [17, 1n]);
  player.chips.read(round, lie([17, 1n]));
  assert.deepEqual(chips(player, round), [17, 1n]);
  assert.deepEqual(chips(new Player(player["flyby"], { app }), round), [17, 1n]);
});

test("a chip that came down while the page was loaded again is the newest one", () => {
  const { player } = playing([], {});
  player.chips.read(3, lie([17, 1n]));
  player.chips.read(3, lie([17, 1n], [5, 2n]));
  assert.deepEqual(chips(player, 3), [5, 2n]);
});

test("what the contract says of a round replaces what the page made of it, and never the other way round", () => {
  const { player } = playing([], {});
  player.ended(7, 5n);
  player.ended(7, -3n, true);
  assert.deepEqual(player.last, { round: 7, net: -3n });
  player.ended(7, 5n);
  player.ended(6, 9n, true);
  assert.deepEqual(player.last, { round: 7, net: -3n });
});
