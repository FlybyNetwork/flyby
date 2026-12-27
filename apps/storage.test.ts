import assert from "node:assert/strict";
import { test } from "node:test";
import { type Flyby, TOKEN } from "@flyby/sdk";
import { fund } from "./storage.ts";

test("a player asks for a small gift, and only without what a call needs", async () => {
  const asked: unknown[][] = [];
  const holding = (rawBalance: bigint) => ({ client: { getBalance: async () => ({ rawBalance }) }, faucet: async (...args: unknown[]) => void asked.push(args) }) as unknown as Flyby;
  const player = new Uint8Array(32) as Parameters<typeof fund>[1];
  await fund(holding(20n * TOKEN), player);
  // What is left of the gift after a match.
  await fund(holding((5998n * TOKEN) / 1000n), player);
  assert.deepEqual(asked, []);
  await fund(holding(5n * TOKEN), player);
  assert.deepEqual(asked, [[player, undefined, 6]]);
  await fund(holding(0n), player, "GNEW");
  assert.deepEqual(asked.pop(), [player, "GNEW", 6]);
  const crowded = holding(20n * TOKEN);
  crowded.client.getBalance = async () => { throw new Error("Too many calls"); };
  await fund(crowded, player);
  assert.equal(asked.length, 2);
});
