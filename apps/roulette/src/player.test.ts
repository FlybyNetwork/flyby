import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { NotTaken } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { address, localStorage, session } from "../../pretend.ts";
import { Player } from "./player.ts";
import { Roulette } from "./roulette.ts";
import { closes, DOLLAR, SPOTS } from "./table.ts";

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
  const { ball, betsOf, bet, spin, collect } = Roulette.v0_1;
  mock.method(ball, "view", async ({ args }: { args: { round: bigint } }) => ({ value: balls[Number(args.round)] ?? null }));
  mock.method(betsOf, "view", async ({ args }: { args: { round: bigint } }) => ({
    value: Array.from({ length: SPOTS }, (_, spot) => (collected.has(args.round) || !balls[Number(args.round)] ? 0n : spot === 17 ? DOLLAR : spot === RED ? 2n * DOLLAR : 0n)),
  }));
  for (const [name, method] of Object.entries({ bet, spin, collect, void: Roulette.v0_1.void })) {
    mock.method(method, "invocation", (_: ContractAddress, _gas: unknown, { round, spots, bets }: { round: bigint; spots?: bigint[]; bets?: { spot: bigint; amount: bigint }[] }) => {
      if (spots) collected.add(round);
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
