import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { randomProver } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { Keypair } from "@stellar/stellar-sdk";
import { Game, userOf, wordOf } from "./game.ts";

const contracts = { home: "CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI", app: "11111111111111111111111111111111" };
const keys = { stellar: new Uint8Array(32).fill(7), engine: new Uint8Array(32).fill(8) };
const { key: secret, prove } = randomProver(new Uint8Array(32).fill(5));
const key = await secret;

test("the page signs what the contract on Stellar reads", () => {
  // The contract's own test takes the same file.
  const [user, home, account, signature] = readFileSync(new URL("../stellar/src/keep.txt", import.meta.url), "utf8").split("\n");
  const seed = new Uint8Array(32).fill(1);
  assert.equal(userOf(seed), user);
  assert.equal(Buffer.from(wordOf(Keypair.fromRawEd25519Seed(seed), home!, account!)).toString("hex"), signature);
});

/** A roll as the session's events tell it. */
async function rolled(seed: number, count: bigint, block: bigint) {
  const request = { app: new Uint8Array(32), tag: 1n, count, seed: new Uint8Array(32).fill(seed) };
  const proof = await prove(request);
  const name = new TextEncoder().encode("flyby_random/val");
  const value = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([...name, ...proof.point])));
  const { app, ...fields } = request;
  return {
    face: 1 + new DataView(value.buffer).getUint32(0) % 6,
    asked: { topics: { app }, fields: { ...fields, key }, blockHeight: block },
    answered: { topics: { app }, fields: { tag: 1n, count, proof, value }, blockHeight: block + 3n },
  };
}

test("the proof is of the last roll, and holds only with its face and the operator's key", async () => {
  const [last, before] = [await rolled(9, 2n, 20n), await rolled(3, 1n, 10n)];
  const events = [last, before];
  const client = {
    getContractEvents: async ({ event }: { event: unknown }) =>
      ({ events: events.map(({ asked, answered }) => (event === flyby_engine.v0_1.RandomEvent ? answered : asked)) }),
  };
  const status = { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, random: contracts.app };
  const game = new Game({ client, status, wallet: () => ({}) } as never, contracts, keys);
  const seed = "09".repeat(32);
  game.asked = { seed, key };
  const { isRight, asked, answered } = await game.proof(last.face);
  assert.deepEqual([isRight, asked, answered], [true, 20n, 23n]);
  assert.equal((await game.proof(last.face % 6 + 1)).isRight, false);
  game.asked = { seed, key: new Uint8Array(32).fill(4) };
  assert.equal((await game.proof(last.face)).isRight, false);
  // Rolled again while the proof is on its way.
  game.asked = { seed, key };
  const proof = game.proof(last.face);
  game.asked = { seed: "03".repeat(32), key };
  assert.deepEqual(await proof.then(({ isRight, asked }) => [isRight, asked]), [true, 20n]);
  game.asked = { seed: "aa".repeat(32), key };
  await assert.rejects(game.proof(last.face), /Too many others have rolled since/);
});
