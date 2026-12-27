import assert from "node:assert/strict";
import { test } from "node:test";
import { Trip } from "./starter/src/trip.ts";

type Held = { delegation: bigint; rollback_from?: number } | undefined;

/** A counter whose record on Stellar is each of these in turn, the last one for good. */
function counter(records: Held[], onSession: boolean) {
  const flyby = {
    status: { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test SDF Network ; September 2015" } },
    wallet: () => ({}),
    record: async () => (records.length > 1 ? records.shift() : records[0]),
    arrived: async (_: bigint, left: () => Promise<boolean>) => onSession || !(await left()),
  };
  return new Trip(flyby as never, { home: "CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI", app: "11111111111111111111111111111111" });
}

test("goes on with a counter that is still on the session", async () => {
  const trip = counter([{ delegation: 7n }], true);
  assert.equal(await trip.resume(), true);
  assert.equal(trip.delegation, 7n);
});

test("has nothing to go on with once the counter is home, or came home meanwhile", async () => {
  for (const records of [[undefined], [{ delegation: 7n }, undefined], [{ delegation: 7n }, { delegation: 8n }]]) {
    const trip = counter(records, false);
    assert.equal(await trip.resume(), false);
    assert.equal(trip.delegation, undefined);
  }
});

test("waits for a counter that was asked to come home, though the session still has it", async () => {
  const going = { delegation: 7n, rollback_from: 100 };
  const records: Held[] = [going, going, undefined];
  const trip = counter(records, true);
  assert.equal(await trip.resume(), false);
  assert.equal(trip.delegation, undefined);
  assert.equal(records.length, 1);
});
