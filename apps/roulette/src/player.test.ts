import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { NoAnswer, NotTaken } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { address, localStorage, session } from "../../pretend.ts";
import { Player } from "./player.ts";
import { Roulette, roulette } from "./roulette.ts";
import { broughtBy, closes, DOLLAR, SPOTS } from "./table.ts";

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

const done = () => new Promise((then) => setTimeout(then, 400));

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
  for (const [stage, late, help] of [[0n, 1000, []], [0n, 2000, ["spin 7"]], [1n, 2000, []], [1n, 121_000, ["void 7"]], [0n, 121_000, ["void 7"]]] as const) {
    const { player, called } = playing([7], { 7: { stage, number: 0n } });
    assert.deepEqual(await player.owed(7, closes(7) + late), []);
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
  failing(new NotTaken("This account has too few session tokens for this: most calls need 5 at hand"));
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
  for (const why of [new NotTaken("Too many calls from your network"), new NoAnswer("This account has no session tokens"), new Error("Closed")]) {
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

type Told = [ContractAddress, number, bigint, block?: bigint];
/** What the table told of round 5, two events a page, and up to which block it is listed. */
function telling(player: Player) {
  const world = { bets: [] as Told[], back: [] as Told[], listed: 9n, asked: 0, given: 0 };
  const { BetEvent, BackEvent } = roulette.v0_1;
  Object.assign(player["flyby"].client, {
    getContractEvents: async ({ event, cursor, start, topics }: { event: unknown; cursor?: string; start?: { order: string; anchor: { blockHeight?: bigint } }; topics: { round: bigint } }) => {
      world.asked++;
      assert.equal(topics.round, 5n);
      assert.ok(event === BetEvent || event === BackEvent);
      if (start) assert.equal(start.order, "ascending");
      const [from, at] = cursor ? cursor.split(" ").map(Number) as [number, number] : [Number(start!.anchor.blockHeight ?? 0n), 0];
      const all = (event === BetEvent ? world.bets : world.back).filter(([, , , block = 1n]) => block >= from && block <= world.listed);
      const events = all.slice(at, at + 2).map(([player, spot, amount, blockHeight = 1n]) => ({ blockHeight, fields: { player, spot: BigInt(spot), amount } }));
      world.given += events.length;
      return { latestIndexedBlockHeight: world.listed, events, nextCursor: events.length ? `${from} ${at + 2}` : null };
    },
  });
  return world;
}
const [me, house, ann, bob] = [address(2), address(3), address(4), address(5)];

test("people are counted by the bets that still lie, without the computers, and only if someone else is there", async () => {
  const { player } = playing([5], { 5: { stage: 0n, number: 0n } });
  const world = telling(player);
  world.bets = [[me, 1, 1n], [house, 1, 9n], [ann, 1, 5n], [bob, 2, 4n], [ann, 3, 1n], [me, 1, 1n]];
  world.back = [[bob, 2, 3n], [bob, 2, 1n]];
  let all = 100n * DOLLAR;
  mock.method(Roulette.v0_1.pots, "view", async () => ({ value: Array.from({ length: SPOTS }, (_, spot) => (spot === 1 ? all : 0n)) }));
  // Bob took all of his back.
  assert.equal((await player.bets(5, [house], true, 9n)).people, 2);
  // Then he bet again.
  world.bets.push([bob, 2, 1n, 10n]);
  world.listed = 10n;
  assert.equal((await player.bets(5, [house], true, 10n)).people, 3);
  // Who the computers are is not known, or all that lies there is this player's and theirs.
  assert.equal((await player.bets(5, [], true, 10n)).people, undefined);
  world.asked = 0;
  all = 6n * DOLLAR;
  assert.equal((await player.bets(5, [house], true, 9n)).people, undefined);
  assert.equal(world.asked, 0);
});

test("events that are listed late are waited for, up to the block that the page was told of", async () => {
  const { player } = playing([5], { 5: { stage: 0n, number: 0n } });
  const world = telling(player);
  world.bets = [[ann, 1, 5n]];
  mock.method(Roulette.v0_1.pots, "view", async () => ({ value: lie([1, 100n]) }));
  setTimeout(() => {
    world.bets.push([bob, 1, 5n, 12n]);
    world.listed = 12n;
  }, 60);
  assert.equal((await player.bets(5, [house], true, 12n)).people, 2);
});

test("each refresh reads only the bets that came since the one before, and counts none twice", async () => {
  const { player } = playing([5], { 5: { stage: 0n, number: 0n } });
  const world = telling(player);
  mock.method(Roulette.v0_1.pots, "view", async () => ({ value: lie([1, 100n]) }));
  world.bets = Array.from({ length: 50 }, (_, i): Told => [address(10 + i), 1, DOLLAR, 3n]);
  assert.equal((await player.bets(5, [house], true, 9n)).people, 50);
  world.given = 0;
  world.bets.push([bob, 1, DOLLAR, 10n]);
  world.listed = 10n;
  assert.equal((await player.bets(5, [house], true, 10n)).people, 51);
  assert.equal(world.given, 1);
  // The last block is read again, as more of it may be listed.
  assert.deepEqual((await player.bets(5, [house], false, 10n)).all, lie([1, 51n]));
  assert.equal(world.given, 2);
});

test("once bets are closed the table's events tell what lay there, though the contract has cleared it", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { player } = playing([5], { 5: { stage: 2n, number: 1n } });
  const world = telling(player);
  mock.method(Roulette.v0_1.pots, "view", async () => ({ value: lie() }));
  world.bets = [[me, 17, DOLLAR], [house, RED, 5n * DOLLAR], [ann, 4, 7n * DOLLAR], [bob, 4, 2n * DOLLAR]];
  // Ann changed her mind in the last moment.
  world.back = [[ann, 4, 7n * DOLLAR]];
  const read = await player.bets(5, [house], false, 9n);
  assert.deepEqual(read, { all: lie([17, 1n], [RED, 5n], [4, 2n]), mine: lie([17, 1n], [RED, 2n]), computers: lie([RED, 5n]), people: 2 });
  // Without the events it says nothing of the others.
  assert.deepEqual(await player.bets(5, [house], false, 99n), { mine: read.mine });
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
