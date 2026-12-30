// How many calls a second change one book of Exchange, on an engine of its own: a maker who moves all of 16 offers in each call, 10 and 50
// people with one offer each, and the maker beside 10 people. Everyone waits for the answer before the next call, and the calls go straight
// to the engine, with no gateway or network between. The maker's prices and sizes are those of our own market maker, as the price goes up and down by 0.04%.
// The engine waits until its folder has each block, so it matters where that is. TMPDIR names the place, and the output says it.
// Usage: FLYBY_ENGINE=<folder of the engine> node evidence/book-rate.ts [seconds] [port]
// It needs no Stellar network, and everything it makes is gone when it ends.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdtempSync, openSync, readFileSync, rmSync, statfsSync, writeSync } from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { connect, deploy, fund, gas, NoAnswer, openWallet, run, TOKEN, toEngine, type Wallet } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { StrKey } from "@stellar/stellar-sdk";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { answers } from "../apps/exchange/src/book.ts";
import { Exchange } from "../apps/exchange/src/exchange.ts";
import { LEAST, LOT } from "../apps/exchange/src/market.ts";
import { DEFAULTS, quotes as quoted } from "../apps/exchange/maker/quotes.ts";
import { engineCode } from "../gateway/src/artifacts.ts";
import { findEngine } from "../gateway/src/install.ts";
import { startNode } from "../gateway/src/node.ts";
import { GAP_MS } from "../gateway/src/pace.ts";

const [SECONDS = 20, PORT = 9940] = process.argv.slice(2).map(Number);
assert(SECONDS > 0 && PORT > 0, "Usage: node evidence/book-rate.ts [seconds] [port]");
/** What a lot costs, in the dollar's smallest unit: $0.25 for one XLM. */
const PRICE = 25_000;
const OFFERS = 16;
/** What the maker quotes with, half in each token: lots, and the dollar's smallest unit. */
const FUNDS = { base: 1_000_000, quote: 1_000_000 * PRICE };
const { place, cancel, orders } = Exchange.v0_1;

const engine = await findEngine();
assert(engine, "There is no engine here. FLYBY_ENGINE can name its folder");
const dir = mkdtempSync(join(tmpdir(), "flyby-book-"));
const signer = Ed25519Signer.fromSeed(randomBytes(32));
let node: Awaited<ReturnType<typeof startNode>> | undefined;
const end = async () => {
  await node?.stop();
  rmSync(dir, { recursive: true, force: true });
};
process.once("SIGINT", () => void end().then(() => process.exit(130)));

try {
  node = await startNode({ dir, operator: toBase58(signer.publicKey.ed25519), port: PORT, blockMs: 10 });
  const client = await connect(node.url), owner = openWallet(client, signer);
  const height = async () => Number((await client.getChainTip()).blockHeight);
  const token = () => deploy(owner, engineCode("flyby_token"), 100n * TOKEN, (at) => ERC20.v0_1.initialize.invocation(at, gas(), { administrator: owner.account.address }));
  const base = await token(), quote = await token();
  const feed = await deploy(owner, engineCode("flyby_feed"), 100n * TOKEN, (at) => FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: owner.account.address }));
  await run(owner, FlybyFeed.v0_1.push.invocation(feed, gas(), { price: 25_000_000n, seen: 0n, until: 2n ** 64n - 1n }));
  // Nothing is saved on Stellar here, so any address will do for that.
  const link = { port: owner.account.address, home: toEngine(StrKey.encodeContract(randomBytes(32))) };
  const book = await deploy(owner, engineCode("exchange"), 150n * TOKEN, (at) =>
    Exchange.v0_1.initialize.invocation(at, gas(), { base, quote, lot: BigInt(LOT), least: BigInt(LEAST), feed, link }));

  // As a session says it to the SDK, which then gives each call 1,500 blocks.
  const accounts = Array.from({ length: 51 }, () => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)), GAP_MS));
  for (const wallet of accounts) {
    const receiver: ContractAddress = wallet.account.address;
    await fund(owner, receiver, 1000n * TOKEN);
    for (const at of [base, quote]) {
      await run(owner, ERC20.v0_1.mint.invocation(at, gas(), { receiver, amount: 10_000n * TOKEN }));
      await run(wallet, ERC20.v0_1.adjustAllowance.invocation(at, gas(), { spender: book, difference: 10n ** 15n }));
    }
  }
  const [maker, ...people] = accounts as [Wallet, ...Wallet[]];

  const offer = (buy: boolean, behind: number) => ({ buy, price: BigInt(buy ? PRICE - 10 - behind : PRICE + 10 + behind), lots: 500n, rest: true, until: 0n });
  type Sent = { ms: number; block?: number; at: number; isMaker: boolean };
  type Caller = (add: (one: Sent) => void, isOver: () => boolean) => Promise<void>;
  /** One without an answer, as it never got its turn, counts with the time it waited. */
  const timed = async (add: (one: Sent) => void, isMaker: boolean, send: () => ReturnType<typeof run>) => {
    const from = performance.now();
    const receipt = await send().then((sent) => sent.receipt, (e) => {
      if (e instanceof NoAnswer) return undefined;
      throw e;
    });
    const at = performance.now();
    add({ ms: at - from, block: receipt && Number(receipt.blockHeight), at, isMaker });
    return receipt;
  };
  /** Replaces all of 16 offers in each call. */
  const quotes: Caller = async (add, isOver) => {
    const ladders = [PRICE, PRICE * 1.0004].map((price) => quoted(price, 0, FUNDS, DEFAULTS).map((o) => ({ buy: o.buy, price: BigInt(o.price), lots: BigInt(o.lots), rest: true, until: 0n })));
    // The contract moves no tokens where a call leaves the sum as it was.
    const held = ladders.map((ladder) => ladder.reduce((sum, o) => (o.buy ? sum : sum + o.lots), 0n));
    assert(ladders.every((ladder) => ladder.length === OFFERS) && held[0] !== held[1]);
    const put = (by: number) => () => run(maker, place.invocation(book, gas(), { orders: ladders[by]!, replace: true }), place);
    for (let by = 0; !isOver(); by = 1 - by) {
      const receipt = await timed(add, true, put(by));
      const placed = receipt && answers(receipt);
      assert(!placed || (placed.length === OFFERS && placed.every(({ open }, i) => open === ladders[by]![i]!.lots)));
    }
    const { value } = await orders.view({ client, address: book, args: { owner: maker.account.address } });
    assert.deepEqual([value.bids.length, value.asks.length], [OFFERS / 2, OFFERS / 2]);
    await run(maker, place.invocation(book, gas(), { orders: [], replace: true }), place);
  };
  /** Places an offer, cancels it, and so on. */
  const person = (wallet: Wallet, i: number): Caller => async (add, isOver) => {
    while (!isOver()) {
      const put = place.invocation(book, gas(), { orders: [offer(i % 2 === 0, 20 + i)], replace: false });
      const receipt = await timed(add, false, () => run(wallet, put, place));
      if (!receipt) continue;
      const [placed] = answers(receipt);
      assert.equal(placed!.open, 500n);
      for (let tries = 0; ; tries++) {
        try {
          if (await timed(add, false, () => run(wallet, cancel.invocation(book, gas(), { order: placed!.id }), cancel))) break;
        } catch (e) {
          // The one before had no answer, and ran after all.
          if (tries && e instanceof Error && e.message === "NoOrder") break;
          throw e;
        }
      }
    }
  };

  async function measure(what: string, callers: Caller[]) {
    const all: Sent[] = [], first = await height(), end = performance.now() + SECONDS * 1000, before = performance.eventLoopUtilization();
    await Promise.all(callers.map((call) => call((one) => all.push(one), () => performance.now() > end)));
    // The rate leaves out what was answered later, when fewer compete. How long a call took counts those too, as they are often the slow ones.
    const inTime = all.filter((one) => one.block && one.at <= end), late = all.filter((one) => one.at > end), blocks = new Map<number, number>();
    for (const { block } of inTime) blocks.set(block!, (blocks.get(block!) ?? 0) + 1);
    const made = Math.max(...blocks.keys()) - first, a = (n: number) => (n / SECONDS).toFixed(0);
    const took = (some: Sent[]) => {
      const ms = some.map((one) => one.ms).sort((a, b) => a - b);
      return `${ms[Math.floor(ms.length / 2)]!.toFixed(0)} ms at the median, and ${ms[Math.floor(ms.length * 0.95)]!.toFixed(0)} ms at most for 95 of 100; ${some.filter((one) => !one.block).length} of ${some.length} had no answer`;
    };
    const busy = performance.eventLoopUtilization(before).utilization;
    console.log(`${what}: ${a(inTime.length)} calls a second, with this script itself busy ${(busy * 100).toFixed(0)}% of the time`);
    console.log(`  ${a(made)} blocks a second, ${blocks.size} of ${made} with a call, at most ${Math.max(...blocks.values())} in one`);
    console.log(`  a call took ${took(all)}. ${late.length} ended after the ${SECONDS} s, and count only here`);
    const own = all.filter((one) => one.isMaker), ownInTime = inTime.filter((one) => one.isMaker).length;
    if (own.length) console.log(`  the maker: ${(ownInTime / SECONDS).toFixed(1)} calls a second, ${a(ownInTime * OFFERS)} offers moved a second; a call took ${took(own)}`);
  }

  /** How long a small write takes until this folder has it, in the middle of 200. */
  function writeMs() {
    const file = openSync(join(dir, "write"), "w"), page = Buffer.alloc(4096, 1);
    const ms = Array.from({ length: 200 }, () => {
      const from = performance.now();
      writeSync(file, page);
      fsyncSync(file);
      return performance.now() - from;
    });
    closeSync(file);
    return ms.sort((a, b) => a - b)[100]!;
  }

  const TMPFS = 0x01021994;
  console.log(`${new Date().toISOString()}, ${cpus()[0]?.model}, load ${loadavg().map((n) => n.toFixed(1)).join(" ")}`);
  console.log(engine.version);
  for (const name of ["thruput", "hog-devnode"]) {
    const file = join(engine.folder, name);
    if (existsSync(file)) console.log(`${name} SHA-256 ${createHash("sha256").update(readFileSync(file)).digest("hex")}`);
  }
  console.log(`The engine waits after each block until its folder has it. That is ${dir}, ${statfsSync(dir).type === TMPFS ? "in memory" : "on a disk"}, where a write of 4 KiB took ${writeMs().toFixed(2)} ms`);
  await measure("A maker with 16 offers", [quotes]);
  for (const many of [10, 50]) await measure(`${many} people with one offer each`, people.slice(0, many).map(person));
  await measure("The maker beside 10 people", [quotes, ...people.slice(0, 10).map(person)]);
} finally {
  await end();
}
