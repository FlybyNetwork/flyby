import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { Address, Keypair, nativeToScVal, SorobanDataBuilder, xdr } from "@stellar/stellar-sdk";
import { offerLentTo } from "./pretend.ts";

type Held = { delegation: bigint; operator?: number; engine_app?: Uint8Array; rollback_from?: number } | undefined;

/** What the hub has of the record, one after the other. */
let hub: () => Promise<Held>;
mock.module("@flyby/sdk", { namedExports: { ...sdk, openHub: () => ({ record: async () => ({ result: await hub() }) }),
  openRpc: () => ({ getContractData: async () => offerLentTo(contracts.home) }) } });
const { Game } = await import("./dice/src/game.ts");
const { bringHome } = await import("./lent.ts");
const { Trip: Offer } = await import("./offer/src/trip.ts");
const { Trip } = await import("./starter/src/trip.ts");

const network = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test SDF Network ; September 2015", friendbot: "" };
const contracts = { home: "CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI", app: "11111111111111111111111111111111" };
const keys = { stellar: new Uint8Array(32).fill(7), engine: new Uint8Array(32).fill(8) };

/** What was lent, with a record on Stellar that is each of these in turn, the last one for good. */
const lent = {
  counter: (records: Held[], onSession: boolean) => new Trip(flyby(records, onSession), contracts),
  offer: (records: Held[], onSession: boolean) => new Offer(flyby(records, onSession), { ...contracts, network, hub: contracts.home, operator: 1 }, Keypair.random(), keys.engine),
  game: (records: Held[], onSession: boolean) => new Game(flyby(records, onSession), contracts, keys),
};
const flyby = (records: Held[], onSession: boolean) => {
  const record = async () => {
    const held = records.length > 1 ? records.shift() : records[0];
    return held && { operator: 1, engine_app: new Uint8Array(32), ...held };
  };
  hub = record;
  return {
    status: { network, hub: contracts.home, operator: 1, random: contracts.app },
    wallet: () => ({ account: { address: keys.engine } }),
    record,
    arrived: async (_: bigint, left: () => Promise<boolean>) => onSession || !(await left()),
  } as never;
};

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

test("a new visitor sees what is on Stellar before their account is there", async (t) => {
  const offer = { buy_price: 1, buy_token: contracts.home, sell_price: 4, sell_token: contracts.home, seller: contracts.home };
  let answer = nativeToScVal(5n, { type: "u64" });
  const server = createServer(async (req, res) => {
    const { id, method } = (await json(req)) as { id: number; method: string };
    const result = method === "simulateTransaction"
      ? { latestLedger: 1, results: [{ auth: [], xdr: answer.toXdr("base64") }], transactionData: new SorobanDataBuilder().build().toXdr("base64"), minResourceFee: "1", events: [] }
      : { latestLedger: 1, entries: [] };
    res.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const rpcUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const here = { status: { network: { ...network, rpcUrl } }, wallet: () => {} } as never;
  assert.equal(await new Trip(here, contracts).there(), 5n);
  answer = xdr.ScVal.scvMap(Object.entries(offer).map(([key, value]) => new xdr.ScMapEntry({
    key: xdr.ScVal.scvSymbol(key),
    val: typeof value === "number" ? xdr.ScVal.scvU32(value) : new Address(value).toScVal(),
  })));
  const its = { ...contracts, network: { ...network, rpcUrl }, hub: contracts.home, operator: 1 };
  assert.deepEqual(await new Offer(here, its, Keypair.random(), keys.engine).there(), offer);
});

test("a record that another session or contract has can come home, and its number is no record here", async () => {
  for (const [name, where] of [["counter", { operator: 2 }], ["counter", { engine_app: keys.engine }], ["offer", { operator: 2 }], ["offer", { engine_app: keys.engine }]] as const) {
    const it = lent[name]([{ delegation: 7n, ...where }], true);
    await assert.rejects(it.resume(), /Another session or an older contract has it/);
    assert.equal(it.delegation, undefined);
    assert.deepEqual([await it.isAway(), (await it.loan()).away], [true, true]);
  }
});

test("a counter that was up comes home only once Stellar has said three times that it is gone", { timeout: 20_000 }, async (t) => {
  const up = { delegation: 7n };
  const trip = lent.counter([up, undefined, undefined, up], true);
  await trip.resume();
  let looks = 0;
  const { isAway } = trip;
  t.mock.method(trip, "isAway", () => (looks++, isAway.call(trip)));
  t.mock.method(trip, "there", async () => 5n);
  // It asks Stellar for the way home, and there is none here.
  await assert.rejects(trip.bringHome());
  assert.equal(looks, 3);
  const gone = lent.counter([up, undefined], true);
  await gone.resume();
  t.mock.method(gone, "there", async () => 5n);
  assert.equal(await gone.bringHome(), 5n);
});

test("a record that the session doesn't give back is taken back once Stellar allows it, and not asked for again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const calls: string[] = [];
  let late = false;
  const isAway = async () => { if (calls.length) throw new Error("took too long"); return true; };
  const home = () => bringHome(isAway, false, async () => calls.push("ask"), {
    loan: async () => ({ away: true, delegation: 7n, asked: true, late, wait: late ? 0 : 3500 }),
    takeBack: async () => calls.push("take back"),
  });
  let isOver = false;
  const first = home().finally(() => { isOver = true; });
  const refused = assert.rejects(first, /Try again in about 59 min/);
  for (; !isOver; t.mock.timers.tick(1000)) await new Promise(setImmediate);
  await refused;
  assert.deepEqual(calls.splice(0), ["ask"]);
  late = true;
  await home();
  assert.deepEqual(calls, ["take back"]);
});

test("a refused loan of prices is told once they are home, and not before Stellar has shown it", async () => {
  const it = lent.offer([undefined, undefined, { delegation: 7n }, undefined], false);
  Object.assign(it.flyby, { hasRoom: async () => {}, arrived: async (_: bigint, left: () => Promise<boolean>) => {
    assert.deepEqual([await left(), await left(), await left()], [false, false, true]);
    return false;
  } });
  Object.assign(it, { home: { lend: async () => ({ sign: async () => {}, send: async () => ({ result: 7n }) }) } });
  await assert.rejects(it.lend(), /straight home/);
});
