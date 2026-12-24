import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { address, localStorage, session } from "../../pretend.ts";
import { due, Player } from "./player.ts";
import { Predict, type predict } from "./predict.ts";

const [app, before] = [toBase58(address(1)), toBase58(address(3))];
const kept = (of: string) => JSON.parse(localStorage.getItem(`predict-rounds-${of}`)!);

/** A player whose stakes are on `rounds`, and what was claimed for them. */
function playing(of: string, rounds: string[]) {
  const player = new Player(session().flyby, { app });
  localStorage.setItem(`predict-rounds-${of}`, JSON.stringify(rounds));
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
  localStorage.setItem(`predict-rounds-${before}`, JSON.stringify(["1"]));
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
