import assert from "node:assert/strict";
import { test } from "node:test";
import { Game } from "./dice/src/game.ts";
import { Trip } from "./starter/src/trip.ts";

type Held = { delegation: bigint; rollback_from?: number } | undefined;

const contracts = { home: "CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI", app: "11111111111111111111111111111111" };
const keys = { stellar: new Uint8Array(32).fill(7), engine: new Uint8Array(32).fill(8) };

/** What was lent, with a record on Stellar that is each of these in turn, the last one for good. */
const lent = {
  counter: (records: Held[], onSession: boolean) => new Trip(flyby(records, onSession), contracts),
  game: (records: Held[], onSession: boolean) => new Game(flyby(records, onSession), contracts, keys),
};
const flyby = (records: Held[], onSession: boolean) => ({
  status: { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test SDF Network ; September 2015" } },
  wallet: () => ({}),
  record: async () => (records.length > 1 ? records.shift() : records[0]),
  arrived: async (_: bigint, left: () => Promise<boolean>) => onSession || !(await left()),
}) as never;

for (const [name, open] of Object.entries(lent)) {
  test(`goes on with a ${name} that is still on the session`, async () => {
    const it = open([{ delegation: 7n }], true);
    assert.equal(await it.resume(), true);
    assert.equal(it.delegation, 7n);
  });

  test(`has nothing to go on with once the ${name} is home, or came home meanwhile`, async () => {
    for (const records of [[undefined], [{ delegation: 7n }, undefined], [{ delegation: 7n }, { delegation: 8n }]]) {
      const it = open(records, false);
      assert.equal(await it.resume(), false);
      assert.equal(it.delegation, undefined);
    }
  });

  test(`waits for a ${name} that was asked to come home, though the session still has it`, async () => {
    const going = { delegation: 7n, rollback_from: 100 };
    const records: Held[] = [going, going, undefined];
    const it = open(records, true);
    assert.equal(await it.resume(), false);
    assert.equal(it.delegation, undefined);
    assert.equal(records.length, 1);
  });
}
