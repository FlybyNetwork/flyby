import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import { type Flyby, NotTaken, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Auction } from "../src/auction.ts";

/** What Stellar has. */
let shop: { over: boolean; operator: number; auction: bigint; seller?: string; title?: string }[] = [];
const answer = <T>(value: T) => ({ result: { unwrap: () => value } });
mock.module("@flyby/sdk/bindings/stellar/auction/index.js", {
  namedExports: {
    Client: class {
      lots = async () => ({ result: BigInt(shop.length) });
      page = async ({ from }: { from: bigint }) => answer(shop.slice(Number(from)));
      lot = async ({ id }: { id: bigint }) => answer(shop[Number(id)]);
      open = async (args: { seller: string; title: string }) => ({
        signAndSend: async () => answer(BigInt(shop.push({ over: false, operator: 1, auction: 100n + BigInt(shop.length), ...args }) - 1)),
      });
    },
  },
});
const { LENGTH_MS, MOST, NAMES, plan, startHouse } = await import("./house.ts");
const { sealOf } = await import("../src/bidder.ts");

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const APP = toBase58(address(7));
const KEYS = ["22".repeat(32), "33".repeat(32)];
const START = 1_800_000_000_000;
type Sale = { shows: bigint; ends: bigint; over: boolean };
const sale = (shows: number, over = false): Sale => ({ shows: BigInt(shows) * 1_000_000n, ends: BigInt(shows + LENGTH_MS) * 1_000_000n, over });

/** A house on a pretended session at a time of ours, with what an earlier run left in its file. */
async function house(t: TestContext, { left = {}, sales = {}, balance = 1000n * TOKEN, blocks = 100, other = {} }: {
  left?: object; sales?: Record<string, Sale>; balance?: bigint; blocks?: number; other?: object;
}) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: START });
  const file = join(mkdtempSync(join(tmpdir(), "house-")), "house.json");
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), bidders: KEYS.map((engine) => ({ engine })), app: APP, lots: [], ...left }));
  const calls: string[] = [];
  const bids: Record<string, { shown: boolean; seal: unknown; deposit: bigint }> = {};
  const { sale: saleOf, bidOf, ...doing } = Auction.v0_1;
  t.mock.method(saleOf, "view", async ({ args }: { args: { auction: bigint } }) => ({ value: sales[String(args.auction)] }));
  t.mock.method(bidOf, "view", async ({ args }: { args: { auction: bigint; bidder: Uint8Array } }) => ({ value: bids[`${args.auction} ${args.bidder[0]}`] }));
  let height = 0;
  const call = (who: number) => async ({ invocation: { name, args } }: { invocation: { name: string; args: { auction: bigint; seal: unknown; deposit: bigint } } }) => {
    const one = `${args.auction} ${who}`;
    calls.push(`${name} ${one}`);
    if (name === "bid") bids[one] = { shown: false, seal: args.seal, deposit: args.deposit };
    if (name === "show") bids[one]!.shown = true;
    if (name === "refund") delete bids[one];
    return { receipt: { success: true, events: [] } };
  };
  for (const name of ["bid", "show", "refund", "settle"] as const) {
    t.mock.method(doing[name], "invocation", (_at: unknown, _gas: unknown, args: unknown) => ({ name, args }));
  }
  const flyby = {
    client: { getChainTip: async () => ({ blockHeight: BigInt(height = Math.max(height + 1, Math.floor((Date.now() - START) * blocks / 1000))) }) },
    status: { operator: 1, tokens: [{ stellar: "C", engine: toBase58(address(8)) }], network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" } },
    wallet: (key: Uint8Array) => ({ account: { address: address(key[0]!) }, executeAndWait: call(key[0]!) }),
    hasRoom: async () => {},
    balance: async () => balance,
    deposit: async () => void calls.push("deposit"),
    faucet: async () => void calls.push("faucet"),
    approve: async () => void calls.push("approve"),
    ...other,
  } as unknown as Flyby;
  const said: { kind: string; job?: string; why?: string }[] = [];
  const stop = await startHouse(flyby, { app: APP, home: "C" }, file, (event) => said.push(event as typeof said[0]));
  t.after(stop);
  /** Goes on to a time after the start, second by second. */
  const to = async (ms: number) => {
    while (Date.now() < START + ms) {
      t.mock.timers.setTime(Date.now() + 1000);
      await stop.act();
    }
  };
  return { calls, said, bids, to, act: stop.act, saved: () => JSON.parse(readFileSync(file, "utf8")) };
}

test("a computer bids and deposits within its limits, and the same again after a restart", async () => {
  const all = Array.from({ length: 500 }, (_, i) => plan(KEYS[0]!, APP, String(i)));
  for (const { amount, deposit, bidMs, showMs } of all) {
    assert.ok(amount >= TOKEN && amount <= MOST && deposit >= amount && deposit <= amount + MOST);
    assert.ok(bidMs < LENGTH_MS - 10_000 && showMs >= 3000 && showMs < LENGTH_MS - 10_000);
  }
  assert.ok(new Set(all.map(({ amount }) => amount)).size > 50);
  assert.deepEqual(plan(KEYS[0]!, APP, "4"), all[4]);
  assert.notDeepEqual(plan(KEYS[1]!, APP, "4").salt, all[4]!.salt);
});

test("something goes up when nothing takes bids, and nothing while a lot of somebody else does", async (t) => {
  shop = [{ over: true, operator: 1, auction: 1n }, { over: false, operator: 2, auction: 5n }, { over: false, operator: 1, auction: 5n }];
  const sales = { 5: sale(START + 50_000) };
  const { to, saved, calls } = await house(t, { sales });
  await to(38_000);
  assert.equal(shop.length, 3);
  await to(46_000);
  assert.equal(shop.length, 4, "before the other one closes, as it takes a while to get there");
  assert.equal(shop[3]!.title, NAMES[3]);
  assert.deepEqual(saved().lots.map(({ auction }: { auction: string }) => auction), ["103"]);
  assert.deepEqual(calls, [], "nobody bids on what others sell");
});

test("it rests while nobody is there, and lots that never arrive do not pile up", async (t) => {
  shop = [];
  await t.test("resting", async (t) => {
    const { to } = await house(t, { blocks: 5 });
    await to(60_000);
    assert.equal(shop.length, 0);
  });
  const { to } = await house(t, {});
  await to(300_000);
  assert.equal(shop.length, 4);
});

test("both computers bid on its lots, show in time and take the rest back, also over a restart", async (t) => {
  shop = [];
  const shows = START + LENGTH_MS;
  const sales = { 9: sale(shows) };
  const lots = [{ app: APP, auction: "9", at: START }];
  const { to, calls, bids, saved } = await house(t, { left: { lots }, sales, blocks: 0 });
  await to(LENGTH_MS - 1000);
  assert.deepEqual(calls.toSorted(), ["bid 9 34", "bid 9 51"]);
  const { amount, deposit, salt } = plan(KEYS[0]!, APP, "9");
  assert.deepEqual(bids["9 34"], { shown: false, deposit, seal: await sealOf(9n, address(34), { amount, salt }) });
  await to(LENGTH_MS + 2000);
  assert.equal(calls.length, 2, "not before the session surely takes them, as anyone can read one that it refuses");
  await to(LENGTH_MS + 30_000);
  assert.deepEqual(calls.slice(2).toSorted(), ["show 9 34", "show 9 51"]);
  sales[9].over = true;
  await to(2 * LENGTH_MS + 10_000);
  assert.deepEqual(calls.slice(4).toSorted(), ["refund 9 34", "refund 9 51"]);
  assert.deepEqual(saved().lots, []);
});

test("a computer without the money for a deposit stays out, and an empty faucet is asked slowly", async (t) => {
  shop = [];
  const sales = { 9: sale(START + LENGTH_MS) };
  let asked = 0;
  const faucet = async () => { asked++; throw new NotTaken("Too many faucet requests; try again later"); };
  const approve = async () => { throw new Error("This account has too few session tokens"); };
  const { to, calls, said } = await house(t, { left: { app: undefined, lots: [{ app: APP, auction: "9", at: START }] }, sales, balance: 0n, other: { faucet, approve } });
  await to(290_000);
  assert.equal(asked, 1);
  assert.ok(said.some(({ kind, job }) => kind === "retrying" && job === "stock"));
  await to(320_000);
  assert.equal(asked, 2);
  assert.ok(!calls.some((call) => call.startsWith("bid")));
});

test("a deposit under way when it stopped is seen through, and not made a second time", async (t) => {
  shop = [];
  const sent: (string | undefined)[] = [];
  const deposit = async (_from: unknown, _token: unknown, _to: unknown, _amount: unknown, kept: { get: () => string | undefined }) => void sent.push(kept.get());
  const { to, saved } = await house(t, { left: { bidders: [{ engine: KEYS[0], deposit: "xdr" }, { engine: KEYS[1] }] }, other: { deposit } });
  await to(20_000);
  assert.deepEqual(sent, ["xdr"]);
  assert.equal(saved().bidders[0].deposit, undefined);
});
