import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { type Flyby, fromEngine, NotTaken, TOKEN } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import nacl from "tweetnacl";
import { bothClocks } from "../../../gateway/test/clocks.ts";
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
const { leave, LENGTH_MS, MOST, NAMES, plan, startHouse } = await import("./house.ts");
const { readCopy, sealOf } = await import("../src/seal.ts");
const reads = nacl.box.keyPair();

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const APP = toBase58(address(7));
const KEYS = ["22".repeat(32), "33".repeat(32)];
const START = 1_800_000_000_000;
type Sale = { ends: bigint; closes: bigint; top: bigint; over: boolean };
const sale = (ends: number, over = false): Sale => ({ ends: BigInt(ends) * 1_000_000n, closes: BigInt(ends + 15_000) * 1_000_000n, top: MOST, over });

/** A house on a pretended session at a time of ours, with what an earlier run left in its file. */
async function house(t: TestContext, { left = {}, sales = {}, balance = 1000n * TOKEN, isAlone = false, blocks = 100, other = {}, ahead = 0 }: {
  left?: object; sales?: Record<string, Sale>; balance?: bigint; isAlone?: boolean; blocks?: number; other?: object; ahead?: number;
}) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: START });
  const set = bothClocks(t);
  set(ahead);
  const file = join(mkdtempSync(join(tmpdir(), "house-")), "house.json");
  writeFileSync(file, JSON.stringify({ stellar: "11".repeat(32), bidders: KEYS.map((engine) => ({ engine })), app: APP, lots: [], ...left }));
  const calls: string[] = [];
  const bids: Record<string, { seal: unknown; copy: Uint8Array; buyer: Parameters<typeof fromEngine>[0] }> = {};
  const { sale: saleOf, bidOf, reader, bid, settle } = Auction.v0_1;
  t.mock.method(saleOf, "view", async ({ args, address: at }: { args: { auction: bigint }; address: Uint8Array }) => {
    if (toBase58(at as ContractAddress) !== APP) throw new Error("It is laid out in another way");
    return { value: sales[String(args.auction)] };
  });
  t.mock.method(bidOf, "view", async ({ args }: { args: { auction: bigint; bidder: Uint8Array } }) => {
    return { value: bids[`${args.auction} ${args.bidder[0]}`] };
  });
  t.mock.method(reader, "view", async () => ({ value: { key: reads.publicKey, at: 0n } }));
  let height = 0;
  const call = (who: number) => async ({ invocation: { name, args } }: { invocation: { name: string; args: { auction: bigint; seal: unknown; copy: Uint8Array; buyer: Parameters<typeof fromEngine>[0] } } }) => {
    const one = `${args.auction} ${who}`;
    calls.push(`${name} ${one}`);
    if (name === "settle") sales[String(args.auction)]!.over = true;
    if (name === "bid") bids[one] = { seal: args.seal, copy: args.copy, buyer: args.buyer };
    return { receipt: { success: true, events: [] } };
  };
  t.mock.method(bid, "invocation", (_at: unknown, _gas: unknown, args: unknown) => ({ name: "bid", args }));
  t.mock.method(settle, "invocation", (_at: unknown, _gas: unknown, args: unknown) => ({ name: "settle", args }));
  const flyby = {
    client: { getChainTip: async () => ({ blockHeight: BigInt(height = Math.max(height + 1, Math.floor((performance.now() - START) * blocks / 1000))) }) },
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
  const stop = await startHouse(flyby, { app: APP, home: "C" }, file, (event) => said.push(event as typeof said[0]), () => isAlone);
  t.after(stop);
  /** Goes on to a time after the start, second by second. */
  const to = async (ms: number) => {
    while (performance.now() < START + ms) {
      t.mock.timers.setTime(performance.now() + 1000);
      await stop.act();
    }
  };
  return { calls, said, bids, to, set, act: stop.act, saved: () => JSON.parse(readFileSync(file, "utf8")) };
}

test("a bot bids within its limits, and the same again after a restart", async () => {
  const all = Array.from({ length: 500 }, (_, i) => plan(KEYS[0]!, APP, String(i)));
  for (const { amount, bidMs } of all) assert.ok(amount >= TOKEN && amount <= MOST && bidMs < LENGTH_MS - 10_000);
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
    const { to } = await house(t, { isAlone: true });
    await to(60_000);
    assert.equal(shop.length, 0);
  });
  await t.test("resting, on a session that does not say so", async (t) => {
    const { to } = await house(t, { blocks: 5 });
    await to(60_000);
    assert.equal(shop.length, 0);
  });
  const { to } = await house(t, {});
  await to(300_000);
  assert.equal(shop.length, 4);
});

test("both bots bid on its lots, once, with a copy for the opener, also over a restart", async (t) => {
  shop = [];
  const sales = { 9: sale(START + LENGTH_MS) };
  const lots = [{ app: APP, auction: "9", at: START }];
  const { to, calls, bids, saved } = await house(t, { left: { lots }, sales, isAlone: true });
  await to(LENGTH_MS + 20_000);
  assert.deepEqual(calls.toSorted(), ["bid 9 34", "bid 9 51"]);
  const { amount, salt } = plan(KEYS[0]!, APP, "9");
  assert.deepEqual(bids["9 34"]!.seal, await sealOf(9n, address(34), { amount, salt }));
  assert.deepEqual(readCopy(reads, bids["9 34"]!.copy), { amount, salt });
  // Each buys as itself, so that nobody takes it for the seller or for a visitor.
  assert.equal(new Set([...["9 34", "9 51"].map((one) => fromEngine(bids[one]!.buyer)), Keypair.fromRawEd25519Seed(Buffer.from(saved().stellar, "hex")).publicKey()]).size, 3);
  assert.equal(saved().lots.length, 1);
  sales[9].over = true;
  await to(LENGTH_MS + 30_000);
  assert.equal(calls.length, 2);
  assert.deepEqual(saved().lots, []);
});

test("lots of a contract that was replaced keep nothing from being sold", async (t) => {
  shop = [];
  const lots = ["1", "2", "3", "4"].map((auction) => ({ app: toBase58(address(6)), auction, at: START }));
  const { to, saved, said } = await house(t, { left: { lots } });
  await to(20_000);
  assert.equal(shop.length, 1);
  assert.deepEqual(said.filter(({ kind }) => kind === "retrying"), []);
  assert.ok(saved().lots.every(({ app }: { app: string }) => app === APP));
});

test("a lot of its own contract that cannot be read is left in the end too", async (t) => {
  shop = [];
  const sales = { get 9(): Sale { throw new Error("It is laid out in another way"); } };
  const { to, saved } = await house(t, { left: { lots: [{ app: APP, auction: "9", at: START }] }, sales, isAlone: true });
  await to(590_000);
  assert.equal(saved().lots.length, 1);
  await to(620_000);
  assert.deepEqual(saved().lots, []);
});

test("a lot that was there is not forgotten while the session is away", async (t) => {
  shop = [];
  let isAway = false;
  const lot = sale(START + 5_000);
  const sales = { get 9() { if (isAway) throw new Error("fetch failed"); return lot; } };
  const { to, calls, saved } = await house(t, { left: { lots: [{ app: APP, auction: "9", at: START }] }, sales, isAlone: true });
  await to(2_000);
  isAway = true;
  await to(700_000);
  assert.equal(saved().lots.length, 1);
  isAway = false;
  await to(730_000);
  assert.deepEqual([calls.filter((call) => call.startsWith("settle")), saved().lots], [["settle 9 34"], []]);
});

test("a page that stays up beside a contract that was left does not say any more that bids open by themselves", () => {
  const dir = mkdtempSync(join(tmpdir(), "page-"));
  const [old, other, none] = ["old", "other", "none"].map((name) => pathToFileURL(join(dir, `${name}.json`))) as [URL, URL, URL];
  writeFileSync(old, JSON.stringify({ app: APP, bots: [] }));
  writeFileSync(other, JSON.stringify({ app: "another", bots: [] }));
  leave(APP, [old, other, none]);
  assert.deepEqual([existsSync(old), existsSync(other)], [false, true]);
});

test("a lot that nobody bid on ends also without its timer", async (t) => {
  shop = [];
  const { to, calls, saved } = await house(t, { left: { app: undefined, lots: [{ app: APP, auction: "9", at: START }] }, sales: { 9: sale(START + 5_000) }, isAlone: true });
  await to(24_000);
  assert.deepEqual(calls, []);
  await to(40_000);
  assert.deepEqual(calls, ["settle 9 34"]);
  assert.deepEqual(saved().lots, []);
});

test("a bot without the money for a bid stays out, and an empty faucet is asked slowly", async (t) => {
  shop = [];
  const sales = { 9: sale(START + LENGTH_MS) };
  let asked = 0;
  const faucet = async () => { asked++; throw new NotTaken("Too many faucet requests; try again later"); };
  const approve = async () => { throw new Error("This account has too few session tokens"); };
  const { to, calls, said } = await house(t, { left: { app: undefined, lots: [{ app: APP, auction: "9", at: START }] }, sales, balance: 0n, other: { faucet, approve } });
  await to(290_000);
  assert.equal(asked, 1);
  assert.ok(said.some(({ kind, job }) => kind === "retrying" && job === "stock"));
  await to(340_000);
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

test("a clock that was a day ahead and is set right keeps no lot from its bids or its end, and none in the list for good", async (t) => {
  const DAY = 86_400_000, sales = { 5: { ...sale(START + 100_000), closes: BigInt(START + 3 * DAY) * 1_000_000n } };
  const it = await house(t, { sales, ahead: DAY, isAlone: true, left: { lots: [{ app: APP, auction: "5", at: START }, { app: APP, auction: "6", at: START + DAY }] } });
  await it.to(3000);
  it.set(-DAY);
  await it.to(100_000);
  assert.deepEqual(it.calls.toSorted(), ["bid 5 34", "bid 5 51"]);
  await it.to(650_000);
  assert.deepEqual(it.saved().lots.map(({ auction }: { auction: string }) => auction), ["5"]);
});
