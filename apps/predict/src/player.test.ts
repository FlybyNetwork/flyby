import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { toBase58 } from "@thruputchain/client";
import { address, localStorage, session } from "../../pretend.ts";
import { Player } from "./player.ts";

test("a round is remembered until it owes nothing, and one nobody staked in until it is over", async () => {
  const app = toBase58(address(1));
  const player = new Player(session().flyby, { app });
  const place = `predict-rounds-${app}`;
  localStorage.setItem(place, JSON.stringify(["1", "2", "3", "4", "5"]));
  const mine: Record<string, [bigint, bigint]> = { 1: [10n, 0n], 2: [0n, 10n], 4: [10n, 0n] };
  const up = { outcome: 0n, up: 10n, down: 30n };
  mock.method(player, "market", async () => ({ open: 5n }));
  mock.method(player, "stakes", async (round: bigint) => ({ pots: [0n, 0n], mine: mine[String(round)] ?? [0n, 0n] }));
  // Won, lost, refused, running, and refused while still open.
  mock.method(player, "result", async (round: bigint) => (round <= 2n ? up : undefined));
  const owed = await player.owed();
  assert.deepEqual(owed.map(({ round, amount }) => [round, amount]), [[1n, 40n]]);
  assert.deepEqual(JSON.parse(localStorage.getItem(place)!), ["1", "4", "5"]);
});
