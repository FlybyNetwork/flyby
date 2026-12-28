import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { claim } from "../../account.ts";
import { address, localStorage, session } from "../../pretend.ts";
import { due } from "./bet.ts";
import { Player } from "./player.ts";
import { Predict, type predict } from "./predict.ts";

const [app, before] = [toBase58(address(1)), toBase58(address(3))];
const place = (of: string) => `predict-rounds-${of}-${toBase58(address(2))}`;
const kept = (of: string) => JSON.parse(localStorage.getItem(place(of))!);

/** A player whose stakes are on `rounds`, and what was claimed for them. */
function playing(of: string, rounds: string[]) {
  const player = new Player(session().flyby, { app });
  localStorage.setItem(place(of), JSON.stringify(rounds));
  const mine: Record<string, [bigint, bigint]> = { 1: [10n, 0n], 2: [0n, 10n], 4: [10n, 0n] };
  const up = { outcome: 0n, up: 30n, down: 10n };
  const claimed: string[] = [];
  mock.method(player, "market", async () => ({ open: 5n }));
  mock.method(player, "stakes", async (round: bigint) => ({ pots: [0n, 0n], mine: mine[String(round)] ?? [0n, 0n] }));
  // Won, lost, refused, running, and refused while still open.
  mock.method(player, "result", async (round: bigint) => (round <= 2n ? up : undefined));
  mock.method(Predict.v0_1.claim, "invocation", (at: ContractAddress, _gas: unknown, { round }: { round: bigint }) => `${toBase58(at)} ${round}`);
  mock.method(player, "call" as never, async (call: string) => void claimed.push(call));
  return { player, claimed };
}

/** A player whose rounds each gave `amount` back, on a session that pays a claim once and only then. */
function paying(rounds: string[], [amount, held]: [bigint, bigint]) {
  const { flyby, balances: kept } = session();
  const token = toBase58(address(8));
  kept[token] = held;
  const player = new Player(flyby, { app });
  localStorage.setItem(place(app), JSON.stringify(rounds));
  const staked = new Map(rounds.map((round) => [BigInt(round), round === "3" ? 2n * amount : amount]));
  const balances = { claims: 0, refused: undefined as bigint | undefined, elsewhere: undefined as bigint | undefined, get sum() { return kept[token]!; } };
  mock.method(player, "market", async () => ({ open: 5n }));
  mock.method(player, "stakes", async (round: bigint) => ({ pots: [0n, 0n], mine: [staked.get(round) ?? 0n, 0n] }));
  mock.method(player, "result", async () => ({ outcome: 2n, up: amount, down: 0n }));
  mock.method(Predict.v0_1.claim, "invocation", (_at: ContractAddress, _gas: unknown, { round }: { round: bigint }) => round);
  mock.method(player, "call" as never, async (round: bigint) => {
    if (round === balances.refused) throw new Error("Refused");
    const due = staked.get(round);
    if (!due) throw new Error("NothingToClaim");
    staked.delete(round);
    kept[token]! += due;
    if (round === balances.elsewhere) throw new Error("NothingToClaim");
    balances.claims++;
  });
  return { player, balances };
}

test("a round is remembered until it owes nothing, and one nobody staked in until it is over", async () => {
  const { player, claimed } = playing(app, ["1", "2", "3", "4", "5"]);
  const owed = await player.owed();
  assert.deepEqual(owed.map(({ round, amount }) => [round, amount]), [[1n, 13n]]);
  assert.deepEqual(kept(app), ["1", "4", "5"]);
  // The lost stake was deleted.
  assert.deepEqual(claimed, [`${app} 2`]);
  await player.claim(owed[0]!);
  assert.deepEqual(kept(app), ["4", "5"]);
});

test("a bet that ended is told with what was on it, a lost one once, and one that was never taken not at all", async () => {
  const { player } = playing(app, ["1", "2", "3", "5"]);
  const told = async () => (await player.bets()).filter(({ over }) => over).map(({ round, staked, amount }) => [round, staked, amount]);
  assert.deepEqual(await told(), [[1n, 10n, 13n], [2n, 10n, 0n]]);
  assert.deepEqual(await told(), [[1n, 10n, 13n]]);
});

test("how a bet ended is kept until some tab has told of it, whoever found it and collected it", async () => {
  const { player } = playing(app, ["1", "2", "3", "5"]);
  const news = (of = player) => of.news.map(({ round, staked, amount }) => [round, staked, amount]);
  // Cashing out is the first to look.
  await player.collect();
  const both = [[1n, 10n, 13n], [2n, 10n, 0n]];
  assert.deepEqual(news(), both);
  const tab = new Player(session().flyby, { app });
  assert.deepEqual(news(tab), both);
  tab.told(tab.news);
  assert.deepEqual([news(), news(tab)], [[], []]);
  await player.bets();
  assert.deepEqual(news(), []);
});

test("a bet that another tab told of and forgot, while this one still read it, is not told again", async () => {
  const { player } = playing(app, ["2"]), { player: tab } = playing(app, ["2"]);
  const read = player.result;
  let answer = () => {};
  const held = new Promise<void>((done) => { answer = done; });
  mock.method(player, "result", async (round: bigint) => (await held, read(round)));
  const late = player.bets();
  await tab.bets();
  tab.told(tab.news);
  await tab.bets();
  assert.deepEqual(kept(app), []);
  answer();
  await late;
  assert.deepEqual(player.news, []);
});

test("one that was told and could not be collected is not told again", async () => {
  const { player } = playing(app, ["1"]);
  await player.bets();
  player.told(player.news);
  await player.bets();
  assert.deepEqual(player.news, []);
});

test("what a replaced contract owes is found and can be collected", async () => {
  const { player, claimed } = playing(before, ["1"]);
  const [owed] = await player.owed();
  assert.equal(owed!.amount, 13n);
  await player.claim(owed!);
  assert.deepEqual(claimed, [`${before} 1`]);
  assert.deepEqual(await player.owed(), []);
});

test("a contract that is gone hides nothing that another one owes", async () => {
  const { player } = playing(app, ["1"]);
  localStorage.setItem(place(before), JSON.stringify(["1"]));
  const { market } = player;
  mock.method(player, "market", async (at: ContractAddress) => {
    if (toBase58(at) === before) throw new Error("No such contract");
    return market.call(player, at);
  });
  assert.equal((await player.owed()).length, 1);
  assert.deepEqual(kept(before), ["1"]);
});

test("the page counts what a stake pays as the contract does", () => {
  const closed = (outcome: bigint, up: bigint, down: bigint) => ({ outcome, up, down }) as predict.v0_1.Closed;
  assert.equal(due(closed(0n, 900n, 1n), [900n, 0n]), 901n);
  assert.equal(due(closed(1n, 900n, 1n), [900n, 0n]), 899n);
  assert.equal(due(closed(1n, 900n, 1n), [0n, 1n]), 2n);
  assert.equal(due(closed(0n, 900n, 1n), [0n, 1n]), 0n);
  assert.equal(due(closed(2n, 900n, 0n), [900n, 0n]), 900n);
});

test("a cash-out takes along what rounds owe, and counts none of it twice", async () => {
  const { player, balances } = paying(["1", "3"], [5n * TOKEN, 95n * TOKEN]);
  assert.equal(await player.collect(), 0n);
  assert.equal(await player.cashOut("GABC"), 110n * TOKEN);
  assert.equal(balances.sum, 0n);
  assert.equal(await player.collect(), 0n);
  assert.equal(balances.claims, 2, "nothing is claimed again");
});

test("what could not be collected is told, stays owed, and does not hold back the rest", async () => {
  const { player, balances } = paying(["1", "3"], [5n * TOKEN, 95n * TOKEN]);
  balances.refused = 1n;
  assert.equal(await player.collect(), 5n * TOKEN);
  assert.equal(await player.cashOut("GABC"), 105n * TOKEN);
  assert.deepEqual((await player.owed()).map(({ round, amount }) => [round, amount]), [[1n, 5n * TOKEN]]);
  balances.refused = undefined;
  assert.equal(await player.collect(), 0n);
  assert.equal(await player.cashOut("GABC"), 5n * TOKEN);
});

test("what another tab collected first is in the balance, and not said to stay", async () => {
  const { player, balances } = paying(["1"], [5n * TOKEN, 95n * TOKEN]);
  balances.elsewhere = 1n;
  assert.equal(await player.collect(), 0n);
  assert.equal(await player.cashOut("GABC"), 100n * TOKEN);
});

test("each player has rounds of their own, and the first one those from before there was a sign-in", async () => {
  const another = `predict-rounds-${app}-${toBase58(address(5))}`;
  localStorage.setItem(another, JSON.stringify(["1"]));
  localStorage.setItem(`predict-rounds-${app}`, JSON.stringify(["1"]));
  new Player(session().flyby, { app });
  assert.deepEqual(kept(app), ["1"]);
  assert.equal(localStorage.getItem(`predict-rounds-${app}`), null);
  const { player } = playing(app, ["4"]);
  // A tab from before may still add to the old list.
  localStorage.setItem(`predict-rounds-${app}`, JSON.stringify(["1", "4"]));
  assert.deepEqual((await player.owed()).map(({ round }) => round), [1n]);
  assert.deepEqual(kept(app), ["4", "1"]);
  assert.equal(localStorage.getItem(another), JSON.stringify(["1"]));
});

test("what rounds paid leaves only to the account that signed in", async () => {
  const [first, second] = ["GFIRST", "GSECOND"];
  // The page is open before anybody signs in.
  new Player(session().flyby, { app });
  assert.equal(claim("predict", first), true);
  const { player, balances } = paying(["1"], [5n * TOKEN, 95n * TOKEN]);
  await player.collect();
  await assert.rejects(player.cashOut(second), /only to/);
  assert.equal(balances.sum, 100n * TOKEN);
  assert.equal(await player.cashOut(player.account), 100n * TOKEN);
  assert.equal(player.account, first);
});
