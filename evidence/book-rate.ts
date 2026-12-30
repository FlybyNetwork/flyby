// How many calls a second change one book of Exchange, on an engine of its own: a maker who moves all of 16 offers in each call, 10 and 50
// people who each move one, and the maker beside 10 people. Everyone waits for the answer before the next call, and the calls go straight
// to the engine, with no gateway or network between. The maker's offers are made by our market maker's own rule, for a price that goes up
// and down by 0.04%.
// The engine waits until its folder has each block, so it matters where that is. TMPDIR names the place, and the output says it.
// Usage: FLYBY_ENGINE=<folder of the engine> node evidence/book-rate.ts [seconds] [port] [share]
// With the word share it measures only which part of the calls the maker gets beside 10 people: with 2 to 16 offers in each call, and with
// 16 whose amounts change so that a call moves both tokens, one or none. Each case comes twice, in this order and back.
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

const [SECONDS = 20, PORT = 9940] = process.argv.slice(2, 4).map(Number);
const isShare = process.argv[4] === "share";
assert(SECONDS > 0 && PORT > 0 && (isShare || !process.argv[4]), "Usage: node evidence/book-rate.ts [seconds] [port] [share]");
/** What a lot costs, in the dollar's smallest unit: $0.25 for one XLM. */
const PRICE = 25_000;
const OFFERS = 16;
/** What the maker quotes with, half in each token: lots, and the dollar's smallest unit. */
const FUNDS = { base: 1_000_000, quote: 1_000_000 * PRICE };
const { place, orders } = Exchange.v0_1;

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

  const offer = (buy: boolean, behind: number, lots: bigint) => ({ buy, price: BigInt(buy ? PRICE - 10 - behind : PRICE + 10 + behind), lots, rest: true, until: 0n });
  type Sent = { ms: number; block?: number; gas?: bigint; at: number; isMaker: boolean };
  type Caller = (add: (one: Sent) => void, isOver: () => boolean) => Promise<void>;
  /** One without an answer, as it never got its turn, counts with the time it waited. */
  const timed = async (add: (one: Sent) => void, isMaker: boolean, send: () => ReturnType<typeof run>) => {
    const from = performance.now();
    const receipt = await send().then((sent) => sent.receipt, (e) => {
      if (e instanceof NoAnswer) return undefined;
      throw e;
    });
    const at = performance.now();
    add({ ms: at - from, block: receipt && Number(receipt.blockHeight), gas: receipt?.gasUsed, at, isMaker });
    return receipt;
  };
  type Offers = ReturnType<typeof offer>[];
  /** Replaces all of an account's offers in each call, by one ladder and the other in turn. The contract moves tokens
   * only where a side's sum changes. */
  const moves = (wallet: Wallet, ladders: [Offers, Offers]): Caller => async (add, isOver) => {
    const put = (orders: Offers) => run(wallet, place.invocation(book, gas(), { orders, replace: true }), place);
    let receipt: Awaited<ReturnType<typeof timed>>;
    for (let by = 0; !isOver(); by = 1 - by) {
      const ladder = ladders[by]!;
      receipt = await timed(add, wallet === maker, () => put(ladder));
      const placed = receipt && answers(receipt);
      assert(!placed || (placed.length === ladder.length && placed.every(({ open }, i) => open === ladder[i]!.lots)));
    }
    const { value, stateBlockHeight } = await orders.view({ client, address: book, args: { owner: wallet.account.address } });
    // A view can be from before the call.
    assert(!receipt || stateBlockHeight < receipt.blockHeight || value.bids.length + value.asks.length === ladders[0].length);
    await put([]);
  };
  const quotes = (offers = OFFERS, tokens = 2) => {
    const ladder = (price: number, base = FUNDS.base) => quoted(price, 0, { ...FUNDS, base }, { ...DEFAULTS, levels: offers / 2 }).map((o) => ({ buy: o.buy, price: BigInt(o.price), lots: BigInt(o.lots), rest: true, until: 0n }));
    const one = ladder(PRICE), next = ladder(PRICE * 1.0004, FUNDS.base + 1000);
    // To move one token the asks keep their amounts at the new prices. To move none the same offers are placed anew.
    const other = tokens === 2 ? next : tokens === 1 ? next.map((o, i) => (o.buy ? o : { ...o, lots: one[i]!.lots })) : one;
    const [before, after] = [one, other].map((all) => [true, false].map((buy) => all.reduce((sum, o) => sum + (o.buy === buy ? (buy ? o.price : 1n) * o.lots : 0n), 0n)));
    assert(one.length === offers && other.length === offers && before!.filter((sum, i) => sum !== after![i]).length === tokens);
    return moves(maker, [one, other]);
  };
  const person = (wallet: Wallet, i: number) => moves(wallet, [[offer(i % 2 === 0, 20 + i, 500n)], [offer(i % 2 === 0, 30 + i, 501n)]]);

  async function measure(what: string, callers: Caller[], offers = OFFERS) {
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
    if (own.length) console.log(`  the maker: ${(ownInTime / SECONDS).toFixed(1)} calls a second, ${a(ownInTime * offers)} offers moved a second; a call took ${took(own)}`);
    if (!isShare) return;
    const gas = (some: Sent[]) => {
      const used = some.flatMap((one) => one.gas ?? []).sort((a, b) => Number(a - b));
      return Number(used[Math.floor(used.length / 2)]).toLocaleString("en");
    };
    console.log(`  the maker had ${((100 * ownInTime) / inTime.length).toFixed(1)}% of the calls, where an equal share is ${(100 / callers.length).toFixed(1)}%. A call used ${gas(own)} gas at the median, and one of the people's ${gas(all.filter((one) => !one.isMaker))}`);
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
  const ten = people.slice(0, 10).map(person);
  if (isShare) {
    const cases = [[2, 2], [4, 2], [8, 2], [16, 2], [16, 1], [16, 0]] as const;
    for (const [offers, tokens] of [...cases, ...cases.toReversed()]) {
      await measure(`The maker beside 10 people, with ${offers} offers and ${["no token", "one token", "both tokens"][tokens]} moved in each call`, [quotes(offers, tokens), ...ten], offers);
    }
  } else {
    await measure("A maker with 16 offers", [quotes()]);
    for (const many of [10, 50]) await measure(`${many} people who each move one offer`, people.slice(0, many).map(person));
    await measure("The maker beside 10 people", [quotes(), ...ten]);
  }
} finally {
  await end();
}
